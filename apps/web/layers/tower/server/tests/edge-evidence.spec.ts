// Evidence on demand (ADR 0020, `evidence.fetch`): a finding of the history has no file in the cloud. A fake edge
// verifies the signed command, answers with size, SHA-256, frame and boxes, and uploads the file like the real edge.
import { createHash } from 'node:crypto'
import { rm } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import type { VerifyResult } from '@gchub/edge-contract'
import { buildTopic, edgeSource, generateSigningKeyPair, makeEvent, MESSAGE_TYPES, parseTopic, verifyCommand } from '@gchub/edge-contract'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createHandlerApp, request } from '~~/server/tests/harness'
import type { TestFetch, TestUser } from '~~/server/tests/harness'
import { testRuntimeConfig } from '~~/server/tests/runtime-config'
import type { EvidenceStatus, FindingDetail } from '../../shared/tower'
import { EVIDENCE_REASONS, evidenceFlightCount, FETCHES_PER_DAY, FETCHES_PER_MINUTE, REJECTED_MS, takeFetchBudget, UPLOAD_WAIT_MS } from '../edge/evidence-fetch'
import { markStored, registerFetchedEvidence, uploadTarget } from '../edge/live'
import type { EdgeIngestion } from '../edge/runtime'
import { setTowerPersistence } from '../persistence/port'
import { applySeedBundle } from '../store/seed'
import { TowerStore, swapTowerStore } from '../store/store'
import { towerState } from '../utils/tower-data'
import type { FakeBroker, PublishedMessage } from './edge-helpers'
import { deliver, edgeEvent, enableSimMode, fakeBroker, startTestIngestion, stateData, TEST_UPLOAD_TOKEN } from './edge-helpers'
import { USERS } from './handlers.cases'
import { recordingPersistence } from './persistence-doubles'
import { frozenBundle, resetTowerState, resetTowerStore, writableTowerState } from './state'

const API_DIR = fileURLToPath(new URL('../api', import.meta.url))
const JPEG = Buffer.from([0xFF, 0xD8, 0xFF, 0xE0, ...Array.from({ length: 400 }, (_, i) => (i * 7) % 256), 0xFF, 0xD9])
const MP4 = Buffer.from('test clip bytes, not a real video '.repeat(30))
const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')
const keys = generateSigningKeyPair()
const P03_ONLY: TestUser = { sub: 'u-test-p03-evidence', name: 'Usuario de prueba P-03', roles: ['analyst'] }

type Behavior = (data: { findingId: string, kind: 'thumbnail' | 'clip' }) => { status: 'ok' | 'rejected' | 'failed', errorCode: string | null, result: unknown } | null

let fetch: TestFetch
let ds: TowerStore
let broker: FakeBroker
let ingestion: EdgeIngestion
let evidenceDir: string
let behavior: Behavior
/** False: the fake edge answers but does not upload (the upload is still on its way). */
let uploads: boolean
let verdicts: VerifyResult[]
let resSeq = 5000

const fileOf = (kind: 'thumbnail' | 'clip') => (kind === 'clip' ? MP4 : JPEG)
const okAnswer: Behavior = ({ kind }) => ({
  status: 'ok',
  errorCode: null,
  result: {
    kind,
    sha256: sha(fileOf(kind)),
    bytes: fileOf(kind).byteLength,
    frame: { width: 1280, height: 720 },
    ...(kind === 'clip' ? { durationMs: 8000 } : {}),
    boxes: [{ kind: 'person', bbox: [640, 360, 128, 144] }, { kind: 'vehicle', bbox: [0, 0, 320, 180] }],
  },
})

async function upload(findingId: string, kind: 'thumbnail' | 'clip', body = fileOf(kind), pointId = 'P-01'): Promise<number> {
  const headers = new Headers({
    'authorization': `Bearer ${TEST_UPLOAD_TOKEN}`,
    'content-type': kind === 'clip' ? 'video/mp4' : 'image/jpeg',
    'content-length': String(body.byteLength),
    'x-content-sha256': sha(body),
    'x-point-id': pointId,
  })
  const url = new URL(`/api/edge/v1/evidence/${findingId}/${kind}`, testRuntimeConfig.public.appOrigin)
  return (await fetch(new Request(url, { method: 'PUT', headers, body: new Uint8Array(body) }))).status
}

/** The fake edge: verifies the command, answers, then uploads the file (after the response, like the real edge). */
function fakeEdge(message: PublishedMessage): void {
  const topic = parseTopic(message.topic)
  if (topic?.kind !== 'cmd_req' || topic.command !== 'evidence.fetch') return
  const event = JSON.parse(message.payload) as { id: string, time: string, data: { findingId: string, kind: 'thumbnail' | 'clip', expiresAt: string, jti: string } }
  verdicts.push(verifyCommand(event, message.options.userProperties?.jws ?? '', keys.publicKey, { now: Date.now() }))
  const answer = behavior(event.data)
  if (!answer) return
  const response = makeEvent({ type: MESSAGE_TYPES.evidenceFetchRes, source: edgeSource(topic.pointId), seq: ++resSeq, data: { requestId: event.id, completedAt: new Date().toISOString(), ...answer } })
  broker.handlers().onMessage(buildTopic(topic.pointId, 'cmd_res', 'evidence.fetch'), Buffer.from(JSON.stringify(response)))
  if (answer.status === 'ok' && uploads) {
    void ingestion.idle().then(() => upload(event.data.findingId, event.data.kind))
  }
}

const fetches = () => broker.published.filter(m => parseTopic(m.topic)?.command === 'evidence.fetch')
const status = (id: string, kind = 'image', as: TestUser = USERS.viewer) => request(fetch, { as, path: `/api/tower/findings/${id}/evidence/${kind}/status` }).then(res => ({ ...res, body: res.json as EvidenceStatus }))
/** A published finding of the history of a point, without files in the cloud. */
const historyFinding = (pointId = 'P-01', skip = 0) => ds.findings.filter(f => f.pointId === pointId && f.source === 'seed' && f.publishedAt)[skip]!

beforeAll(async () => {
  vi.spyOn(console, 'info').mockImplementation(() => undefined)
  evidenceDir = await enableSimMode()
  fetch = (await createHandlerApp(API_DIR)).fetch
  broker = fakeBroker()
  broker.onPublish = message => fakeEdge(message)
  ingestion = await startTestIngestion(broker, { signingKeyPem: keys.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString() })
})

afterAll(async () => {
  await ingestion.stop()
  await rm(evidenceDir, { recursive: true, force: true })
})

beforeEach(async () => {
  ds = await resetTowerStore(null)
  resetTowerState()
  writableTowerState().scopes.set(P03_ONLY.sub, ['P-03'])
  behavior = okAnswer
  uploads = true
  verdicts = []
  broker.published.length = 0
  broker.online = true
  // P-01 reports from its edge now.
  await deliver(ingestion, broker, 'state', edgeEvent('state', stateData()))
})

describe('evidence on demand', () => {
  it('sends one signed evidence.fetch, stores the uploaded file and answers ready with the boxes of the same render', async () => {
    const f = historyFinding()
    expect((await request(fetch, { as: USERS.viewer, path: `/api/tower/findings/${f.id}` })).json).toMatchObject({ evidence: { image: 'on_demand', boxes: [] } })
    const res = await status(f.id)
    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({ state: 'ready', url: `/api/tower/findings/${f.id}/evidence/image`, reason: null, code: null })
    // Boxes in pixels of the frame of the response, normalized once: 640 / 1280, 360 / 720, 128 / 1280, 144 / 720.
    expect(res.body.boxes[0]).toMatchObject({ kind: 'person', bbox: [0.5, 0.5, 0.1, 0.2] })
    expect(res.body.boxes[1]).toMatchObject({ kind: 'vehicle', label: 'Equipo móvil' })
    const sent = fetches()
    expect(sent).toHaveLength(1)
    expect(JSON.parse(sent[0]!.payload).data).toMatchObject({ findingId: f.id, kind: 'thumbnail', issuedBy: { sub: USERS.viewer.sub, name: USERS.viewer.name } })
    expect(verdicts.map(v => v.ok)).toEqual([true])
    // The detail now has the boxes and a stored image. The file GET answers the JPEG and writes the view entry.
    expect((await request(fetch, { as: USERS.viewer, path: `/api/tower/findings/${f.id}` })).json).toMatchObject({ evidence: { image: 'stored', boxes: [{ bbox: [0.5, 0.5, 0.1, 0.2] }, {}] } })
    const image = await fetch(new Request(new URL(`/api/tower/findings/${f.id}/evidence/image`, testRuntimeConfig.public.appOrigin)), { auth: { user: { sub: USERS.viewer.sub, name: USERS.viewer.name, roles: USERS.viewer.roles }, sid: 's', permissions: ['tower:read'] } })
    expect(image.status).toBe(200)
    expect(image.headers.get('content-type')).toBe('image/jpeg')
    expect(image.headers.get('x-content-type-options')).toBe('nosniff')
    expect(Buffer.from(await image.arrayBuffer()).equals(JPEG)).toBe(true)
    const audit = towerState().audit.filter(e => e.target?.id === f.id).map(e => e.action)
    expect(audit).toEqual(expect.arrayContaining(['evidence_request', 'evidence_view_image']))
    expect(audit.filter(a => a === 'evidence_request')).toHaveLength(1)
  })

  it('sends no evidence.fetch when the entry of the request does not commit, and asks again later', async () => {
    const f = historyFinding()
    const persistence = recordingPersistence()
    setTowerPersistence(persistence)
    persistence.fail = true
    expect((await status(f.id)).status).toBe(500)
    expect(fetches()).toHaveLength(0)
    expect(evidenceFlightCount()).toBe(0)
    persistence.fail = false
    expect((await status(f.id)).status).toBe(200)
    expect(fetches()).toHaveLength(1)
    expect(persistence.changes().filter(c => c.kind === 'audit.added' && c.entry.action === 'evidence_request')).toHaveLength(1)
  })

  it('sends the command once for concurrent requests of the same file (single flight)', async () => {
    const f = historyFinding()
    const answers = await Promise.all([status(f.id), status(f.id, 'thumbnail'), status(f.id, 'image', USERS.admin), status(f.id)])
    expect(answers.map(a => a.body.state)).toEqual(['ready', 'ready', 'ready', 'ready'])
    expect(fetches()).toHaveLength(1)
    // A clip is another file: one more command.
    expect((await status(f.id, 'clip')).body.state).toBe('ready')
    expect(fetches()).toHaveLength(2)
    expect((await request(fetch, { as: USERS.viewer, path: `/api/tower/findings/${f.id}` })).json).toMatchObject({ evidence: { clipSeconds: 8, clip: 'stored' } })
  })

  it('answers 202 with Retry-After while the upload is on its way, and ready after it, without a second command', async () => {
    uploads = false
    const f = historyFinding()
    const first = await status(f.id)
    expect(first.status).toBe(202)
    expect(first.headers.get('retry-after')).toBe('2')
    expect(first.body).toMatchObject({ state: 'pending', reason: 'Evidencia en camino…', code: 'pending', url: null })
    // The browser cannot use a 202 as an image: the file GET answers the same JSON state.
    const file = await request(fetch, { as: USERS.viewer, path: `/api/tower/findings/${f.id}/evidence/image` })
    expect(file.status).toBe(202)
    expect(file.json).toMatchObject({ state: 'pending' })
    expect(towerState().audit.some(e => e.action === 'evidence_view_image')).toBe(false)
    expect(await upload(f.id, 'thumbnail')).toBe(201)
    expect((await status(f.id)).body.state).toBe('ready')
    expect(fetches()).toHaveLength(1)
  }, 15_000)

  it('accepts the upload only with the size and hash of the response', async () => {
    uploads = false
    const f = historyFinding()
    // Before any command: no expected file, so the upload is refused like an unknown finding.
    expect(await upload(f.id, 'thumbnail')).toBe(404)
    await status(f.id)
    const altered = Buffer.from(JPEG)
    altered[20] = (altered[20]! + 1) % 256
    expect(await upload(f.id, 'thumbnail', altered)).toBe(422)
    expect(await upload(f.id, 'thumbnail', JPEG, 'P-02')).toBe(404)
    expect(await upload(f.id, 'thumbnail')).toBe(201)
  }, 15_000)

  it('answers 409 with the reason after a refused upload, and sends a new command after REJECTED_MS (retry path)', async () => {
    uploads = false
    const f = historyFinding()
    expect((await status(f.id)).status).toBe(202)
    const altered = Buffer.from(JPEG)
    altered[20] = (altered[20]! + 1) % 256
    expect(await upload(f.id, 'thumbnail', altered)).toBe(422)
    const refused = await status(f.id)
    expect(refused.status).toBe(409)
    expect(refused.body).toMatchObject({ state: 'unavailable', reason: EVIDENCE_REASONS.rejected, code: 'rejected' })
    expect(fetches()).toHaveLength(1)
    uploads = true
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      vi.setSystemTime(Date.now() + REJECTED_MS + 1000)
      expect((await status(f.id)).body.state).toBe('ready')
    }
    finally {
      vi.useRealTimers()
    }
    expect(fetches()).toHaveLength(2)
  }, 15_000)

  it('answers 409 once when the edge never uploads after an ok response, then sends a new command', async () => {
    uploads = false
    const f = historyFinding()
    expect((await status(f.id)).status).toBe(202)
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      vi.setSystemTime(Date.now() + UPLOAD_WAIT_MS + 1000)
      const missing = await status(f.id)
      expect(missing.status).toBe(409)
      expect(missing.body.reason).toBe(EVIDENCE_REASONS.failed)
      expect(fetches()).toHaveLength(1)
      uploads = true
      vi.setSystemTime(Date.now() + 6000)
      // The point is still live: a fresh state message (the clock moved past the presence timeout).
      await deliver(ingestion, broker, 'state', edgeEvent('state', stateData()))
      expect((await status(f.id)).body.state).toBe('ready')
    }
    finally {
      vi.useRealTimers()
    }
    expect(fetches()).toHaveLength(2)
  }, 15_000)

  it('answers 409 with the reason when the point has no link, and sends no command', async () => {
    // P-02 has no live edge (its last signal is the end of the history).
    const res = await status(historyFinding('P-02').id)
    expect(res.status).toBe(409)
    expect(res.body).toMatchObject({ state: 'unavailable', reason: 'El punto no tiene enlace: la evidencia no está disponible ahora.', code: 'point_offline' })
    await deliver(ingestion, broker, 'state', edgeEvent('state', { online: false, reason: 'connection_lost' }, { seq: 0 }))
    expect((await status(historyFinding('P-01', 1).id)).status).toBe(409)
    expect(fetches()).toHaveLength(0)
  })

  it('answers 503 without a broker link of the cloud', async () => {
    broker.online = false
    const res = await status(historyFinding().id)
    expect(res.status).toBe(503)
    expect(res.body.reason).toContain('Sin conexión con el borde')
  })

  it('answers 404 not_found and 410 gone from the edge, and remembers them (no new command)', async () => {
    const missing = historyFinding('P-01', 2)
    const old = historyFinding('P-01', 3)
    behavior = ({ findingId }) => ({ status: 'failed', errorCode: findingId === missing.id ? 'not_found' : 'gone', result: null })
    expect(await status(missing.id).then(r => [r.status, r.body.state])).toEqual([404, 'not_found'])
    expect(await status(old.id).then(r => [r.status, r.body.state, r.body.reason])).toEqual([410, 'gone', 'La retención de la evidencia venció en el borde.'])
    expect(await status(missing.id).then(r => r.status)).toBe(404)
    expect(fetches()).toHaveLength(2)
  })

  it('answers 202 when the edge is busy (too many renders), and sends a new command after Retry-After', async () => {
    behavior = () => ({ status: 'rejected', errorCode: 'busy', result: null })
    const f = historyFinding()
    const res = await status(f.id)
    expect(res.status).toBe(202)
    expect(res.body).toMatchObject({ state: 'pending', retryAfterSeconds: 2 })
    expect((await status(f.id)).status).toBe(202)
    expect(fetches()).toHaveLength(1)
    behavior = okAnswer
    // The busy block uses the wall clock (Date.now): move it past BUSY_MS instead of waiting.
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      vi.setSystemTime(Date.now() + 2100)
      expect((await status(f.id)).body.state).toBe('ready')
    }
    finally {
      vi.useRealTimers()
    }
    expect(fetches()).toHaveLength(2)
  })

  it('answers 409 when the edge fails the command, and retries after a short time', async () => {
    behavior = () => ({ status: 'failed', errorCode: 'internal', result: null })
    const res = await status(historyFinding().id)
    expect(res.status).toBe(409)
    expect(res.body.reason).toContain('El borde no entregó la evidencia')
    expect(Number(res.headers.get('retry-after'))).toBeGreaterThan(0)
  })

  it('refuses a response of another kind or with a thumbnail over the contract limit', async () => {
    behavior = ({ kind }) => ({ status: 'ok', errorCode: null, result: { kind: kind === 'clip' ? 'thumbnail' : 'clip', sha256: sha(JPEG), bytes: 10, durationMs: 1000, frame: { width: 10, height: 10 } } })
    const res = await status(historyFinding().id)
    expect(res.status).toBe(409)
    expect(ds.evidence.get(historyFinding().id)?.expected.thumbnail).toBeUndefined()
  })

  it('limits the new commands per user and minute (429), but not the files already stored', async () => {
    behavior = () => ({ status: 'failed', errorCode: 'not_found', result: null })
    const findings = ds.findings.filter(f => f.pointId === 'P-01' && f.publishedAt).slice(0, FETCHES_PER_MINUTE + 1)
    const codes: number[] = []
    for (const f of findings) codes.push((await status(f.id)).status)
    expect(codes.slice(0, FETCHES_PER_MINUTE).every(c => c === 404)).toBe(true)
    expect(codes.at(-1)).toBe(429)
    expect(fetches()).toHaveLength(FETCHES_PER_MINUTE)
    // Another user still has its own budget.
    expect((await status(findings.at(-1)!.id, 'image', USERS.admin)).status).toBe(404)
    expect(evidenceFlightCount()).toBeGreaterThan(0)
  })

  it('shows the boxes of a render only with its verified file: none while it is on its way or after a refused upload', async () => {
    uploads = false
    const f = historyFinding()
    const first = await status(f.id)
    expect(first.status).toBe(202)
    // The response is in (it carries the boxes), the file is not: the boxes wait for the file.
    expect(ds.evidence.get(f.id)?.expected.thumbnail?.render?.boxes).toHaveLength(2)
    expect(first.body.boxes).toEqual([])
    expect((await request(fetch, { as: USERS.viewer, path: `/api/tower/findings/${f.id}` })).json).toMatchObject({ evidence: { image: 'on_demand', boxes: [] } })
    const altered = Buffer.from(JPEG)
    altered[20] = (altered[20]! + 1) % 256
    expect(await upload(f.id, 'thumbnail', altered)).toBe(422)
    const refused = await status(f.id)
    expect(refused.status).toBe(409)
    expect(refused.body.boxes).toEqual([])
    // The verified file brings its boxes in the same step.
    expect(await upload(f.id, 'thumbnail')).toBe(201)
    expect(ds.findingsById.get(f.id)?.evidence.boxes[0]).toMatchObject({ kind: 'person', bbox: [0.5, 0.5, 0.1, 0.2] })
  }, 15_000)

  it('keeps the boxes of the stored image whatever the order of the image and clip requests', async () => {
    // A clip gives the boxes of its thumbnail frame; this edge gives other boxes for the clip to tell them apart.
    behavior = data => okAnswer(data) && data.kind === 'clip'
      ? { status: 'ok', errorCode: null, result: { ...(okAnswer(data)!.result as object), boxes: [{ kind: 'person', bbox: [128, 72, 64, 72] }] } }
      : okAnswer(data)
    const clipFirst = historyFinding('P-01', 4)
    expect((await status(clipFirst.id, 'clip')).body.boxes).toEqual([expect.objectContaining({ bbox: [0.1, 0.1, 0.05, 0.1] })])
    expect((await status(clipFirst.id)).body.boxes).toHaveLength(2)
    expect((await status(clipFirst.id, 'clip')).body.boxes).toHaveLength(2)
    const imageFirst = historyFinding('P-01', 5)
    expect((await status(imageFirst.id)).body.boxes).toHaveLength(2)
    expect((await status(imageFirst.id, 'clip')).body.boxes).toHaveLength(2)
    expect(fetches()).toHaveLength(4)
  })

  it('binds the boxes to the expectation the stored file matched: a later response never changes them', () => {
    const f = historyFinding()
    const render = (x: number) => ({ boxes: [{ kind: 'person' as const, bbox: [x, 100, 50, 100] as [number, number, number, number] }], frame: { width: 1000, height: 1000 } })
    const first = render(100)
    registerFetchedEvidence(ds, f, 'thumbnail', { sha256: sha(JPEG), bytes: JPEG.byteLength }, first.boxes, first.frame)
    const target = uploadTarget(ds, f.id, f.pointId, 'thumbnail')!
    // A second response (another render) arrives while the first file is on its way: the file still matches the first.
    const second = render(700)
    registerFetchedEvidence(ds, f, 'thumbnail', { sha256: 'b'.repeat(64), bytes: 10 }, second.boxes, second.frame)
    expect(ds.findingsById.get(f.id)?.evidence.boxes).toEqual([])
    markStored(ds, target.finding, 'thumbnail', '/evidence/test.jpg', target.expected)
    expect(ds.findingsById.get(f.id)?.evidence.boxes).toEqual([expect.objectContaining({ bbox: [0.1, 0.1, 0.05, 0.1] })])
    expect(ds.findingsById.get(f.id)?.frame).toEqual({ width: 1000, height: 1000 })
    // A response for a kind already stored changes nothing: neither the boxes nor the expected file.
    const third = render(400)
    registerFetchedEvidence(ds, f, 'thumbnail', { sha256: 'c'.repeat(64), bytes: 10 }, third.boxes, third.frame)
    expect(ds.findingsById.get(f.id)?.evidence.boxes).toEqual([expect.objectContaining({ bbox: [0.1, 0.1, 0.05, 0.1] })])
    // The expectation of the stored kind is the one its file matched, not the later response.
    expect(ds.evidence.get(f.id)?.expected.thumbnail?.sha256).toBe(sha(JPEG))
  })

  it('keeps the boxes and the clip length of a fetched file on the finding record, also for a reviewed finding', async () => {
    const f = ds.findings.find(x => x.pointId === 'P-01' && x.source === 'seed' && x.publishedAt && x.review.status === 'pending')!
    expect((await request(fetch, { as: USERS.analyst, method: 'POST', path: `/api/tower/findings/${f.id}/decision`, body: { decision: 'confirm' } })).status).toBe(200)
    expect((await status(f.id, 'clip', USERS.analyst)).status).toBe(200)
    expect(ds.findingsById.get(f.id)?.evidence).toMatchObject({ clipSeconds: 8, boxes: [{ kind: 'person', bbox: [0.5, 0.5, 0.1, 0.2] }, { kind: 'vehicle' }] })
    expect(ds.findingsById.get(f.id)?.frame).toEqual({ width: 1280, height: 720 })
    const detail = (await request(fetch, { as: USERS.analyst, path: `/api/tower/findings/${f.id}` })).json as FindingDetail
    expect(detail.review.status).toBe('confirmed')
    expect(detail.evidence.boxes).toHaveLength(2)
  })

  it('uses the store of now after a seed reload: the old flights are forgotten and a command in flight writes into the new store', async () => {
    const f = historyFinding()
    uploads = false
    expect((await status(f.id)).status).toBe(202)
    expect(evidenceFlightCount()).toBe(1)
    const next = new TowerStore()
    await applySeedBundle(next, await frozenBundle())
    swapTowerStore(next)
    // The expectation of the old store is gone with it: no request waits 120 s for an upload that cannot be stored.
    expect(evidenceFlightCount()).toBe(0)
    await deliver(ingestion, broker, 'state', edgeEvent('state', stateData()))
    uploads = true
    // The reload happens while the next command is on its way.
    const third = new TowerStore()
    await applySeedBundle(third, await frozenBundle())
    behavior = (data) => {
      swapTowerStore(third)
      return okAnswer(data)
    }
    // The swap wakes the waiting request (202, Retry-After); the next request finds the file in the new store.
    expect([200, 202]).toContain((await status(f.id)).status)
    behavior = okAnswer
    const res = await status(f.id)
    expect(res.status).toBe(200)
    expect(res.body.boxes).toHaveLength(2)
    expect(third.evidence.get(f.id)?.stored.thumbnail).toBeDefined()
    expect(next.evidence.get(f.id)?.expected.thumbnail).toBeUndefined()
    expect(ds.evidence.get(f.id)?.stored.thumbnail).toBeUndefined()
    expect(fetches()).toHaveLength(2)
  })

  it(`limits the new commands per user and UTC day (${FETCHES_PER_DAY}), in addition to the limit per minute`, async () => {
    const noon = Date.parse('2026-11-12T12:00:00Z')
    const outcomes = Array.from({ length: FETCHES_PER_DAY }, (_, i) => takeFetchBudget('u-test-daily', noon + i * 2100))
    expect(outcomes.every(o => o === 'ok')).toBe(true)
    expect(takeFetchBudget('u-test-daily', noon + FETCHES_PER_DAY * 2100)).toBe('day')
    expect(takeFetchBudget('u-test-other', noon + FETCHES_PER_DAY * 2100)).toBe('ok')
    expect(takeFetchBudget('u-test-daily', noon + 86_400_000)).toBe('ok')
    // Through the endpoint: a user at the daily limit gets 429 with its reason, and no command is sent.
    const now = Date.now()
    const start = now - 61_000 - FETCHES_PER_DAY * 2100
    if (Math.floor(start / 86_400_000) !== Math.floor(now / 86_400_000)) return
    for (let i = 0; i < FETCHES_PER_DAY; i++) takeFetchBudget(USERS.viewer.sub, start + i * 2100)
    const res = await status(historyFinding().id)
    expect(res.status).toBe(429)
    expect(res.body.reason).toBe(EVIDENCE_REASONS.dailyLimit)
    expect(fetches()).toHaveLength(0)
  })

  it('answers 404 for a finding out of the point scope, before any command', async () => {
    const res = await status(historyFinding().id, 'image', P03_ONLY)
    expect(res.status).toBe(404)
    expect(fetches()).toHaveLength(0)
  })

  it('keeps the detail of a live finding with the boxes of the finding until the edge answers a fetch', async () => {
    const f = historyFinding()
    const detail = (await request(fetch, { as: USERS.viewer, path: `/api/tower/findings/${f.id}` })).json as FindingDetail
    expect(detail.evidence.boxes).toEqual([])
    await status(f.id)
    expect(ds.findingsById.get(f.id)?.frame).toEqual({ width: 1280, height: 720 })
  })
})

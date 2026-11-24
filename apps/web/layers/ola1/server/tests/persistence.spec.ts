// Tests of the persistence seam (persistence/port.ts), without a database:
// - Apply then persist: every ingest message commits its journal in one call, with the expected changes, and the
//   journal of the store is empty after each step. The seed load journals every durable record and drains as it goes.
// - Persist then apply: a converted handler commits its action and its audit entry in one call. A failed commit answers
//   500 (503 for a machine upload) and leaves the memory as it was.
// - Incident ids never repeat (deletions, reload, failed commits).
import { createHash } from 'node:crypto'
import { rm } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { edgeSource, makeEvent, MESSAGE_TYPES } from '@gchub/edge-contract'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createHandlerApp, fill, request, routeOf } from '~~/server/tests/harness'
import type { TestFetch } from '~~/server/tests/harness'
import { testRuntimeConfig } from '~~/server/tests/runtime-config'
import type { ZonesResponse } from '../../shared/ola1-config'
import type { EdgeIngestion } from '../edge/runtime'
import type { Ola1Change, Ola1ChangeKind, RecordingPersistence } from '../persistence/port'
import { recordingPersistence, setOla1Persistence } from '../persistence/port'
import { applySeedBundle, SEED_DRAIN_RECORDS } from '../store/seed'
import type { Ola1Store } from '../store/store'
import { KNOWN_USER_SEEN_STEP_MS, Ola1Store as Store, setOla1Clock } from '../store/store'
import { ola1State } from '../utils/ola1-data'
import type { FakeBroker } from './edge-helpers'
import { deliver, edgeEvent, enableSimMode, fakeBroker, findingData, inventoryData, iso, observationsData, startTestIngestion, stateData, TEST_UPLOAD_TOKEN } from './edge-helpers'
import { FINDING_P01_PENDING, HANDLER_CASES, USERS } from './handlers.cases'
import { frozenBundle, resetOla1State, resetOla1Store } from './state'

const API_DIR = fileURLToPath(new URL('../api', import.meta.url))
const JPEG = Buffer.from([0xFF, 0xD8, 0xFF, 0xE0, ...Array.from({ length: 120 }, (_, i) => i % 256), 0xFF, 0xD9])
const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')

let fetch: TestFetch
let ds: Ola1Store
let broker: FakeBroker
let ingestion: EdgeIngestion
let evidenceDir: string
let persistence: RecordingPersistence
let ackSeq = 1_000_000

beforeAll(async () => {
  vi.spyOn(console, 'info').mockImplementation(() => undefined)
  evidenceDir = await enableSimMode()
  fetch = (await createHandlerApp(API_DIR)).fetch
  broker = fakeBroker()
  ingestion = await startTestIngestion(broker)
})

afterAll(async () => {
  await ingestion.stop()
  setOla1Persistence(null)
  await rm(evidenceDir, { recursive: true, force: true })
})

beforeEach(async () => {
  resetOla1State()
  ds = await resetOla1Store(null)
  persistence = recordingPersistence()
  setOla1Persistence(persistence)
})

const kinds = (changes: readonly Ola1Change[]) => changes.map(c => c.kind)

/** Delivers one message and returns the commits it made (one at most). */
async function commitsOf(kind: Parameters<typeof deliver>[2], payload: unknown, pointId = 'P-01'): Promise<Ola1Change[][]> {
  const before = persistence.commits.length
  await deliver(ingestion, broker, kind, payload, pointId)
  expect(ds.pendingChanges, 'the journal is drained after each message').toBe(0)
  return persistence.commits.slice(before)
}

describe('apply then persist: one commit per ingest message', () => {
  it('commits the inventory of a new point with its zones', async () => {
    const commits = await commitsOf('inventory', edgeEvent('inventory', inventoryData('P-11'), { pointId: 'P-11' }), 'P-11')
    expect(commits).toHaveLength(1)
    const [change] = commits[0]!
    expect(change).toMatchObject({ kind: 'inventory.set', pointId: 'P-11', source: 'live', zones: [{ id: 'Z-P11-MON', pointId: 'P-11' }] })
    expect((change as { at: string }).at).toMatch(/Z$/)
  })

  it('commits nothing for a state message (presence is not durable)', async () => {
    expect(await commitsOf('state', edgeEvent('state', stateData()))).toEqual([])
  })

  it('commits an observation period as one bucket upsert', async () => {
    const commits = await commitsOf('obs', edgeEvent('obs', observationsData()))
    expect(commits.map(kinds)).toEqual([['bucket.upsert']])
    expect(commits[0]![0]).toMatchObject({ pointId: 'P-01', zoneId: 'Z-P01-ACC', period: { observations: 10, compliant: 8, source: 'live' } })
  })

  it('commits a finding with its evidence record, its manifest, its end and its stored file', async () => {
    const data = findingData({ thumbnail: { sha256: sha(JPEG), bytes: JPEG.byteLength } })
    expect((await commitsOf('finding', edgeEvent('finding', data))).map(kinds)).toEqual([['finding.added', 'evidence.record']])
    const now = iso(Date.now())
    const manifest = { findingId: data.findingId, pointId: 'P-01', cameraId: data.cameraId, files: [{ kind: 'thumbnail', sha256: sha(JPEG), bytes: JPEG.byteLength, capturedAt: now, capturedUntil: now }] }
    const commits = await commitsOf('evidence', edgeEvent('evidence', manifest))
    expect(commits.map(kinds)).toEqual([['evidence.record']])
    expect(commits[0]![0]).toMatchObject({ findingId: data.findingId, announced: ['thumbnail'], expected: { thumbnail: { sha256: sha(JPEG), source: 'manifest' } }, stored: {} })
    const closed = await commitsOf('finding', edgeEvent('finding', { ...data, status: 'closed', closedAt: iso(Date.now()) }))
    expect(closed.map(kinds)).toEqual([['finding.closed']])
    expect(closed[0]![0]).toMatchObject({ findingId: data.findingId, closedAt: ds.findingsById.get(data.findingId)!.closedAt })
  })

  it('commits health and telemetry, and the automatic incident with its health key in the same commit', async () => {
    await deliver(ingestion, broker, 'state', edgeEvent('state', stateData()))
    const down = { component: 'camera', cameraId: 'P-01-TOP', status: 'down', reason: 'video_loss', observedAt: iso(Date.now()) }
    const event = edgeEvent('health', down)
    const opened = await commitsOf('health', event)
    expect(opened.map(kinds)).toEqual([['health.added', 'incident.added']])
    expect(opened[0]![0]).toMatchObject({ eventId: event.id, health: { pointId: 'P-01', status: 'down', source: 'live' } })
    const incident = opened[0]![1] as Extract<Ola1Change, { kind: 'incident.added' }>
    expect(incident).toMatchObject({ healthKey: 'camera:P-01-TOP', incident: { id: ola1State().incidents[0]!.id, pointId: 'P-01', status: 'open' } })
    const resolved = await commitsOf('health', edgeEvent('health', { ...down, status: 'ok', reason: null }))
    expect(resolved.map(kinds)).toEqual([['health.added', 'incident.updated']])
    expect(resolved[0]![1]).toMatchObject({ incidentId: incident.incident.id, status: 'resolved' })
    const tel = { batteryPct: 60, solarW: 0, loadW: 1, link: { type: 'lte', latencyMs: 1 }, edgeTempC: 1, inferenceFps: 1, camerasOnline: 4, queueLength: 0, clockOffsetMs: 0, observedAt: iso(Date.now()) }
    expect((await commitsOf('tel', edgeEvent('tel', tel))).map(kinds)).toEqual([['sample.upsert']])
  })

  it('commits a derived link outage when the Will arrives and closes the same outage id later', async () => {
    await deliver(ingestion, broker, 'state', edgeEvent('state', stateData()))
    const will = makeEvent({ type: MESSAGE_TYPES.state, source: edgeSource('P-01'), seq: 0, data: { online: false, reason: 'connection_lost' } })
    const opened = await commitsOf('state', will)
    expect(opened.map(kinds)).toEqual([['outage.added']])
    const outage = (opened[0]![0] as Extract<Ola1Change, { kind: 'outage.added' }>).outage
    expect(outage).toMatchObject({ pointId: 'P-01', source: 'derived', end: null })
    expect(outage.id).toMatch(/^[0-9a-f-]{36}$/)
    const closed = await commitsOf('state', edgeEvent('state', stateData()))
    expect(closed.map(kinds)).toEqual([['outage.closed']])
    expect(closed[0]![0]).toMatchObject({ outageId: outage.id, pointId: 'P-01' })
  })

  it('commits the zone delivery of a cfg/ack with its message', async () => {
    await deliver(ingestion, broker, 'state', edgeEvent('state', stateData()))
    const zoneId = ds.currentZones('P-01')[0]!.id
    const zone = { name: 'Acceso principal', kind: 'restricted', polygon: [[-20, 10], [5, 12], [6, -4], [-18, -6]], activeEventTypeIds: ['no_helmet'], schedule: 'always' }
    expect((await request(fetch, { as: USERS.admin, method: 'PUT', path: `/api/ola1/zones/${zoneId}`, body: zone })).status).toBe(200)
    const published = (await request(fetch, { as: USERS.admin, method: 'POST', path: '/api/ola1/zones/publish', body: { pointId: 'P-01', reason: 'Prueba de entrega al borde' } })).json as ZonesResponse
    const ack = makeEvent({ type: MESSAGE_TYPES.cfgAck, source: edgeSource('P-01'), seq: ++ackSeq, data: { kind: 'zones', version: published.publishedVersion, appliedAt: iso(Date.now()), status: 'applied' } })
    const commits = await commitsOf('cfg_ack', ack)
    expect(commits.map(kinds)).toEqual([['zone.delivery']])
    expect(commits[0]![0]).toMatchObject({ pointId: 'P-01', version: published.publishedVersion, versionStatus: 'delivered', delivery: 'delivered' })
    expect(ola1State().zones?.delivery.get('P-01')).toBe('delivered')
  })

  it('keeps an applied message in memory and logs the failed commit (the single failure hook)', async () => {
    const log = vi.mocked(console.info)
    log.mockClear()
    persistence.fail = true
    const data = findingData()
    await deliver(ingestion, broker, 'finding', edgeEvent('finding', data))
    expect(ds.findingsById.has(data.findingId)).toBe(true)
    expect(ds.pendingChanges).toBe(0)
    expect(persistence.commits).toEqual([])
    expect(log.mock.calls.some(c => String(c[0]).includes('"action":"edge_message_failed"') && String(c[0]).includes('"reason":"persist_error"'))).toBe(true)
  })
})

describe('persist then apply: machine upload of an evidence file', () => {
  async function liveFindingWithManifest(): Promise<string> {
    const data = findingData({ thumbnail: { sha256: sha(JPEG), bytes: JPEG.byteLength } })
    await deliver(ingestion, broker, 'finding', edgeEvent('finding', data))
    const now = iso(Date.now())
    await deliver(ingestion, broker, 'evidence', edgeEvent('evidence', { findingId: data.findingId, pointId: 'P-01', cameraId: data.cameraId, files: [{ kind: 'thumbnail', sha256: sha(JPEG), bytes: JPEG.byteLength, capturedAt: now, capturedUntil: now }] }))
    return data.findingId
  }

  async function upload(findingId: string): Promise<number> {
    const headers = new Headers({ 'content-type': 'image/jpeg', 'x-content-sha256': sha(JPEG), 'x-point-id': 'P-01', 'authorization': `Bearer ${TEST_UPLOAD_TOKEN}`, 'content-length': String(JPEG.byteLength) })
    const url = new URL(`/api/edge/v1/evidence/${findingId}/thumbnail`, testRuntimeConfig.public.appOrigin)
    return (await fetch(new Request(url, { method: 'PUT', headers, body: new Uint8Array(JPEG) }))).status
  }

  it('answers 503 and keeps the memory when the commit fails; the retry commits the record and the finding evidence once', async () => {
    const findingId = await liveFindingWithManifest()
    const before = persistence.commits.length
    persistence.fail = true
    expect(await upload(findingId)).toBe(503)
    expect(ds.evidence.get(findingId)?.stored.thumbnail).toBeUndefined()
    expect(ds.evidence.get(findingId)?.uploading.size).toBe(0)
    expect(ds.findingsById.get(findingId)?.evidence.complete).toBe(false)
    persistence.fail = false
    expect(await upload(findingId)).toBe(201)
    const commits = persistence.commits.slice(before)
    expect(commits.map(kinds)).toEqual([['evidence.record', 'finding.evidence']])
    expect(commits[0]![1]).toMatchObject({ findingId, evidence: { complete: true } })
    expect(ds.evidence.get(findingId)?.stored.thumbnail?.file).toBe((commits[0]![0] as Extract<Ola1Change, { kind: 'evidence.record' }>).stored.thumbnail?.file)
    expect(ds.pendingChanges).toBe(0)
  })
})

describe('the seed load journals every durable record', () => {
  it('hands every change to the sink in bounded batches, drains the journal, and gives seed outages a stable id', async () => {
    const batches: Ola1Change[][] = []
    const store = new Store()
    await applySeedBundle(store, await frozenBundle(), (changes) => {
      batches.push(changes)
    })
    expect(store.pendingChanges).toBe(0)
    const all = batches.flat()
    const count = (kind: Ola1ChangeKind) => all.filter(c => c.kind === kind).length
    expect(count('inventory.set')).toBe(store.inventory.size)
    expect(count('finding.added')).toBe(store.findings.length)
    expect(count('outage.added')).toBe(store.outages.length)
    expect(count('seed.incident.added')).toBe(store.incidents.length)
    expect(count('maintenance.added')).toBe(store.maintenance.length)
    expect(count('seed.audit.added')).toBe(store.seedAudit.length)
    expect(count('seed.scope.set')).toBe(store.seedScopes.size)
    expect(count('seed.info')).toBe(1)
    expect(count('evidence.record')).toBe([...store.evidence.values()].filter(e => e.announced.size > 0).length)
    for (const kind of ['bucket.upsert', 'health.added', 'sample.upsert', 'known-user.noted'] as const) expect(count(kind), kind).toBeGreaterThan(0)
    expect(Math.max(...batches.map(b => b.length))).toBeLessThanOrEqual(SEED_DRAIN_RECORDS + 10)
    // Nothing ephemeral and nothing of the user state comes from the seed.
    expect(new Set(kinds(all)).has('incident.added')).toBe(false)
    // The same seed line gives the same outage id on a new import.
    const again = new Store()
    await applySeedBundle(again, await frozenBundle())
    expect(again.outages.map(o => o.id)).toEqual(store.outages.map(o => o.id))
    expect(new Set(store.outages.map(o => o.id)).size).toBe(store.outages.length)
  })
})

describe('persist then apply: converted handlers', () => {
  const CONVERTED: Record<string, Ola1ChangeKind[]> = {
    'ola1/findings/[id]/decision.post.ts': ['review.set', 'audit.added'],
    'ola1/findings/[id]/notes.post.ts': ['trace.added', 'audit.added'],
    'ola1/findings/[id]/preserve.post.ts': ['preserved.added', 'trace.added', 'audit.added'],
    'ola1/findings/[id]/export.post.ts': ['export.sequence', 'trace.added', 'audit.added'],
    'ola1/incidents/index.post.ts': ['incident.added', 'audit.added'],
    'ola1/users/[sub]/scope.put.ts': ['scope.set', 'audit.added'],
  }

  /** The durable fields of the user state, as plain data. */
  const durableState = () => {
    const s = ola1State()
    return JSON.stringify({
      reviews: [...s.reviews],
      extraTrace: [...s.extraTrace],
      preserved: [...s.preserved],
      incidents: s.incidents,
      audit: s.audit,
      scopes: [...s.scopes],
      exportSequence: s.exportSequence,
    })
  }

  const send = (file: string) => {
    const row = HANDLER_CASES.find(r => r.file === file)!
    const route = routeOf(file)
    return request(fetch, { as: USERS.admin, method: route.method.toUpperCase(), path: fill(route.path, row.ok.params), query: row.ok.query, body: row.ok.body })
  }

  it.each(Object.entries(CONVERTED))('%s: a failed commit answers 500 and changes nothing; a good one commits the action and its audit entry once', async (file, expected) => {
    const before = durableState()
    persistence.fail = true
    expect((await send(file)).status).toBe(500)
    expect(durableState()).toBe(before)
    persistence.fail = false
    const res = await send(file)
    expect(res.status).toBe(HANDLER_CASES.find(r => r.file === file)!.ok.status ?? 200)
    // `known-user.noted` is a best-effort write of its own (not part of the action).
    const commits = persistence.commits.filter(c => c.some(change => change.kind !== 'known-user.noted'))
    expect(commits.map(kinds)).toEqual([expected])
    const audit = commits[0]!.find(c => c.kind === 'audit.added') as Extract<Ola1Change, { kind: 'audit.added' }>
    expect(ola1State().audit[0]).toEqual(audit.entry)
    expect(audit.entry.user.sub).toBe(USERS.admin.sub)
  })

  it('writes the known user of a session once, and again only after a material change', async () => {
    const path = `/api/ola1/findings/${FINDING_P01_PENDING}`
    const noted = () => persistence.changes().filter(c => c.kind === 'known-user.noted' && c.user.sub === USERS.viewer.sub)
    for (let i = 0; i < 3; i++) expect((await request(fetch, { as: USERS.viewer, path })).status).toBe(200)
    await vi.waitFor(() => expect(noted()).toHaveLength(1))
    expect(noted()[0]).toMatchObject({ user: { sub: USERS.viewer.sub, roles: USERS.viewer.roles } })
    // The last visit is written again only when it is 5 min newer than the last one written.
    const later = Date.now() + KNOWN_USER_SEEN_STEP_MS + 1000
    setOla1Clock(() => later)
    expect((await request(fetch, { as: USERS.viewer, path })).status).toBe(200)
    await vi.waitFor(() => expect(noted()).toHaveLength(2))
    expect(noted()[1]).toMatchObject({ user: { lastSeenAt: new Date(later).toISOString() } })
  })
})

describe('incident ids', () => {
  const create = async () => {
    const res = await request(fetch, { as: USERS.admin, method: 'POST', path: '/api/ola1/incidents', body: { pointId: 'P-01', component: 'link', description: 'Incidente de prueba del enlace.' } })
    return res
  }
  const numberOf = (id: string) => Number(/^INC-(\d+)$/.exec(id)?.[1])

  it('starts after the highest seed id and never gives an id twice (deletions, failed commits, reload)', async () => {
    const seedTop = Math.max(0, ...ds.incidents.map(i => numberOf(i.id)))
    const first = (await create()).json as { id: string }
    expect(first.id).toBe(`INC-${String(seedTop + 1).padStart(4, '0')}`)
    // The incidents leave the memory: a new one still gets a higher number.
    ola1State().incidents = []
    const second = (await create()).json as { id: string }
    expect(numberOf(second.id)).toBeGreaterThan(numberOf(first.id))
    // A failed commit skips its number.
    persistence.fail = true
    expect((await create()).status).toBe(500)
    persistence.fail = false
    const third = (await create()).json as { id: string }
    expect(numberOf(third.id)).toBe(numberOf(second.id) + 2)
    // A new store from the seed (reload) does not bring the count back.
    ds = await resetOla1Store(null)
    const fourth = (await create()).json as { id: string }
    expect(numberOf(fourth.id)).toBeGreaterThan(numberOf(third.id))
  })
})

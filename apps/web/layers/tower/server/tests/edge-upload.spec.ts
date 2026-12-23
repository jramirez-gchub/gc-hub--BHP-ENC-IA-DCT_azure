// Tests of the machine endpoint PUT /api/edge/v1/evidence/:findingId/:kind (live ingestion, 04_contrato_api.md §8).
// The edge authenticates with a bearer token, not with a user session.
import { createHash } from 'node:crypto'
import { mkdir, readdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { authFor, createHandlerApp, request } from '~~/server/tests/harness'
import type { TestFetch, TestUser } from '~~/server/tests/harness'
import { testRuntimeConfig } from '~~/server/tests/runtime-config'
import type { FindingDetail } from '../../shared/tower'
import { EVIDENCE_REASONS } from '../edge/evidence-fetch'
import { EVIDENCE_FILE, evidenceUsage, onFetchedEvidenceEvicted, pruneEvidenceFiles, reconcileDecision, reconcileEvidenceDir, SNAPSHOT_FILE, storeEvidence, storeVerified, touchEvidenceFile, UploadError } from '../edge/evidence'
import { evidenceFilesInUse } from '../edge/live'
import { setTowerPersistence } from '../persistence/port'
import type { EdgeIngestion } from '../edge/runtime'
import { applySeedBundle } from '../store/seed'
import { TowerStore, swapTowerStore } from '../store/store'
import { towerState } from '../utils/tower-data'
import type { FakeBroker } from './edge-helpers'
import { deliver, edgeEvent, enableSimMode, fakeBroker, findingData, iso, startTestIngestion, TEST_UPLOAD_TOKEN } from './edge-helpers'
import { USERS } from './handlers.cases'
import { frozenBundle, resetTowerState, resetTowerStore, writableTowerState } from './state'

const API_DIR = fileURLToPath(new URL('../api', import.meta.url))
const P03_ONLY: TestUser = { sub: 'u-test-p03-only', name: 'Usuario de prueba P-03', roles: ['analyst'] }
const JPEG = Buffer.from([0xFF, 0xD8, 0xFF, 0xE0, ...Array.from({ length: 200 }, (_, i) => i % 256), 0xFF, 0xD9])
const MP4 = Buffer.from('synthetic test clip, not a real video '.repeat(40))
const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')

let fetch: TestFetch
let ds: TowerStore
let broker: FakeBroker
let ingestion: EdgeIngestion
let evidenceDir: string

beforeAll(async () => {
  vi.spyOn(console, 'info').mockImplementation(() => undefined)
  evidenceDir = await enableSimMode()
  fetch = (await createHandlerApp(API_DIR)).fetch
  broker = fakeBroker()
  ingestion = await startTestIngestion(broker)
})

afterAll(async () => {
  await ingestion.stop()
  await rm(evidenceDir, { recursive: true, force: true })
})

beforeEach(async () => {
  resetTowerState()
  ds = await resetTowerStore(null)
  writableTowerState().scopes.set(P03_ONLY.sub, ['P-03'])
  for (const name of await readdir(evidenceDir)) await rm(`${evidenceDir}/${name}`, { force: true })
})

afterEach(() => {
  testRuntimeConfig.tower.edge.enabled = true
  testRuntimeConfig.tower.edge.evidenceQuotaBytes = 10_000_000_000
  testRuntimeConfig.tower.edge.evidenceFetchedBytes = 2_000_000_000
})

interface Upload {
  findingId: string
  kind?: string
  body?: Buffer
  token?: string | null
  contentType?: string
  contentLength?: string | null
  sha256?: string
  pointId?: string
  as?: TestUser
  method?: string
}

/** Sends the upload like the edge does: raw body, bearer token and the four headers. */
async function upload(u: Upload) {
  const body = u.body ?? JPEG
  const headers = new Headers({
    'content-type': u.contentType ?? 'image/jpeg',
    'x-content-sha256': u.sha256 ?? sha(body),
    'x-point-id': u.pointId ?? 'P-01',
  })
  if (u.token !== null) headers.set('authorization', `Bearer ${u.token ?? TEST_UPLOAD_TOKEN}`)
  if (u.contentLength !== null) headers.set('content-length', u.contentLength ?? String(body.byteLength))
  const url = new URL(`/api/edge/v1/evidence/${u.findingId}/${u.kind ?? 'thumbnail'}`, testRuntimeConfig.public.appOrigin)
  const res = await fetch(new Request(url, { method: u.method ?? 'PUT', headers, body: new Uint8Array(body) }), u.as ? { auth: authFor(u.as) } : {})
  return { status: res.status, text: await res.text() }
}

/** A live finding of P-01 with a manifest for the given files. */
async function liveFinding(files: { kind: 'thumbnail' | 'clip', bytes: Buffer }[] = [{ kind: 'thumbnail', bytes: JPEG }]) {
  const thumb = files.find(f => f.kind === 'thumbnail')
  const clip = files.find(f => f.kind === 'clip')
  const data = findingData({
    thumbnail: thumb ? { sha256: sha(thumb.bytes), bytes: thumb.bytes.byteLength } : null,
    clip: clip ? { sha256: sha(clip.bytes), bytes: clip.bytes.byteLength, durationMs: 8000 } : null,
  })
  await deliver(ingestion, broker, 'finding', edgeEvent('finding', data))
  if (files.length) {
    const now = iso(Date.now())
    const manifest = {
      findingId: data.findingId,
      pointId: 'P-01',
      cameraId: data.cameraId,
      files: files.map(f => ({ kind: f.kind, sha256: sha(f.bytes), bytes: f.bytes.byteLength, capturedAt: now, capturedUntil: now })),
    }
    await deliver(ingestion, broker, 'evidence', edgeEvent('evidence', manifest))
  }
  return data.findingId
}

describe('PUT /api/edge/v1/evidence/:findingId/:kind', () => {
  it('answers 404 when the live ingestion is off, also with a valid token', async () => {
    const id = await liveFinding()
    testRuntimeConfig.tower.edge.enabled = false
    expect((await upload({ findingId: id })).status).toBe(404)
  })

  it('answers 401 without a token, with a wrong token and with a user session instead of a token', async () => {
    const id = await liveFinding()
    expect((await upload({ findingId: id, token: null })).status).toBe(401)
    expect((await upload({ findingId: id, token: `${TEST_UPLOAD_TOKEN}x` })).status).toBe(401)
    expect((await upload({ findingId: id, token: 'short' })).status).toBe(401)
    expect((await upload({ findingId: id, token: null, as: USERS.admin })).status).toBe(401)
  })

  it('answers 400 to invalid params and headers, 411 without Content-Length, 415 to a wrong type', async () => {
    const id = await liveFinding()
    expect((await upload({ findingId: id, kind: 'image' })).status).toBe(400)
    expect((await upload({ findingId: id.toUpperCase() })).status).toBe(400)
    expect((await upload({ findingId: id, pointId: 'P-1' })).status).toBe(400)
    expect((await upload({ findingId: id, sha256: 'abc' })).status).toBe(400)
    expect((await upload({ findingId: id, contentLength: null })).status).toBe(411)
    expect((await upload({ findingId: id, contentType: 'video/mp4' })).status).toBe(415)
    expect((await upload({ findingId: id, contentType: 'multipart/form-data; boundary=x' })).status).toBe(400)
  })

  it('refuses path traversal in the params', async () => {
    for (const findingId of ['..%2F..%2Fetc%2Fpasswd', '..', '%2e%2e', `${'0'.repeat(8)}-0000-0000-0000-${'0'.repeat(12)}%2F..`]) {
      const res = await upload({ findingId })
      expect([400, 404], findingId).toContain(res.status)
    }
    const id = await liveFinding()
    expect([400, 404]).toContain((await upload({ findingId: id, kind: '..%2Fthumbnail' })).status)
    expect(await readdir(evidenceDir)).toEqual([])
  })

  it('answers 404 for an unknown finding, a finding of the history without a request, another point and a kind without manifest', async () => {
    expect((await upload({ findingId: crypto.randomUUID() })).status).toBe(404)
    expect((await upload({ findingId: ds.findings[0]!.id })).status).toBe(404)
    const id = await liveFinding()
    expect((await upload({ findingId: id, pointId: 'P-02' })).status).toBe(404)
    expect((await upload({ findingId: id, kind: 'clip', body: MP4, contentType: 'video/mp4' })).status).toBe(404)
    const withoutManifest = await liveFinding([])
    expect((await upload({ findingId: withoutManifest })).status).toBe(404)
  })

  it('answers 413 when the body is larger than the manifest', async () => {
    const id = await liveFinding()
    const bigger = Buffer.concat([JPEG, Buffer.from([0])])
    expect((await upload({ findingId: id, body: bigger, sha256: sha(JPEG) })).status).toBe(413)
    expect(await readdir(evidenceDir)).toEqual([])
  })

  it('answers 422 and writes a security log line when the hash does not match', async () => {
    const id = await liveFinding()
    const altered = Buffer.from(JPEG)
    altered[10] = (altered[10]! + 1) % 256
    const log = vi.mocked(console.info)
    log.mockClear()
    // The header copies the manifest hash, but one byte of the body changed.
    expect((await upload({ findingId: id, body: altered, sha256: sha(JPEG) })).status).toBe(422)
    expect(log.mock.calls.map(c => String(c[0])).some(line => line.includes('"type":"security"') && line.includes('edge_evidence_rejected') && line.includes('hash_mismatch'))).toBe(true)
    // The header hash differs from the manifest.
    expect((await upload({ findingId: id, body: altered })).status).toBe(422)
    expect(await readdir(evidenceDir)).toEqual([])
  })

  it('ends the wait of the viewer after a refused upload: 409 with the reason, never `pending` (evidence_tamper)', async () => {
    const id = await liveFinding()
    const altered = Buffer.from(JPEG)
    altered[10] = (altered[10]! + 1) % 256
    expect((await upload({ findingId: id, body: altered, sha256: sha(JPEG) })).status).toBe(422)
    const started = Date.now()
    const res = await request(fetch, { as: USERS.viewer, path: `/api/tower/findings/${id}/evidence/image/status` })
    // No wait for the own upload of the live finding: it was refused.
    expect(Date.now() - started).toBeLessThan(2000)
    expect(res.status).toBe(409)
    expect(res.json).toMatchObject({ state: 'unavailable', reason: EVIDENCE_REASONS.rejected, url: null })
    expect(Number(res.headers.get('retry-after'))).toBeGreaterThan(0)
    // The verified file still wins: the edge sends it again and the viewer gets it.
    expect((await upload({ findingId: id })).status).toBe(201)
    expect((await request(fetch, { as: USERS.viewer, path: `/api/tower/findings/${id}/evidence/image/status` })).json).toMatchObject({ state: 'ready' })
  })

  it('answers 400 to an unknown query parameter, after the token check', async () => {
    const id = await liveFinding()
    const url = new URL(`/api/edge/v1/evidence/${id}/thumbnail?x=1`, testRuntimeConfig.public.appOrigin)
    const headers = { 'authorization': `Bearer ${TEST_UPLOAD_TOKEN}`, 'content-type': 'image/jpeg', 'content-length': String(JPEG.byteLength), 'x-content-sha256': sha(JPEG), 'x-point-id': 'P-01' }
    expect((await fetch(new Request(url, { method: 'PUT', headers, body: new Uint8Array(JPEG) }))).status).toBe(400)
    expect((await fetch(new Request(url, { method: 'PUT', headers: { ...headers, authorization: 'Bearer wrong' }, body: new Uint8Array(JPEG) }))).status).toBe(401)
  })

  it('stores a verified thumbnail and clip (201), is idempotent (200) and refuses another file (409)', async () => {
    const id = await liveFinding([{ kind: 'thumbnail', bytes: JPEG }, { kind: 'clip', bytes: MP4 }])
    expect((await upload({ findingId: id })).status).toBe(201)
    expect((await upload({ findingId: id })).status).toBe(200)
    expect((await upload({ findingId: id, body: MP4, contentType: 'image/jpeg' })).status).toBe(409)
    let detail = (await request(fetch, { as: USERS.viewer, path: `/api/tower/findings/${id}` })).json as FindingDetail
    expect(detail.evidence).toMatchObject({ image: 'stored', clip: 'on_demand', complete: false })

    expect((await upload({ findingId: id, kind: 'clip', body: MP4, contentType: 'video/mp4' })).status).toBe(201)
    detail = (await request(fetch, { as: USERS.viewer, path: `/api/tower/findings/${id}` })).json as FindingDetail
    expect(detail.evidence).toMatchObject({ clipUrl: `/api/tower/findings/${id}/evidence/clip`, image: 'stored', clip: 'stored', complete: true })
    expect(detail.trace.filter(t => t.label.includes('verificad'))).toHaveLength(2)
    // File names come from the finding id and the kind, never from the request.
    expect((await readdir(evidenceDir)).sort()).toEqual([`${id}.clip.mp4`, `${id}.thumbnail.jpg`])
  })

  it('serves the uploaded evidence with the same permission, scope and audit as the fixtures', async () => {
    const id = await liveFinding([{ kind: 'thumbnail', bytes: JPEG }, { kind: 'clip', bytes: MP4 }])
    // Before the upload: 202 with the state (the edge uploads the files it announced), no view in the audit.
    const before = await request(fetch, { as: USERS.viewer, path: `/api/tower/findings/${id}/evidence/thumbnail` })
    expect(before.status).toBe(202)
    expect(before.headers.get('retry-after')).toBe('2')
    expect(before.json).toMatchObject({ state: 'pending', reason: 'Evidencia en camino…' })
    expect(towerState().audit.filter(e => e.action.startsWith('evidence_view'))).toEqual([])

    expect((await upload({ findingId: id })).status).toBe(201)
    expect((await upload({ findingId: id, kind: 'clip', body: MP4, contentType: 'video/mp4' })).status).toBe(201)
    const image = await fetch(new Request(new URL(`/api/tower/findings/${id}/evidence/image`, testRuntimeConfig.public.appOrigin)), { auth: authFor(USERS.viewer) })
    expect(image.status).toBe(200)
    expect(image.headers.get('content-type')).toBe('image/jpeg')
    expect(image.headers.get('cache-control')).toBe('private, no-store')
    expect(Buffer.from(await image.arrayBuffer()).equals(JPEG)).toBe(true)
    const clip = await request(fetch, { as: USERS.scopedAnalyst, path: `/api/tower/findings/${id}/evidence/clip` })
    expect(clip.status).toBe(200)
    expect(clip.headers.get('content-type')).toBe('video/mp4')
    expect(towerState().audit.filter(e => e.target?.id === id).map(e => e.action)).toEqual(expect.arrayContaining(['evidence_view_image', 'evidence_view_clip']))
    // No command was needed: the files came with the finding.
    expect(broker.published.filter(m => m.topic.includes('evidence.fetch'))).toEqual([])

    // A user without P-01 in scope gets 404, like for an unknown finding.
    expect((await request(fetch, { as: P03_ONLY, path: `/api/tower/findings/${id}/evidence/image` })).status).toBe(404)
    expect((await request(fetch, { as: P03_ONLY, path: `/api/tower/findings/${id}/evidence/clip` })).status).toBe(404)
    expect((await request(fetch, { path: `/api/tower/findings/${id}/evidence/clip` })).status).toBe(401)
  })

  it('accepts a manifest that arrives before its finding', async () => {
    const data = findingData({ thumbnail: { sha256: sha(JPEG), bytes: JPEG.byteLength } })
    const now = iso(Date.now())
    const manifest = { findingId: data.findingId, pointId: 'P-01', cameraId: data.cameraId, files: [{ kind: 'thumbnail', sha256: sha(JPEG), bytes: JPEG.byteLength, capturedAt: now, capturedUntil: now }] }
    await deliver(ingestion, broker, 'evidence', edgeEvent('evidence', manifest))
    await deliver(ingestion, broker, 'finding', edgeEvent('finding', data))
    expect((await upload({ findingId: data.findingId })).status).toBe(201)
  })

  it('does not accept a thumbnail larger than the contract limit from a manifest', async () => {
    const id = await liveFinding([])
    const now = iso(Date.now())
    const manifest = { findingId: id, pointId: 'P-01', cameraId: 'P-01-PTZ-1', files: [{ kind: 'thumbnail', sha256: 'b'.repeat(64), bytes: 2_000_000, capturedAt: now, capturedUntil: now }] }
    await deliver(ingestion, broker, 'evidence', edgeEvent('evidence', manifest))
    expect((await upload({ findingId: id, sha256: 'b'.repeat(64), contentLength: '2000000' })).status).toBe(404)
  })
})

describe('quota and cleanup of the evidence folder', () => {
  it('answers 507 with a security log line when the upload passes the quota, and reads no byte', async () => {
    const id = await liveFinding([{ kind: 'thumbnail', bytes: JPEG }, { kind: 'clip', bytes: MP4 }])
    testRuntimeConfig.tower.edge.evidenceQuotaBytes = JPEG.byteLength
    // The thumbnail fits exactly. Then the clip does not fit.
    expect((await upload({ findingId: id })).status).toBe(201)
    expect(evidenceUsage()).toEqual({ stored: JPEG.byteLength, reserved: 0, fetched: 0, fetchedFiles: 0 })
    const log = vi.mocked(console.info)
    log.mockClear()
    expect((await upload({ findingId: id, kind: 'clip', body: MP4, contentType: 'video/mp4' })).status).toBe(507)
    expect(log.mock.calls.map(c => String(c[0])).some(l => l.includes('"type":"security"') && l.includes('edge_storage_quota_exceeded'))).toBe(true)
    expect(evidenceUsage()).toEqual({ stored: JPEG.byteLength, reserved: 0, fetched: 0, fetchedFiles: 0 })
    expect(await readdir(evidenceDir)).toEqual([`${id}.thumbnail.jpg`])
    // With room, the same upload passes.
    testRuntimeConfig.tower.edge.evidenceQuotaBytes = JPEG.byteLength + MP4.byteLength
    expect((await upload({ findingId: id, kind: 'clip', body: MP4, contentType: 'video/mp4' })).status).toBe(201)
    expect(evidenceUsage().stored).toBe(JPEG.byteLength + MP4.byteLength)
  })

  it('reserves the bytes of an upload in progress and frees them on failure; a replaced file counts once', async () => {
    const expected = { sha256: sha(JPEG), bytes: JPEG.byteLength }
    const quotaBytes = JPEG.byteLength * 2
    await storeVerified((async function* () { yield JPEG })(), { dir: evidenceDir, name: 'P-01-PAN-1.jpg', expected, quotaBytes })
    // Same name again (a new snapshot of the camera): replaced, still counted once.
    await storeVerified((async function* () { yield JPEG })(), { dir: evidenceDir, name: 'P-01-PAN-1.jpg', expected, quotaBytes })
    expect(evidenceUsage().stored).toBe(JPEG.byteLength)
    await expect(storeVerified((async function* () { yield JPEG.subarray(1) })(), { dir: evidenceDir, name: 'P-01-PTZ-1.jpg', expected, quotaBytes }))
      .rejects.toEqual(new UploadError('size_mismatch'))
    expect(evidenceUsage()).toEqual({ stored: JPEG.byteLength, reserved: 0, fetched: 0, fetchedFiles: 0 })
    await storeVerified((async function* () { yield JPEG })(), { dir: evidenceDir, name: 'P-01-PTZ-1.jpg', expected, quotaBytes })
    await expect(storeVerified((async function* () { yield JPEG })(), { dir: evidenceDir, name: 'P-01-PTZ-2.jpg', expected, quotaBytes }))
      .rejects.toEqual(new UploadError('quota_exceeded'))
  })

  it('counts two concurrent uploads of the same snapshot name once', async () => {
    const expected = { sha256: sha(JPEG), bytes: JPEG.byteLength }
    const one = () => storeVerified((async function* () { yield JPEG })(), { dir: evidenceDir, name: 'P-01-PAN-1.jpg', expected, quotaBytes: 10 * JPEG.byteLength })
    await Promise.all([one(), one(), one()])
    expect(evidenceUsage()).toEqual({ stored: JPEG.byteLength, reserved: 0, fetched: 0, fetchedFiles: 0 })
  })

  it('keeps the files of evidence.fetch inside their own budget: the least recently used one leaves, live evidence never', async () => {
    const expected = { sha256: sha(JPEG), bytes: JPEG.byteLength }
    const body = () => (async function* () { yield JPEG })()
    const evicted: string[] = []
    onFetchedEvidenceEvicted((findingId, kind) => evicted.push(`${findingId}:${kind}`))
    const [a, b, c, d] = Array.from({ length: 4 }, () => crypto.randomUUID())
    const opts = { dir: evidenceDir, kind: 'thumbnail' as const, expected, quotaBytes: JPEG.byteLength * 3, fetchedBudgetBytes: JPEG.byteLength * 2 }
    // A live file and two fetched files fill the quota (3 files); the fetched budget is 2 files.
    const live = await storeEvidence(body(), { ...opts, findingId: a! })
    const fileB = await storeEvidence(body(), { ...opts, findingId: b!, fetched: true })
    await storeEvidence(body(), { ...opts, findingId: c!, fetched: true })
    expect(evidenceUsage()).toMatchObject({ stored: JPEG.byteLength * 3, fetched: JPEG.byteLength * 2, fetchedFiles: 2 })
    // A view of b makes c the least recently used fetched file: a new fetched file d takes the place of c.
    touchEvidenceFile(fileB)
    await storeEvidence(body(), { ...opts, findingId: d!, fetched: true })
    expect(evicted).toEqual([`${c}:thumbnail`])
    expect((await readdir(evidenceDir)).sort()).toEqual([`${a}.thumbnail.jpg`, `${b}.thumbnail.jpg`, `${d}.thumbnail.jpg`].sort())
    // A new live file over the quota takes the place of a fetched file (they are rendered again on demand).
    await storeEvidence(body(), { ...opts, findingId: c! })
    expect(evicted).toEqual([`${c}:thumbnail`, `${b}:thumbnail`])
    expect(await readdir(evidenceDir)).toContain(live.split('/').at(-1))
    // Only live files left: nothing can leave, the next upload answers quota_exceeded.
    await storeEvidence(body(), { ...opts, findingId: b! })
    await expect(storeEvidence(body(), { ...opts, findingId: crypto.randomUUID() })).rejects.toEqual(new UploadError('quota_exceeded'))
    expect(evidenceUsage()).toMatchObject({ stored: JPEG.byteLength * 3, fetched: 0, fetchedFiles: 0, reserved: 0 })
  })

  it('stores a fetched upload through the endpoint in the fetched budget, and forgets an evicted file in the store', async () => {
    const f = ds.findings.find(x => x.pointId === 'P-01' && x.source === 'seed')!
    ds.evidenceOf(f.id).expected.thumbnail = { sha256: sha(JPEG), bytes: JPEG.byteLength, source: 'fetch' }
    expect((await upload({ findingId: f.id })).status).toBe(201)
    expect(evidenceUsage()).toMatchObject({ fetched: JPEG.byteLength, fetchedFiles: 1 })
    expect(ds.evidence.get(f.id)?.stored.thumbnail).toBeDefined()
    // Another fetched file with a budget of one file: the first one leaves, and the store forgets it.
    testRuntimeConfig.tower.edge.evidenceFetchedBytes = JPEG.byteLength
    const g = ds.findings.find(x => x.pointId === 'P-01' && x.source === 'seed' && x.id !== f.id)!
    ds.evidenceOf(g.id).expected.thumbnail = { sha256: sha(JPEG), bytes: JPEG.byteLength, source: 'fetch' }
    expect((await upload({ findingId: g.id })).status).toBe(201)
    expect(ds.evidence.get(f.id)?.stored.thumbnail).toBeUndefined()
    expect(ds.evidence.get(g.id)?.stored.thumbnail).toBeDefined()
  })

  it('counts a fetched file once when the same name is stored again (a reload forgot it), and keeps the fetched budget under concurrent uploads', async () => {
    const expected = { sha256: sha(JPEG), bytes: JPEG.byteLength }
    const body = () => (async function* () { yield JPEG })()
    const opts = { dir: evidenceDir, kind: 'thumbnail' as const, expected, fetched: true, quotaBytes: JPEG.byteLength * 10, fetchedBudgetBytes: JPEG.byteLength }
    const id = crypto.randomUUID()
    await storeEvidence(body(), { ...opts, findingId: id })
    await storeEvidence(body(), { ...opts, findingId: id })
    expect(evidenceUsage()).toMatchObject({ stored: JPEG.byteLength, fetched: JPEG.byteLength, fetchedFiles: 1 })
    // Two concurrent fetched uploads with room for one file in the budget: the old file leaves once, one new file stays.
    const results = await Promise.allSettled([storeEvidence(body(), { ...opts, findingId: crypto.randomUUID() }), storeEvidence(body(), { ...opts, findingId: crypto.randomUUID() })])
    expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1)
    expect(results.filter(r => r.status === 'rejected').map(r => (r as PromiseRejectedResult).reason)).toEqual([new UploadError('quota_exceeded')])
    expect(evidenceUsage()).toMatchObject({ stored: JPEG.byteLength, fetched: JPEG.byteLength, fetchedFiles: 1, reserved: 0 })
    expect((await readdir(evidenceDir)).filter(n => n.endsWith('.jpg'))).toHaveLength(1)
  })

  it('removes the evidence files of the old store from the folder and the quota after a seed reload', async () => {
    const id = await liveFinding([{ kind: 'thumbnail', bytes: JPEG }])
    expect((await upload({ findingId: id })).status).toBe(201)
    expect(evidenceUsage().stored).toBe(JPEG.byteLength)
    const next = new TowerStore()
    await applySeedBundle(next, await frozenBundle())
    swapTowerStore(next)
    await vi.waitFor(() => expect(evidenceUsage().stored).toBe(0))
    expect((await readdir(evidenceDir)).filter(n => n.startsWith(id))).toEqual([])
  })

  it('deletes orphan temp files and the files of findings that are not in memory at startup, and keeps the rest', async () => {
    const kept = await liveFinding([{ kind: 'thumbnail', bytes: JPEG }])
    expect((await upload({ findingId: kept })).status).toBe(201)
    const lost = crypto.randomUUID()
    await writeFile(`${evidenceDir}/${lost}.clip.mp4`, MP4)
    await writeFile(`${evidenceDir}/.${crypto.randomUUID()}.part`, MP4)
    await writeFile(`${evidenceDir}/notes.txt`, 'operator file')
    await mkdir(`${evidenceDir}/snapshots`, { recursive: true })
    await writeFile(`${evidenceDir}/snapshots/P-01-PAN-1.jpg`, JPEG)
    await writeFile(`${evidenceDir}/snapshots/.${crypto.randomUUID()}.part`, JPEG)
    const inUse = new Set([`${await (await import('node:fs/promises')).realpath(evidenceDir)}/${kept}.thumbnail.jpg`])
    const result = await reconcileEvidenceDir(evidenceDir, inUse)
    expect(result).toEqual({ removedParts: 2, removedOrphans: 2, storedBytes: JPEG.byteLength + 'operator file'.length })
    expect((await readdir(evidenceDir)).sort()).toEqual([`${kept}.thumbnail.jpg`, 'notes.txt', 'snapshots'].sort())
    expect(await readdir(`${evidenceDir}/snapshots`)).toEqual([])
    expect(evidenceUsage().stored).toBe(result.storedBytes)
    await rm(`${evidenceDir}/snapshots`, { recursive: true })
  })

  it('decides per file: a temp file goes, a file of this module goes only when nothing references it, unknown references keep it', () => {
    const id = crypto.randomUUID()
    const file = `/evidence/${id}.thumbnail.jpg`
    expect(reconcileDecision(`.${crypto.randomUUID()}.part`, `/evidence/x.part`, EVIDENCE_FILE, new Set())).toBe('part')
    expect(reconcileDecision(`.${crypto.randomUUID()}.part`, `/evidence/x.part`, EVIDENCE_FILE, null)).toBe('part')
    expect(reconcileDecision(`${id}.thumbnail.jpg`, file, EVIDENCE_FILE, new Set())).toBe('orphan')
    // Referenced by a row of the database (a preserved finding older than the load window): kept.
    expect(reconcileDecision(`${id}.thumbnail.jpg`, file, EVIDENCE_FILE, new Set([file]))).toBe('keep')
    // The database could not say which files it references: no file of this module goes.
    expect(reconcileDecision(`${id}.thumbnail.jpg`, file, EVIDENCE_FILE, null)).toBe('keep')
    expect(reconcileDecision('notes.txt', '/evidence/notes.txt', EVIDENCE_FILE, new Set())).toBe('keep')
    expect(reconcileDecision('P-01-TOP.jpg', '/evidence/snapshots/P-01-TOP.jpg', SNAPSHOT_FILE, new Set())).toBe('orphan')
  })

  it('keeps every file that a durable row references, and deletes only the temp files when the references are unknown', async () => {
    const real = await realpath(evidenceDir)
    const referenced = crypto.randomUUID()
    const lost = crypto.randomUUID()
    await writeFile(`${evidenceDir}/${referenced}.clip.mp4`, MP4)
    await writeFile(`${evidenceDir}/${lost}.clip.mp4`, MP4)
    await writeFile(`${evidenceDir}/.${crypto.randomUUID()}.part`, MP4)
    // The persistence references a file that no finding in memory uses (outside the load window).
    setTowerPersistence({ commit: async () => undefined, referencedFiles: async () => new Set([`${real}/${referenced}.clip.mp4`]) })
    const inUse = await evidenceFilesInUse(ds)
    expect(inUse?.has(`${real}/${referenced}.clip.mp4`)).toBe(true)
    expect(await reconcileEvidenceDir(evidenceDir, inUse)).toMatchObject({ removedParts: 1, removedOrphans: 1 })
    expect((await readdir(evidenceDir)).sort()).toEqual([`${referenced}.clip.mp4`])
    // The prune after a store swap keeps it too.
    expect(await pruneEvidenceFiles(evidenceDir, inUse, Date.now() + 60_000)).toEqual({ removed: 0, bytes: 0 })

    // The persistence fails: the references are unknown, only temp files go, the prune deletes nothing.
    setTowerPersistence({ commit: async () => undefined, referencedFiles: async () => Promise.reject(new Error('down')) })
    expect(await evidenceFilesInUse(ds)).toBeNull()
    await writeFile(`${evidenceDir}/${lost}.clip.mp4`, MP4)
    await writeFile(`${evidenceDir}/.${crypto.randomUUID()}.part`, MP4)
    expect(await reconcileEvidenceDir(evidenceDir, null)).toMatchObject({ removedParts: 1, removedOrphans: 0 })
    expect(await pruneEvidenceFiles(evidenceDir, null, Date.now() + 60_000)).toEqual({ removed: 0, bytes: 0 })
    expect((await readdir(evidenceDir)).sort()).toEqual([`${lost}.clip.mp4`, `${referenced}.clip.mp4`].sort())
  })
})

describe('storeEvidence', () => {
  async function* chunks(...parts: Uint8Array[]) {
    for (const part of parts) yield part
  }

  it('stops while streaming when the body passes the expected size, and leaves no file', async () => {
    const expected = { sha256: sha(JPEG), bytes: JPEG.byteLength }
    await expect(storeEvidence(chunks(JPEG, Buffer.from([1])), { dir: evidenceDir, findingId: crypto.randomUUID(), kind: 'thumbnail', expected }))
      .rejects.toEqual(new UploadError('too_large'))
    await expect(storeEvidence(chunks(JPEG.subarray(0, 10)), { dir: evidenceDir, findingId: crypto.randomUUID(), kind: 'thumbnail', expected }))
      .rejects.toEqual(new UploadError('size_mismatch'))
    expect(await readdir(evidenceDir)).toEqual([])
  })

  it('refuses a finding id that is not a UUID (no path from the request)', async () => {
    await expect(storeEvidence(chunks(JPEG), { dir: evidenceDir, findingId: '../../x', kind: 'thumbnail', expected: { sha256: sha(JPEG), bytes: JPEG.byteLength } }))
      .rejects.toThrow(RangeError)
  })

  it('writes the file with owner-only permissions', async () => {
    const id = crypto.randomUUID()
    const file = await storeEvidence(chunks(JPEG), { dir: evidenceDir, findingId: id, kind: 'thumbnail', expected: { sha256: sha(JPEG), bytes: JPEG.byteLength } })
    expect((await readFile(file)).equals(JPEG)).toBe(true)
    expect((await stat(file)).mode & 0o077).toBe(0)
    await rm(file)
  })
})

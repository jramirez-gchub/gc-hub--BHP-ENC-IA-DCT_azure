// Sim mode, edge update (ADR 0028): publishing a release, its signed and retained `cfg/release`, the progress of the
// edge on `evt/update`, and the machine endpoint that serves the release artifacts to the edge.
// A fake broker records what the app publishes; the tests play the edge (they verify the signature with the public key).
import { mkdtemp, readFile, rm, symlink, unlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { CloudEvent, ReleaseConfig } from '@gchub/edge-contract'
import { buildTopic, edgeSource, generateSigningKeyPair, JWS_USER_PROPERTY, makeEvent, MESSAGE_TYPES, verifyRelease } from '@gchub/edge-contract'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createHandlerApp, request } from '~~/server/tests/harness'
import type { TestFetch, TestUser } from '~~/server/tests/harness'
import { testRuntimeConfig } from '~~/server/tests/runtime-config'
import type { EdgeRelease, ReleasesResponse } from '../../shared/tower-releases'
import { MAX_CATALOG_BYTES, readReleaseCatalog, resetReleaseCatalogCache } from '../edge/release-catalog'
import type { EdgeIngestion } from '../edge/runtime'
import { applyUpdateEvent, releaseEvent } from '../edge/releases'
import type { TowerStore } from '../store/store'
import { towerState } from '../utils/tower-data'
import type { FakeBroker } from './edge-helpers'
import { deliver, edgeEvent, enableSimMode, fakeBroker, startTestIngestion, stateData, TEST_UPLOAD_TOKEN } from './edge-helpers'
import { SCOPED_POINTS, USERS } from './handlers.cases'
import { clearTestReleaseCatalog, MODEL, MODEL_BYTES, MODEL_FILE, releaseBody, sha256, SOFTWARE, SOFTWARE_BYTES, SOFTWARE_FILE, useTestReleaseCatalog } from './release-helpers'
import { resetTowerState, resetTowerStore, writableTowerState } from './state'

const API_DIR = fileURLToPath(new URL('../api', import.meta.url))
const keys = generateSigningKeyPair()
const RELEASE_TOPIC = buildTopic('P-01', 'cfg_release')

let fetch: TestFetch
let ds: TowerStore
let broker: FakeBroker
let ingestion: EdgeIngestion
let evidenceDir: string
let releaseDir: string
let updateSeq = 5000

beforeAll(async () => {
  vi.spyOn(console, 'info').mockImplementation(() => undefined)
  evidenceDir = await enableSimMode()
  fetch = (await createHandlerApp(API_DIR)).fetch
  ds = await resetTowerStore(null)
  broker = fakeBroker()
  ingestion = await startTestIngestion(broker, { releaseKeyPem: keys.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString() })
})

afterAll(async () => {
  await ingestion.stop()
  clearTestReleaseCatalog()
  await rm(evidenceDir, { recursive: true, force: true })
  await rm(releaseDir, { recursive: true, force: true })
})

beforeEach(async () => {
  resetTowerState()
  ds = await resetTowerStore(null)
  writableTowerState().scopes.set(USERS.scopedAdmin.sub, [...SCOPED_POINTS])
  broker.published.length = 0
  broker.online = true
  testRuntimeConfig.tower.edge.enabled = true
  releaseDir = useTestReleaseCatalog()
  // P-01 reports from the edge.
  await deliver(ingestion, broker, 'state', edgeEvent('state', stateData()))
})

const publish = (pointIds: string[], extra: Record<string, unknown> = {}, as: TestUser = USERS.admin) =>
  request(fetch, { as, method: 'POST', path: '/api/tower/releases/publish', body: releaseBody(pointIds, extra) })
const view = async (as: TestUser = USERS.admin) => (await request(fetch, { as, path: '/api/tower/releases' })).json as ReleasesResponse
const latestOf = async (pointId: string) => (await view()).items.find(p => p.pointId === pointId)?.latest ?? null
const releaseMessages = () => broker.published.filter(m => m.topic === RELEASE_TOPIC)

/** The edge reports the progress of a release on `evt/update`. */
async function update(release: Pick<EdgeRelease, 'releaseId' | 'sequence'>, phase: string, init: { progressPct?: number | null, errorCode?: string | null, pointId?: string } = {}) {
  const pointId = init.pointId ?? 'P-01'
  const event = makeEvent({
    type: MESSAGE_TYPES.update,
    source: edgeSource(pointId),
    seq: ++updateSeq,
    data: { releaseId: release.releaseId, sequence: release.sequence, phase, progressPct: init.progressPct ?? null, errorCode: init.errorCode ?? null, softwareVersion: 'sim-edge/0.1.0', modelVersion: 'epp-v1.3', at: new Date().toISOString() },
  })
  await deliver(ingestion, broker, 'update', event, pointId)
}

describe('publishing a release', () => {
  it('stores a pending release with the next sequence, writes its audit entry and sends a retained, signed cfg/release', async () => {
    const res = await publish(['P-01'])
    expect(res.status).toBe(200)
    const latest = (res.json as ReleasesResponse).items.find(p => p.pointId === 'P-01')!.latest!
    expect(latest).toMatchObject({ pointId: 'P-01', sequence: 1, softwareVersion: SOFTWARE, modelVersion: MODEL, status: 'pending_delivery', phase: null, minBatteryPct: 40 })
    expect(latest.artifacts.software).toEqual({ name: SOFTWARE_FILE, sha256: sha256(SOFTWARE_BYTES), bytes: SOFTWARE_BYTES.byteLength })
    const entry = towerState().audit.find(e => e.action === 'release_publish')
    expect(entry).toMatchObject({ target: { kind: 'edge_release', id: 'P-01:r1' }, reason: 'Versión de prueba del borde.', user: { sub: USERS.admin.sub } })

    const [message] = releaseMessages()
    expect(message!.options).toMatchObject({ qos: 1, retain: true })
    const event = JSON.parse(message!.payload) as CloudEvent<ReleaseConfig>
    expect(event.type).toBe(MESSAGE_TYPES.cfgRelease)
    expect(event.data).toMatchObject({ releaseId: latest.releaseId, pointId: 'P-01', sequence: 1, software: { version: SOFTWARE }, model: { version: MODEL }, conditions: { minBatteryPct: 40, notBefore: null } })
    const jws = message!.options.userProperties?.[JWS_USER_PROPERTY] ?? ''
    expect(verifyRelease(event, jws, keys.publicKey)).toEqual({ ok: true })
    // Another key, or a changed event, does not verify.
    expect(verifyRelease(event, jws, generateSigningKeyPair().publicKey)).toEqual({ ok: false, reason: 'bad_signature' })
    expect(verifyRelease({ ...event, data: { ...event.data, sequence: 2 } }, jws, keys.publicKey)).toEqual({ ok: false, reason: 'bad_signature' })

    const second = await publish(['P-01'])
    expect((second.json as ReleasesResponse).items.find(p => p.pointId === 'P-01')!.latest).toMatchObject({ sequence: 2 })
    expect((second.json as ReleasesResponse).items.find(p => p.pointId === 'P-01')!.history.map(r => r.sequence)).toEqual([1])
  })

  it('publishes one release per point, each with its own sequence and audit entry', async () => {
    expect((await publish(['P-01', 'P-02'])).status).toBe(200)
    expect((await latestOf('P-01'))?.sequence).toBe(1)
    expect((await latestOf('P-02'))?.sequence).toBe(1)
    expect(towerState().audit.filter(e => e.action === 'release_publish').map(e => e.target?.id).sort()).toEqual(['P-01:r1', 'P-02:r1'])
    // P-02 has no live edge: the retained message waits in the broker until the edge connects.
    expect(broker.published.filter(m => m.topic === buildTopic('P-02', 'cfg_release'))).toHaveLength(1)
  })

  it('refuses a version that the catalog does not have (400), and answers 503 without a catalog', async () => {
    expect((await publish(['P-01'], { softwareVersion: 'sim-edge/9.9.9' })).status).toBe(400)
    expect((await publish(['P-01'], { modelVersion: 'epp-v9' })).status).toBe(400)
    clearTestReleaseCatalog()
    expect((await publish(['P-01'])).status).toBe(503)
    expect((await view()).catalog).toBeNull()
    expect(towerState().releases.size).toBe(0)
    expect(releaseMessages()).toHaveLength(0)
  })

  it('refuses the whole request when one point is outside the scope (404), before any write', async () => {
    expect((await publish(['P-01', 'P-03'], {}, USERS.scopedAdmin)).status).toBe(404)
    expect(towerState().releases.size).toBe(0)
    expect(towerState().audit.filter(e => e.action === 'release_publish')).toEqual([])
  })

  it('refuses a duplicate point, more than 10 points, a battery out of range and a short reason (400)', async () => {
    expect((await publish(['P-01', 'P-01'])).status).toBe(400)
    expect((await publish(Array.from({ length: 11 }, (_, i) => `P-${String(i + 1).padStart(2, '0')}`))).status).toBe(400)
    expect((await publish(['P-01'], { minBatteryPct: 101 })).status).toBe(400)
    expect((await publish(['P-01'], { minBatteryPct: 40.5 })).status).toBe(400)
    expect((await publish(['P-01'], { reason: 'no' })).status).toBe(400)
    expect((await publish(['P-01'], { extra: true })).status).toBe(400)
  })

  it('shows only the points of the scope, with the versions that run now', async () => {
    await publish(['P-01'])
    const scoped = await view(USERS.scopedAdmin)
    expect(scoped.items.map(p => p.pointId).sort()).toEqual(['P-01', 'P-02'])
    expect(scoped.items.find(p => p.pointId === 'P-01')).toMatchObject({ softwareVersion: stateData().softwareVersion, modelVersion: stateData().modelVersion, online: true })
    expect(scoped.catalog?.software.map(v => v.version)).toEqual(['sim-edge/0.1.0', SOFTWARE])
  })

  it('keeps the release pending without a broker link, and sends it after the next connect', async () => {
    broker.online = false
    expect((await publish(['P-01'])).status).toBe(200)
    expect(releaseMessages()).toHaveLength(0)
    broker.online = true
    broker.handlers().onStatus('connected')
    await vi.waitFor(() => expect(releaseMessages()).toHaveLength(1))
  })
})

describe('progress of a release (evt/update)', () => {
  it('moves a release to in progress, then applied; a late update after the end is ignored', async () => {
    await publish(['P-01'])
    const release = (await latestOf('P-01'))!
    await update(release, 'received')
    expect(await latestOf('P-01')).toMatchObject({ status: 'in_progress', phase: 'received' })
    await update(release, 'downloading', { progressPct: 42.5 })
    expect(await latestOf('P-01')).toMatchObject({ status: 'in_progress', phase: 'downloading', progressPct: 42.5 })
    await update(release, 'applied', { progressPct: 100 })
    expect(await latestOf('P-01')).toMatchObject({ status: 'applied', phase: 'applied', errorCode: null })
    await update(release, 'downloading', { progressPct: 10 })
    expect(await latestOf('P-01')).toMatchObject({ status: 'applied', phase: 'applied' })
    // An applied release is not sent again after a connect.
    broker.published.length = 0
    broker.handlers().onStatus('connected')
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(releaseMessages()).toHaveLength(0)
  })

  it('records a rollback with its error code', async () => {
    await publish(['P-01'])
    const release = (await latestOf('P-01'))!
    await update(release, 'health_check')
    await update(release, 'rolled_back', { errorCode: 'health_check_failed' })
    expect(await latestOf('P-01')).toMatchObject({ status: 'rolled_back', phase: 'rolled_back', errorCode: 'health_check_failed' })
  })

  it('ignores an unknown release, a release of another point and a wrong sequence', async () => {
    await publish(['P-01', 'P-02'])
    const p01 = (await latestOf('P-01'))!
    const p02 = (await latestOf('P-02'))!
    expect(applyUpdateEvent(ds, 'P-01', { releaseId: crypto.randomUUID(), sequence: 1, phase: 'received', progressPct: null, errorCode: null, softwareVersion: 'a', modelVersion: 'b', at: new Date().toISOString() })).toBe('unknown_release')
    expect(applyUpdateEvent(ds, 'P-01', { releaseId: p02.releaseId, sequence: 1, phase: 'received', progressPct: null, errorCode: null, softwareVersion: 'a', modelVersion: 'b', at: new Date().toISOString() })).toBe('unknown_release')
    await update({ releaseId: p01.releaseId, sequence: 7 }, 'received')
    expect(await latestOf('P-01')).toMatchObject({ status: 'pending_delivery', phase: null })
    expect(await latestOf('P-02')).toMatchObject({ status: 'pending_delivery', phase: null })
  })

  it('refuses an invalid update: an error code without an error phase', async () => {
    await publish(['P-01'])
    const release = (await latestOf('P-01'))!
    await update(release, 'downloading', { errorCode: 'internal' })
    expect(await latestOf('P-01')).toMatchObject({ status: 'pending_delivery' })
  })

  it('builds no event that fails the contract (same artifact name twice)', () => {
    const release = { releaseId: crypto.randomUUID(), pointId: 'P-01', sequence: 1, softwareVersion: 'a', modelVersion: 'b', artifacts: { software: { name: 'x.tar', sha256: 'a'.repeat(64), bytes: 1 }, model: { name: 'x.tar', sha256: 'a'.repeat(64), bytes: 1 } }, minBatteryPct: 40, publishedAt: new Date().toISOString(), by: { sub: 'u', name: 'U', initials: 'U' }, reason: 'Motivo', status: 'pending_delivery', phase: null, progressPct: null, errorCode: null, updatedAt: new Date().toISOString() } satisfies EdgeRelease
    expect(releaseEvent(release, () => 'jws')).toBeNull()
  })
})

describe('download of a release artifact (machine endpoint)', () => {
  async function download(releaseId: string, name: string, init: { token?: string | null, pointId?: string | null, range?: string } = {}) {
    const headers = new Headers()
    if (init.token !== null) headers.set('authorization', `Bearer ${init.token ?? TEST_UPLOAD_TOKEN}`)
    if (init.pointId !== null) headers.set('x-point-id', init.pointId ?? 'P-01')
    if (init.range) headers.set('range', init.range)
    const res = await fetch(new Request(new URL(`/api/edge/v1/releases/${releaseId}/artifacts/${name}`, testRuntimeConfig.public.appOrigin), { headers }))
    return { status: res.status, headers: res.headers, bytes: Buffer.from(await res.arrayBuffer()) }
  }
  const published = async () => {
    await publish(['P-01', 'P-02'])
    return (await latestOf('P-01'))!
  }

  it('sends the whole artifact with its hash, and the rest of it from byte N', async () => {
    const release = await published()
    const whole = await download(release.releaseId, SOFTWARE_FILE)
    expect(whole.status).toBe(200)
    expect(whole.bytes.equals(SOFTWARE_BYTES)).toBe(true)
    expect(Object.fromEntries(['content-type', 'content-length', 'accept-ranges', 'cache-control', 'x-content-sha256'].map(h => [h, whole.headers.get(h)]))).toEqual({
      'content-type': 'application/octet-stream',
      'content-length': String(SOFTWARE_BYTES.byteLength),
      'accept-ranges': 'bytes',
      'cache-control': 'no-store',
      'x-content-sha256': sha256(SOFTWARE_BYTES),
    })
    const model = await download(release.releaseId, MODEL_FILE)
    expect(model.status).toBe(200)
    expect(model.bytes.equals(MODEL_BYTES)).toBe(true)
    const rest = await download(release.releaseId, SOFTWARE_FILE, { range: 'bytes=1000-' })
    expect(rest.status).toBe(206)
    expect(rest.headers.get('content-range')).toBe(`bytes 1000-${SOFTWARE_BYTES.byteLength - 1}/${SOFTWARE_BYTES.byteLength}`)
    expect(rest.headers.get('content-length')).toBe(String(SOFTWARE_BYTES.byteLength - 1000))
    expect(rest.bytes.equals(SOFTWARE_BYTES.subarray(1000))).toBe(true)
  })

  it('answers 416 to a range at or past the end, and to any other range form', async () => {
    const release = await published()
    for (const range of [`bytes=${SOFTWARE_BYTES.byteLength}-`, 'bytes=0-10', 'bytes=-10', 'bytes=1-2,4-5', 'items=0-', 'bytes=abc-']) {
      const res = await download(release.releaseId, SOFTWARE_FILE, { range })
      expect(res.status, range).toBe(416)
      expect(res.headers.get('content-range')).toBe(`bytes */${SOFTWARE_BYTES.byteLength}`)
    }
  })

  it('answers 404 for an unknown release, a release of another point and a name that is not one of its artifacts', async () => {
    const release = await published()
    expect((await download(crypto.randomUUID(), SOFTWARE_FILE)).status).toBe(404)
    expect((await download(release.releaseId, SOFTWARE_FILE, { pointId: 'P-02' })).status).toBe(404)
    expect((await download(release.releaseId, 'catalog.json')).status).toBe(404)
    expect((await download(release.releaseId, 'sim-edge-0.1.0.tar')).status).toBe(404)
  })

  it('answers 401 without the token, 400 without X-Point-Id or with invalid params, and 404 with the sim mode off', async () => {
    const release = await published()
    expect((await download(release.releaseId, SOFTWARE_FILE, { token: null })).status).toBe(401)
    expect((await download(release.releaseId, SOFTWARE_FILE, { token: 'wrong-token-0123456789abcdef-0123456789' })).status).toBe(401)
    expect((await download(release.releaseId, SOFTWARE_FILE, { pointId: null })).status).toBe(400)
    expect((await download(release.releaseId, SOFTWARE_FILE, { pointId: 'p-01' })).status).toBe(400)
    expect((await download(release.releaseId.toUpperCase(), SOFTWARE_FILE)).status).toBe(400)
    expect((await download(release.releaseId, 'Sim.tar')).status).toBe(400)
    testRuntimeConfig.tower.edge.enabled = false
    expect((await download(release.releaseId, SOFTWARE_FILE)).status).toBe(404)
  })

  it('never sends a file whose size differs from the release, nor a symbolic link', async () => {
    const release = await published()
    await writeFile(join(releaseDir, SOFTWARE_FILE), Buffer.concat([SOFTWARE_BYTES, Buffer.from([1])]))
    expect((await download(release.releaseId, SOFTWARE_FILE)).status).toBe(404)
    await unlink(join(releaseDir, SOFTWARE_FILE))
    expect((await download(release.releaseId, SOFTWARE_FILE)).status).toBe(404)
    await writeFile(join(releaseDir, 'other.bin'), SOFTWARE_BYTES)
    await symlink(join(releaseDir, 'other.bin'), join(releaseDir, SOFTWARE_FILE))
    expect((await download(release.releaseId, SOFTWARE_FILE)).status).toBe(404)
  })
})

describe('without the release signing key', () => {
  it('answers 503 in sim mode and stores nothing', async () => {
    await ingestion.stop()
    ingestion = await startTestIngestion(broker)
    try {
      expect((await publish(['P-01'])).status).toBe(503)
      expect(towerState().releases.size).toBe(0)
    }
    finally {
      await ingestion.stop()
      ingestion = await startTestIngestion(broker, { releaseKeyPem: keys.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString() })
    }
  })
})

describe('release catalog', () => {
  async function catalogWith(text: string): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), 'tower-catalog-'))
    await writeFile(join(dir, 'catalog.json'), text)
    resetReleaseCatalogCache()
    return dir
  }
  const valid = async () => JSON.parse(await readFile(join(releaseDir, 'catalog.json'), 'utf8')) as { software: { version: string, artifact: { name: string } }[], models: unknown[] }

  it('reads a valid catalog, and reads it again only when the file changes', async () => {
    const catalog = await readReleaseCatalog(releaseDir)
    expect(catalog?.software.map(e => e.version)).toEqual(['sim-edge/0.1.0', SOFTWARE])
    const changed = await valid()
    changed.software.pop()
    await writeFile(join(releaseDir, 'catalog.json'), JSON.stringify(changed))
    await utimes(join(releaseDir, 'catalog.json'), new Date(), new Date(Date.now() + 5000))
    expect((await readReleaseCatalog(releaseDir))?.software.map(e => e.version)).toEqual(['sim-edge/0.1.0'])
  })

  it('refuses invalid JSON, an unknown field, a path as a name, a duplicate version or name, and a file that is too large', async () => {
    const base = await valid()
    const cases = [
      '{',
      JSON.stringify({ ...base, extra: 1 }),
      JSON.stringify({ ...base, software: [{ ...base.software[1], artifact: { ...base.software[1]!.artifact, name: '../etc/passwd' } }] }),
      JSON.stringify({ ...base, software: [base.software[1], base.software[1]] }),
      JSON.stringify({ ...base, models: [{ version: 'x', artifact: base.software[1]!.artifact }] }),
      JSON.stringify({ ...base, pad: 'x'.repeat(MAX_CATALOG_BYTES) }),
    ]
    for (const text of cases) {
      const dir = await catalogWith(text)
      expect(await readReleaseCatalog(dir), text.slice(0, 60)).toBeNull()
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('refuses a catalog that is a symbolic link, and an empty setting', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'tower-catalog-'))
    await symlink(join(releaseDir, 'catalog.json'), join(dir, 'catalog.json'))
    resetReleaseCatalogCache()
    expect(await readReleaseCatalog(dir)).toBeNull()
    expect(await readReleaseCatalog('')).toBeNull()
    await rm(dir, { recursive: true, force: true })
  })
})

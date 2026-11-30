// Tests of the persistence seam (persistence/port.ts), without a database:
// - Apply then persist: every ingest message commits its journal in one call, with the expected changes, and the
//   journal of the store is empty after each step. The seed load journals every durable record and drains as it goes.
// - Persist then apply: a converted handler commits its action and its audit entry in one call. A failed commit answers
//   500 (503 for a machine upload) and leaves the memory as it was.
// - Incident ids never repeat (deletions, reload, failed commits). An export id or a zone version of a commit that
//   reached the database but failed for the client is never given again (`storedSequenceFloor`).
// - The load keeps the same audit entries as the ring of a running process (`auditRingOf`).
// - The audit log line of every attempt (also a failed commit), the commit timeout, the keyed queues of the user
//   actions, their bound, the single wait for the ingest chain and the scope check inside the queue.
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { edgeSource, generateSigningKeyPair, makeEvent, MESSAGE_TYPES } from '@gchub/edge-contract'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createHandlerApp, fill, request, routeOf } from '~~/server/tests/harness'
import type { TestFetch } from '~~/server/tests/harness'
import { testRuntimeConfig } from '~~/server/tests/runtime-config'
import type { ZonesResponse } from '../../shared/tower-config'
import { evidenceFileName, evidenceUsage } from '../edge/evidence'
import type { EdgeIngestion } from '../edge/runtime'
import { enqueueIngest, ingestStopped, resetIngestPolicy, setIngestRetryPolicy } from '../persistence/journal'
import type { TowerChange, TowerChangeKind, TowerSequence } from '../persistence/port'
import { COMMIT_TIMEOUT_MS, towerPersistence, setTowerPersistence } from '../persistence/port'
import { applySeedBundle, SEED_DRAIN_RECORDS } from '../store/seed'
import type { TowerStore } from '../store/store'
import { KNOWN_USER_SEEN_STEP_MS, TowerStore as Store, setTowerClock } from '../store/store'
import type { AuditEntry } from '../utils/tower-data'
import { applyStateChange, AUDIT_MAX, auditRingOf, commitChanges, INGEST_WAIT_MS, MAX_QUEUED_PER_KEY, towerState } from '../utils/tower-data'
import type { FakeBroker } from './edge-helpers'
import { deliver, edgeEvent, enableSimMode, fakeBroker, findingData, inventoryData, iso, observationsData, startTestIngestion, stateData, TEST_UPLOAD_TOKEN } from './edge-helpers'
import { FINDING_P01_PENDING, HANDLER_CASES, REPORT, USERS } from './handlers.cases'
import type { RecordingPersistence } from './persistence-doubles'
import { recordingPersistence } from './persistence-doubles'
import { clearTestReleaseCatalog, releaseBody, useTestReleaseCatalog } from './release-helpers'
import { frozenBundle, resetTowerState, resetTowerStore, writableTowerState } from './state'

const API_DIR = fileURLToPath(new URL('../api', import.meta.url))
/** The release key of the sim mode (ADR 0028): publishing a release needs it. */
const RELEASE_KEY_PEM = generateSigningKeyPair().privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
const JPEG = Buffer.from([0xFF, 0xD8, 0xFF, 0xE0, ...Array.from({ length: 120 }, (_, i) => i % 256), 0xFF, 0xD9])
const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')

let fetch: TestFetch
let ds: TowerStore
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
  ingestion = await startTestIngestion(broker, { releaseKeyPem: RELEASE_KEY_PEM })
})

afterAll(async () => {
  await ingestion.stop()
  setTowerPersistence(null)
  await rm(evidenceDir, { recursive: true, force: true })
})

beforeEach(async () => {
  resetTowerState()
  ds = await resetTowerStore(null)
  persistence = recordingPersistence()
  setTowerPersistence(persistence)
})

const kinds = (changes: readonly TowerChange[]) => changes.map(c => c.kind)

/** Kinds of edge data (`TowerStoreChange`) and the best-effort known user: never part of a user action. */
const EDGE_KINDS = new Set<TowerChangeKind>([
  'inventory.set', 'finding.added', 'finding.closed', 'finding.evidence', 'evidence.record', 'bucket.upsert', 'outage.added',
  'outage.closed', 'health.added', 'sample.upsert', 'maintenance.added', 'seed.incident.added', 'seed.audit.added',
  'seed.scope.set', 'seed.info', 'known-user.noted', 'snapshot.receipt', 'snapshot.stored', 'snapshot.schedule',
])
/**
 * The commits of user actions. The ingest chain commits in the background at any time (the presence timer of the test
 * ingestion runs every 5 s and opens the derived outages of the seed points of a new store): a test of a user action
 * leaves those commits out.
 */
const userCommits = () => persistence.commits.filter(c => c.some(change => !EDGE_KINDS.has(change.kind)))

/** Delivers one message and returns the commits it made (one at most). */
async function commitsOf(kind: Parameters<typeof deliver>[2], payload: unknown, pointId = 'P-01'): Promise<TowerChange[][]> {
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
    const opened = edgeEvent('finding', data)
    const added = await commitsOf('finding', opened)
    expect(added.map(kinds)).toEqual([['finding.added', 'evidence.record']])
    // The CloudEvent id goes with the finding (column `event_id`, the idempotency key of a redelivery).
    expect(added[0]![0]).toMatchObject({ kind: 'finding.added', eventId: opened.id, finding: { id: data.findingId } })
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
    const down = { component: 'camera', cameraId: 'P-01-PAN-1', status: 'down', reason: 'video_loss', observedAt: iso(Date.now()) }
    const event = edgeEvent('health', down)
    const opened = await commitsOf('health', event)
    expect(opened.map(kinds)).toEqual([['health.added', 'incident.added']])
    expect(opened[0]![0]).toMatchObject({ eventId: event.id, health: { pointId: 'P-01', status: 'down', source: 'live' } })
    const incident = opened[0]![1] as Extract<TowerChange, { kind: 'incident.added' }>
    expect(incident).toMatchObject({ healthKey: 'camera:P-01-PAN-1', incident: { id: towerState().incidents[0]!.id, pointId: 'P-01', status: 'open' } })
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
    const outage = (opened[0]![0] as Extract<TowerChange, { kind: 'outage.added' }>).outage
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
    expect((await request(fetch, { as: USERS.admin, method: 'PUT', path: `/api/tower/zones/${zoneId}`, body: zone })).status).toBe(200)
    const published = (await request(fetch, { as: USERS.admin, method: 'POST', path: '/api/tower/zones/publish', body: { pointId: 'P-01', reason: 'Prueba de entrega al borde' } })).json as ZonesResponse
    const ack = makeEvent({ type: MESSAGE_TYPES.cfgAck, source: edgeSource('P-01'), seq: ++ackSeq, data: { kind: 'zones', version: published.publishedVersion, appliedAt: iso(Date.now()), status: 'applied' } })
    const commits = await commitsOf('cfg_ack', ack)
    expect(commits.map(kinds)).toEqual([['zone.delivery']])
    expect(commits[0]![0]).toMatchObject({ pointId: 'P-01', version: published.publishedVersion, versionStatus: 'delivered', delivery: 'delivered' })
    expect(towerState().zones?.delivery.get('P-01')).toBe('delivered')
  })

  it('keeps an applied message in memory when every retry fails, and stops the chain (the single failure hook)', async () => {
    const log = vi.mocked(console.info)
    log.mockClear()
    // The retries without real waits. The policy itself is tested in edge-ack.spec.ts.
    setIngestRetryPolicy({ sleep: async () => undefined })
    persistence.fail = true
    const data = findingData()
    try {
      await deliver(ingestion, broker, 'finding', edgeEvent('finding', data))
      expect(ds.findingsById.has(data.findingId)).toBe(true)
      expect(ds.pendingChanges).toBe(0)
      expect(persistence.commits).toEqual([])
      expect(ingestStopped()).toBe('ingest_commit_failed')
      expect(log.mock.calls.some(c => String(c[0]).includes('"action":"edge_ingest_stopped"') && String(c[0]).includes('"reason":"ingest_commit_failed"'))).toBe(true)
    }
    finally {
      // The stop closed the broker connection: the next cases get a running chain and a new ingestion.
      await ingestion.stop()
      resetIngestPolicy()
      ingestion = await startTestIngestion(broker, { releaseKeyPem: RELEASE_KEY_PEM })
    }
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

  it('deletes the verified file and gives its bytes back to the quota when the commit fails', async () => {
    const findingId = await liveFindingWithManifest()
    const stored = evidenceUsage().stored
    persistence.fail = true
    expect(await upload(findingId)).toBe(503)
    expect(existsSync(join(evidenceDir, evidenceFileName(findingId, 'thumbnail')))).toBe(false)
    expect(evidenceUsage()).toMatchObject({ stored, reserved: 0 })
    persistence.fail = false
    expect(await upload(findingId)).toBe(201)
    expect(existsSync(join(evidenceDir, evidenceFileName(findingId, 'thumbnail')))).toBe(true)
    expect(evidenceUsage().stored).toBe(stored + JPEG.byteLength)
  })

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
    expect(ds.evidence.get(findingId)?.stored.thumbnail?.file).toBe((commits[0]![0] as Extract<TowerChange, { kind: 'evidence.record' }>).stored.thumbnail?.file)
    expect(ds.pendingChanges).toBe(0)
  })
})

describe('the seed load journals every durable record', () => {
  it('hands every change to the sink in bounded batches, drains the journal, and gives seed outages a stable id', async () => {
    const batches: TowerChange[][] = []
    const store = new Store()
    await applySeedBundle(store, await frozenBundle(), (changes) => {
      batches.push(changes)
    })
    expect(store.pendingChanges).toBe(0)
    const all = batches.flat()
    const count = (kind: TowerChangeKind) => all.filter(c => c.kind === kind).length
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
  const CONVERTED: Record<string, TowerChangeKind[]> = {
    'tower/findings/[id]/decision.post.ts': ['review.set', 'audit.added'],
    'tower/findings/[id]/notes.post.ts': ['trace.added', 'audit.added'],
    'tower/findings/[id]/preserve.post.ts': ['preserved.added', 'trace.added', 'audit.added'],
    'tower/findings/[id]/export.post.ts': ['export.sequence', 'trace.added', 'audit.added'],
    'tower/incidents/index.post.ts': ['incident.added', 'audit.added'],
    'tower/users/[sub]/scope.put.ts': ['scope.set', 'audit.added'],
  }

  /** The durable fields of the user state, as plain data. */
  const durableState = () => {
    const s = towerState()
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
    // `known-user.noted` is a best-effort write of its own (not part of the action); the ingest chain commits apart.
    const commits = userCommits()
    expect(commits.map(kinds)).toEqual([expected])
    const audit = commits[0]!.find(c => c.kind === 'audit.added') as Extract<TowerChange, { kind: 'audit.added' }>
    expect(towerState().audit[0]).toEqual(audit.entry)
    expect(audit.entry.user.sub).toBe(USERS.admin.sub)
  })

  it('writes the known user of a session once, and again only after a material change', async () => {
    const path = `/api/tower/findings/${FINDING_P01_PENDING}`
    const noted = () => persistence.changes().filter(c => c.kind === 'known-user.noted' && c.user.sub === USERS.viewer.sub)
    for (let i = 0; i < 3; i++) expect((await request(fetch, { as: USERS.viewer, path })).status).toBe(200)
    await vi.waitFor(() => expect(noted()).toHaveLength(1))
    expect(noted()[0]).toMatchObject({ user: { sub: USERS.viewer.sub, roles: USERS.viewer.roles } })
    // The last visit is written again only when it is 5 min newer than the last one written.
    const later = Date.now() + KNOWN_USER_SEEN_STEP_MS + 1000
    setTowerClock(() => later)
    expect((await request(fetch, { as: USERS.viewer, path })).status).toBe(200)
    await vi.waitFor(() => expect(noted()).toHaveLength(2))
    expect(noted()[1]).toMatchObject({ user: { lastSeenAt: new Date(later).toISOString() } })
  })
})

describe('incident ids', () => {
  const create = async () => {
    const res = await request(fetch, { as: USERS.admin, method: 'POST', path: '/api/tower/incidents', body: { pointId: 'P-01', component: 'link', description: 'Incidente de prueba del enlace.' } })
    return res
  }
  const numberOf = (id: string) => Number(/^INC-(\d+)$/.exec(id)?.[1])

  it('starts after the highest seed id and never gives an id twice (deletions, failed commits, reload)', async () => {
    const seedTop = Math.max(0, ...ds.incidents.map(i => numberOf(i.id)))
    const first = (await create()).json as { id: string }
    expect(first.id).toBe(`INC-${String(seedTop + 1).padStart(4, '0')}`)
    // The incidents leave the memory: a new one still gets a higher number.
    writableTowerState().incidents = []
    const second = (await create()).json as { id: string }
    expect(numberOf(second.id)).toBeGreaterThan(numberOf(first.id))
    // A failed commit skips its number.
    persistence.fail = true
    expect((await create()).status).toBe(500)
    persistence.fail = false
    const third = (await create()).json as { id: string }
    expect(numberOf(third.id)).toBe(numberOf(second.id) + 2)
    // A new store from the seed (reload) does not bring the count back.
    ds = await resetTowerStore(null)
    const fourth = (await create()).json as { id: string }
    expect(numberOf(fourth.id)).toBeGreaterThan(numberOf(third.id))
  })
})

describe('numbered commits with an unknown outcome (export ids, zone versions)', () => {
  const numbered = (changes: readonly TowerChange[]) => changes.some(c => c.kind === 'export.sequence' || c.kind === 'zones.published' || c.kind === 'release.published')

  /**
   * The recording double plus the stored numbers of its commits. After `lose()`, the next numbered commit is recorded
   * (the database has it) and then rejects (the client never got the answer).
   */
  function lostAnswers() {
    let lose = false
    const reads: TowerSequence[] = []
    const stored = (sequence: TowerSequence) => Math.max(0, ...persistence.changes().flatMap((c) => {
      if (sequence.kind === 'export') return c.kind === 'export.sequence' && c.year === sequence.year ? [c.last] : []
      if (sequence.kind === 'release') return c.kind === 'release.published' && c.release.pointId === sequence.pointId ? [c.release.sequence] : []
      return c.kind === 'zones.published' && c.pointId === sequence.pointId ? [c.version.version, ...(c.baseline ? [c.baseline.version.version] : [])] : []
    }))
    setTowerPersistence({
      commit: async (changes, options) => {
        await persistence.commit(changes, options)
        if (lose && numbered(changes)) {
          lose = false
          throw new Error('connection_lost_after_commit')
        }
      },
      storedSequence: async (sequence) => {
        reads.push(sequence)
        return stored(sequence)
      },
    })
    return { lose: () => (lose = true), reads }
  }
  const sequenceOf = (exportId: string) => Number(/-(\d+)$/.exec(exportId)?.[1])

  it('gives the next export id after an export that committed in the database but failed for the client', async () => {
    const db = lostAnswers()
    const exportFinding = () => request(fetch, { as: USERS.admin, method: 'POST', path: fill('/api/tower/findings/:id/export', { id: FINDING_P01_PENDING }), body: { reason: 'Investigación de prueba.' } })
    const first = await exportFinding()
    expect(first.status).toBe(200)
    db.lose()
    expect((await exportFinding()).status).toBe(500)
    expect(db.reads).toEqual([])
    // The retry reads the stored counter first: the id of the lost answer is never given again.
    const retry = await exportFinding()
    expect(retry.status).toBe(200)
    const exportIds = persistence.changes().flatMap(c => (c.kind === 'audit.added' && c.entry.target?.exportId ? [c.entry.target.exportId] : []))
    expect(exportIds.map(sequenceOf)).toEqual([1, 2, 3])
    expect(sequenceOf((retry.json as { exportId: string }).exportId)).toBe(3)
    expect(db.reads).toHaveLength(1)
    expect(db.reads[0]).toMatchObject({ kind: 'export' })
    // The sequence is sure again: the next export reads nothing.
    expect(sequenceOf(((await exportFinding()).json as { exportId: string }).exportId)).toBe(4)
    expect(db.reads).toHaveLength(1)
  })

  it('answers 503 and keeps the sequence unsure when the stored number cannot be read', async () => {
    const db = lostAnswers()
    const exportFinding = () => request(fetch, { as: USERS.admin, method: 'POST', path: fill('/api/tower/findings/:id/export', { id: FINDING_P01_PENDING }), body: { reason: 'Investigación de prueba.' } })
    db.lose()
    expect((await exportFinding()).status).toBe(500)
    const commit = towerPersistence().commit
    setTowerPersistence({ commit, storedSequence: async () => Promise.reject(new Error('down')) })
    expect((await exportFinding()).status).toBe(503)
    lostAnswers()
    expect(sequenceOf(((await exportFinding()).json as { exportId: string }).exportId)).toBe(2)
  })

  it('gives the next zone version after a publication that committed in the database but failed for the client', async () => {
    const db = lostAnswers()
    const ZONE = { name: 'Berma Norte', kind: 'monitoring', polygon: [[-40, 20], [-10, 22], [-8, -5], [-38, -6]], activeEventTypeIds: ['no_helmet'], schedule: 'always' }
    expect((await request(fetch, { as: USERS.admin, method: 'PUT', path: '/api/tower/zones/Z-P02-BER', body: ZONE })).status).toBe(200)
    const publish = () => request(fetch, { as: USERS.admin, method: 'POST', path: '/api/tower/zones/publish', body: { pointId: 'P-02', reason: 'Publicación de prueba.' } })
    db.lose()
    expect((await publish()).status).toBe(500)
    const lost = persistence.changes().filter(c => c.kind === 'zones.published') as Extract<TowerChange, { kind: 'zones.published' }>[]
    expect(lost.map(c => c.version.version)).toEqual([3])
    // The memory still has the draft and no stored version; the retry publishes the next free number.
    const retry = await publish()
    expect(retry.status).toBe(200)
    expect((retry.json as { publishedVersion: number }).publishedVersion).toBe(4)
    expect(db.reads).toEqual([{ kind: 'zone-version', pointId: 'P-02' }])
    // The baseline of the retry is the same row as the lost one (a no-op for the database).
    const published = persistence.changes().filter(c => c.kind === 'zones.published') as Extract<TowerChange, { kind: 'zones.published' }>[]
    expect(published.map(c => c.version.version)).toEqual([3, 4])
    expect(published[1]!.baseline).toEqual(published[0]!.baseline)
  })

  it('gives the next release sequence after a release that committed in the database but failed for the client', async () => {
    useTestReleaseCatalog()
    try {
      const db = lostAnswers()
      const publish = () => request(fetch, { as: USERS.admin, method: 'POST', path: '/api/tower/releases/publish', body: releaseBody(['P-02']) })
      expect((await publish()).status).toBe(200)
      db.lose()
      expect((await publish()).status).toBe(500)
      expect(towerState().releases.get('P-02')?.map(r => r.sequence)).toEqual([1])
      const retry = await publish()
      expect(retry.status).toBe(200)
      expect(db.reads).toEqual([{ kind: 'release', pointId: 'P-02' }])
      const released = persistence.changes().filter(c => c.kind === 'release.published') as Extract<TowerChange, { kind: 'release.published' }>[]
      expect(released.map(c => c.release.sequence)).toEqual([1, 2, 3])
      expect(towerState().releases.get('P-02')?.map(r => r.sequence)).toEqual([3, 1])
    }
    finally {
      clearTestReleaseCatalog()
    }
  })
})

describe('the audit ring after a load (`auditRingOf`)', () => {
  /** A fixed pseudo-random sequence (a test must give the same entries at every run). */
  function random(seed: number) {
    let x = seed
    return () => {
      x = (x * 1_103_515_245 + 12_345) % 2_147_483_648
      return x / 2_147_483_648
    }
  }
  /** `count` entries, one per second, oldest first, with the shares of views and denied entries. */
  function history(seed: number, count: number, shares: { view: number, denied: number }): AuditEntry[] {
    const next = random(seed)
    return Array.from({ length: count }, (_, i): AuditEntry => {
      const r = next()
      const kind = r < shares.view ? 'view' : r < shares.view + shares.denied ? 'denied' : 'kept'
      const sub = `u-${Math.floor(next() * 5)}`
      return {
        id: `a-${seed}-${i}`,
        at: new Date(Date.UTC(2026, 10, 1) + i * 1000).toISOString(),
        action: kind === 'view' ? (next() < 0.5 ? 'evidence_view_image' : 'evidence_request') : kind === 'denied' ? 'report_download' : 'zone_publish',
        user: { sub, name: sub, initials: 'U' },
        role: 'admin',
        target: null,
        reason: null,
        result: kind === 'denied' ? 'denied' : 'ok',
      }
    })
  }
  /** The ring of a process that saw every entry (`applyStateChange`), newest first. */
  function ringOf(entries: readonly AuditEntry[]): AuditEntry[] {
    const target = { audit: [] as AuditEntry[] } as unknown as Parameters<typeof applyStateChange>[0]
    for (const entry of entries) applyStateChange(target, { kind: 'audit.added', entry })
    return target.audit
  }

  it.each([
    { name: 'mostly views', seed: 7, count: 7000, shares: { view: 0.7, denied: 0.1 } },
    { name: 'mostly configuration changes', seed: 11, count: 6500, shares: { view: 0.1, denied: 0.05 } },
    { name: 'many denied entries', seed: 13, count: 6000, shares: { view: 0.2, denied: 0.6 } },
    { name: 'fewer entries than the ring', seed: 17, count: 1200, shares: { view: 0.5, denied: 0.2 } },
  ])('keeps the same entries as the ring: $name', ({ seed, count, shares }) => {
    const entries = history(seed, count, shares)
    const ring = ringOf(entries)
    expect(auditRingOf([...entries].reverse())).toEqual(ring)
    expect(ring.length).toBeLessThanOrEqual(AUDIT_MAX)
  })

  it('keeps older configuration changes when more than AUDIT_MAX evidence views follow them', () => {
    const changes = history(3, 5, { view: 0, denied: 0 })
    const views = history(5, AUDIT_MAX + 200, { view: 1, denied: 0 })
    const all = [...changes, ...views]
    const kept = auditRingOf([...all].reverse())
    expect(kept).toHaveLength(AUDIT_MAX)
    for (const change of changes) expect(kept).toContainEqual(change)
    expect(kept).toEqual(ringOf(all))
  })
})

describe('persist then apply: configuration handlers (zones, event rules, report schedules, reports)', () => {
  const ZONE = { name: 'Z-Berma Norte', kind: 'monitoring', polygon: [[-40, 20], [-10, 22], [-8, -5], [-38, -6]], activeEventTypeIds: ['no_helmet', 'no_vest'], schedule: 'always' }
  const SCHEDULE = { type: 'daily', time: '06:30', language: 'es', recipients: ['role:hss_bhp', 'role:control_tower'], publishToSharePoint: true, active: true }
  type Call = { method: string, path: string, body?: unknown, status: number }
  const call = (c: Pick<Call, 'method' | 'path' | 'body'>) => request(fetch, { as: USERS.admin, method: c.method, path: c.path, body: c.body })
  const mapJson = (m: ReadonlyMap<string, unknown> | undefined) => (m ? [...m] : null)

  /** The durable fields that these handlers change, as plain data. */
  const durableConfig = () => {
    const s = towerState()
    return JSON.stringify({
      zones: s.zones && { published: mapJson(s.zones.published), drafts: mapJson(s.zones.drafts), versions: mapJson(s.zones.versions), snapshots: mapJson(s.zones.snapshots), delivery: mapJson(s.zones.delivery), draftBy: mapJson(s.zones.draftBy) },
      rules: s.rules,
      schedules: s.schedules,
      scheduleVersions: s.scheduleVersions,
      reports: s.reports,
      releases: mapJson(s.releases),
      audit: s.audit,
    })
  }
  const actionCommits = userCommits
  beforeAll(() => {
    useTestReleaseCatalog()
  })
  afterAll(() => {
    clearTestReleaseCatalog()
  })

  const CASES: { name: string, setup: Pick<Call, 'method' | 'path' | 'body'>[], act: Call, kinds: TowerChangeKind[] }[] = [
    { name: 'PUT zone', setup: [], act: { method: 'PUT', path: '/api/tower/zones/Z-P02-BER', body: ZONE, status: 200 }, kinds: ['zones.draft.set', 'audit.added'] },
    { name: 'POST zone', setup: [], act: { method: 'POST', path: '/api/tower/zones', body: { ...ZONE, pointId: 'P-02' }, status: 201 }, kinds: ['zones.draft.set', 'audit.added'] },
    { name: 'DELETE zone', setup: [], act: { method: 'DELETE', path: '/api/tower/zones/Z-P02-BER', status: 200 }, kinds: ['zones.draft.set', 'audit.added'] },
    { name: 'discard draft', setup: [{ method: 'PUT', path: '/api/tower/zones/Z-P02-BER', body: ZONE }], act: { method: 'POST', path: '/api/tower/zones/discard', body: { pointId: 'P-02' }, status: 200 }, kinds: ['zones.draft.dropped', 'audit.added'] },
    { name: 'publish zones', setup: [{ method: 'PUT', path: '/api/tower/zones/Z-P02-BER', body: ZONE }], act: { method: 'POST', path: '/api/tower/zones/publish', body: { pointId: 'P-02', reason: 'Publicación de prueba.' }, status: 200 }, kinds: ['zones.published', 'audit.added'] },
    {
      name: 'restore zones',
      setup: [{ method: 'PUT', path: '/api/tower/zones/Z-P02-BER', body: ZONE }, { method: 'POST', path: '/api/tower/zones/publish', body: { pointId: 'P-02', reason: 'Publicación de prueba.' } }],
      act: { method: 'POST', path: '/api/tower/zones/restore', body: { pointId: 'P-02', version: 2 }, status: 200 },
      kinds: ['zones.draft.set', 'audit.added'],
    },
    { name: 'PUT event rule', setup: [], act: { method: 'PUT', path: '/api/tower/event-rules', body: { id: 'no_helmet', severity: 'critical', minConfidence: 0.85, active: true }, status: 200 }, kinds: ['event-rule.set', 'audit.added'] },
    { name: 'POST event rule', setup: [], act: { method: 'POST', path: '/api/tower/event-rules', body: { label: 'Sin arnés en altura', severity: 'critical', rule: 'Persona sin arnés sobre 1,8 m de altura' }, status: 201 }, kinds: ['event-rule.set', 'audit.added'] },
    { name: 'PUT report schedule', setup: [], act: { method: 'PUT', path: '/api/tower/report-schedules', body: SCHEDULE, status: 200 }, kinds: ['report-schedule.set', 'audit.added'] },
    { name: 'generate report', setup: [], act: { method: 'POST', path: '/api/tower/reports/generate', body: { type: 'weekly' }, status: 202 }, kinds: ['report.added', 'audit.added'] },
    { name: 'publish edge release', setup: [], act: { method: 'POST', path: '/api/tower/releases/publish', body: releaseBody(['P-02']), status: 200 }, kinds: ['release.published', 'audit.added'] },
  ]

  it.each(CASES)('$name: a failed commit answers 500 and changes nothing; a good one commits the action and its audit entry once', async ({ setup, act, kinds: expected }) => {
    for (const step of setup) expect((await call(step)).status).toBeLessThan(300)
    persistence.commits.length = 0
    const before = durableConfig()
    persistence.fail = true
    expect((await call(act)).status).toBe(500)
    expect(durableConfig()).toBe(before)
    persistence.fail = false
    expect((await call(act)).status).toBe(act.status)
    expect(actionCommits().map(kinds)).toEqual([expected])
    const audit = actionCommits()[0]!.find(c => c.kind === 'audit.added') as Extract<TowerChange, { kind: 'audit.added' }>
    expect(towerState().audit[0]).toEqual(audit.entry)
    expect(durableConfig()).not.toBe(before)
  })

  it('stores version 1 of a point with its first publication only, and not again with the next one', async () => {
    const published = async (reason: string) => {
      expect((await call({ method: 'PUT', path: '/api/tower/zones/Z-P02-BER', body: { ...ZONE, name: reason } })).status).toBe(200)
      expect((await call({ method: 'POST', path: '/api/tower/zones/publish', body: { pointId: 'P-02', reason } })).status).toBe(200)
      return persistence.changes().filter(c => c.kind === 'zones.published').at(-1) as Extract<TowerChange, { kind: 'zones.published' }>
    }
    const first = await published('Primera publicación')
    expect(first.baseline).toMatchObject({ version: { version: 2, by: { sub: 'system' }, status: 'delivered' } })
    expect(first.baseline!.zones.length).toBeGreaterThan(0)
    expect(first).toMatchObject({ version: { version: 3 }, droppedVersions: [] })
    expect(towerState().zones?.versions.get('P-02')?.map(v => v.version)).toEqual([3, 2])
    expect((await published('Segunda publicación')).baseline).toBeNull()
    expect(towerState().zones?.versions.get('P-02')?.map(v => v.version)).toEqual([4, 3, 2])
  })

  it('commits nothing and stores nothing when zones, rules, schedules and reports are only read', async () => {
    const reads = ['/api/tower/zones?pointId=P-01', '/api/tower/zones/versions?pointId=P-01', '/api/tower/event-rules', '/api/tower/report-schedules', '/api/tower/reports']
    for (const path of reads) expect((await call({ method: 'GET', path })).status, path).toBe(200)
    expect(towerState().zones).toBeNull()
    expect(towerState().rules).toBeNull()
    expect(towerState().schedules).toBeNull()
    expect(actionCommits()).toEqual([])
  })

  it('does not store the zones of a point for the cfg/ack of its first version', async () => {
    await deliver(ingestion, broker, 'state', edgeEvent('state', stateData()))
    const version = (await call({ method: 'GET', path: '/api/tower/zones?pointId=P-01' })).json as ZonesResponse
    const ack = makeEvent({ type: MESSAGE_TYPES.cfgAck, source: edgeSource('P-01'), seq: ++ackSeq, data: { kind: 'zones', version: version.publishedVersion, appliedAt: iso(Date.now()), status: 'applied' } })
    expect(await commitsOf('cfg_ack', ack)).toEqual([])
    expect(towerState().zones).toBeNull()
  })

  it('names a new draft rule one above the highest draft_<n> suffix, also when a smaller number is free', async () => {
    const rule = { label: 'Regla de prueba', severity: 'critical' as const, rule: 'Regla de prueba larga', minConfidence: 0.8, active: false, requirementIds: [], draft: true }
    await commitChanges([{ kind: 'event-rule.set', rule: { id: 'draft_7', ...rule } }, { kind: 'event-rule.set', rule: { id: 'draft_2', ...rule } }])
    const created = await call({ method: 'POST', path: '/api/tower/event-rules', body: { label: 'Otra regla', severity: 'critical', rule: 'Persona sin arnés sobre 1,8 m de altura' } })
    expect(created.status).toBe(201)
    expect((created.json as { items: { id: string }[] }).items.map(r => r.id).filter(id => id.startsWith('draft_'))).toEqual(['draft_7', 'draft_2', 'draft_8'])
  })

  it('derives "generated" from the request time when a report is read, without a write', async () => {
    // A fixed clock: the job takes 4 s, and a slow machine must not end it before the first read.
    const t0 = Date.now()
    const clock = vi.spyOn(Date, 'now').mockReturnValue(t0)
    try {
      const { reportId } = (await call({ method: 'POST', path: '/api/tower/reports/generate', body: { type: 'weekly' } })).json as { reportId: string }
      persistence.commits.length = 0
      const list = async () => ((await call({ method: 'GET', path: '/api/tower/reports' })).json as { items: { id: string, generatedAt: string | null, delivery: string }[] }).items.find(r => r.id === reportId)!
      expect(await list()).toMatchObject({ generatedAt: null, delivery: 'pending' })
      clock.mockReturnValue(t0 + 10_000)
      expect(await list()).toMatchObject({ generatedAt: new Date(t0 + 4000).toISOString(), delivery: 'on_time' })
      expect(towerState().reports[0]).toMatchObject({ id: reportId, generatedAt: null, delivery: 'pending' })
      expect(actionCommits().map(kinds)).toEqual([])
    }
    finally {
      clock.mockRestore()
    }
  })
})

/** A user action that the tests send: a note, a decision, as one user. */
const note = (id: string, as = USERS.admin) => request(fetch, { as, method: 'POST', path: `/api/tower/findings/${id}/notes`, body: { note: 'Nota de prueba de la cola.' } })
const decide = (id: string, as: typeof USERS[keyof typeof USERS] = USERS.admin) => request(fetch, { as, method: 'POST', path: `/api/tower/findings/${id}/decision`, body: { decision: 'confirm' } })
/** Another pending finding of P-01 than `FINDING_P01_PENDING`. */
const otherPendingP01 = () => ds.findings.find(f => f.pointId === 'P-01' && f.publishedAt && f.review.status === 'pending' && f.id !== FINDING_P01_PENDING)!.id
const logLines = () => vi.mocked(console.info).mock.calls.map(c => String(c[0]))
const auditLines = () => logLines().filter(l => l.includes('"type":"audit"')).map(l => JSON.parse(l) as Record<string, unknown>)
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

/** Moves fake timers in steps until `work` ends or `maxMs` of fake time passed. True when it ended. */
async function advanceUntil(work: Promise<unknown>, maxMs: number, stepMs = 250): Promise<boolean> {
  let done = false
  void work.finally(() => { done = true }).catch(() => undefined)
  for (let t = 0; t < maxMs && !done; t += stepMs) await vi.advanceTimersByTimeAsync(stepMs)
  return done
}

describe('the audit log line of every attempt', () => {
  beforeEach(() => vi.mocked(console.info).mockClear())

  it('writes the line with persisted false when the commit fails, then true when it commits', async () => {
    persistence.fail = true
    expect((await decide(FINDING_P01_PENDING)).status).toBe(500)
    expect(auditLines()).toEqual([expect.objectContaining({ action: 'finding_confirmed', result: 'ok', persisted: false, sub: USERS.admin.sub })])
    persistence.fail = false
    expect((await decide(FINDING_P01_PENDING)).status).toBe(200)
    expect(auditLines().at(-1)).toMatchObject({ action: 'finding_confirmed', persisted: true })
  })

  it.each([
    ['preview', `/api/tower/reports/${REPORT}`, 'report_view'],
    ['download', `/api/tower/reports/${REPORT}/download?format=pdf`, 'report_download'],
  ])('a refused report %s answers 404 and logs the security event first, also when its audit entry does not commit', async (_name, path, action) => {
    writableTowerState().scopes.set(USERS.admin.sub, ['P-01'])
    persistence.fail = true
    const [pathname, search] = path.split('?')
    const res = await request(fetch, { as: USERS.admin, path: pathname!, query: search ? Object.fromEntries(new URLSearchParams(search)) : undefined })
    expect(res.status).toBe(404)
    const lines = logLines()
    const security = lines.findIndex(l => l.includes('"type":"security"') && l.includes('scope_denied'))
    const audit = lines.findIndex(l => l.includes('"type":"audit"'))
    expect(security).toBeGreaterThanOrEqual(0)
    expect(audit).toBeGreaterThan(security)
    expect(JSON.parse(lines[audit]!)).toMatchObject({ action, result: 'denied', persisted: false })
  })
})

describe('the queues of the user actions', () => {
  it('runs an action of another finding while the commit of one finding is held', async () => {
    persistence.hold = 1
    const held = note(FINDING_P01_PENDING)
    await vi.waitFor(() => expect(persistence.heldSignals).toHaveLength(1))
    const other = await Promise.race([decide(otherPendingP01()), sleep(2000).then(() => 'blocked' as const)])
    expect(other === 'blocked' ? other : other.status).toBe(200)
    persistence.release()
    expect((await held).status).toBe(200)
  })

  it(`answers 429 when ${MAX_QUEUED_PER_KEY} actions of one key run or wait already, and runs the others`, async () => {
    persistence.hold = 1
    const held = note(FINDING_P01_PENDING)
    await vi.waitFor(() => expect(persistence.heldSignals).toHaveLength(1))
    const waiting = Array.from({ length: MAX_QUEUED_PER_KEY - 1 }, () => note(FINDING_P01_PENDING))
    await sleep(300)
    const over = await Promise.race([note(FINDING_P01_PENDING), sleep(2000).then(() => 'queued' as const)])
    expect(over === 'queued' ? over : over.status).toBe(429)
    persistence.release()
    expect((await held).status).toBe(200)
    expect((await Promise.all(waiting)).map(r => r.status)).toEqual(Array.from({ length: MAX_QUEUED_PER_KEY - 1 }, () => 200))
  })

  it('answers 503 when the commit does not settle in time, aborts it, and never applies a late success', async () => {
    vi.mocked(console.info).mockClear()
    persistence.hold = 1
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    let res
    try {
      const pending = decide(FINDING_P01_PENDING)
      expect(await advanceUntil(pending, COMMIT_TIMEOUT_MS + 5000)).toBe(true)
      res = await pending
    }
    finally {
      vi.useRealTimers()
    }
    expect(res.status).toBe(503)
    expect(persistence.heldSignals[0]?.aborted).toBe(true)
    expect(auditLines()).toEqual([expect.objectContaining({ action: 'finding_confirmed', persisted: false })])
    // The commit ends later with success (the database wrote it): the memory never applies it.
    persistence.release(true)
    await vi.waitFor(() => expect(persistence.changes().some(c => c.kind === 'review.set')).toBe(true))
    await sleep(50)
    expect(towerState().reviews.has(FINDING_P01_PENDING)).toBe(false)
    expect(towerState().audit.some(e => e.action === 'finding_confirmed')).toBe(false)
    // The queue of the finding is free again.
    expect((await decide(FINDING_P01_PENDING)).status).toBe(200)
  })

  it('waits for the ingest chain once, before the queue: blocked actions of one key all answer 503 after one wait', async () => {
    let open!: () => void
    const gate = new Promise<void>((resolve) => {
      open = resolve
    })
    const step = enqueueIngest(async () => ds, () => gate)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    let statuses: number[] | undefined
    try {
      const all = Promise.all([note(FINDING_P01_PENDING), note(FINDING_P01_PENDING), note(FINDING_P01_PENDING)])
      // One wait: the three answer within one `INGEST_WAIT_MS` (and some margin), not three waits in a row.
      expect(await advanceUntil(all, INGEST_WAIT_MS + 1500)).toBe(true)
      statuses = (await all).map(r => r.status)
    }
    finally {
      vi.useRealTimers()
      open()
      await step
    }
    expect(statuses).toEqual([503, 503, 503])
  })
})

describe('the point scope is checked again inside the queue', () => {
  it('answers 404 to an action that waited while an administrator removed the point from the scope', async () => {
    writableTowerState().scopes.set(USERS.admin.sub, ['P-01', 'P-02'])
    persistence.hold = 1
    const held = note(FINDING_P01_PENDING)
    await vi.waitFor(() => expect(persistence.heldSignals).toHaveLength(1))
    const waiting = decide(FINDING_P01_PENDING)
    await sleep(100)
    await commitChanges([{ kind: 'scope.set', sub: USERS.admin.sub, scope: ['P-02'] }])
    vi.mocked(console.info).mockClear()
    persistence.release()
    expect((await held).status).toBe(200)
    expect((await waiting).status).toBe(404)
    expect(towerState().reviews.has(FINDING_P01_PENDING)).toBe(false)
    expect(logLines().some(l => l.includes('"type":"security"') && l.includes('scope_denied') && l.includes(`finding:${FINDING_P01_PENDING}`))).toBe(true)
  })

  it('makes the check wait for a scope change that is still committing', async () => {
    const user = USERS.scopedAnalyst
    persistence.hold = 1
    const change = request(fetch, { as: USERS.admin, method: 'PUT', path: `/api/tower/users/${user.sub}/scope`, body: { pointScope: ['P-02'] } })
    await vi.waitFor(() => expect(persistence.heldSignals).toHaveLength(1))
    const decision = decide(FINDING_P01_PENDING, user)
    await sleep(100)
    persistence.release()
    expect((await change).status).toBe(200)
    expect((await decision).status).toBe(404)
    expect(towerState().reviews.has(FINDING_P01_PENDING)).toBe(false)
  })
})

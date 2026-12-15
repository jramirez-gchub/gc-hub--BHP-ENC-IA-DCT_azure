// SQL persistence of the tower layer against the real test database `gchub_test` (ADR 0025 section 11.5), with the
// app login for every commit and load. One world for the whole file: the frozen seed is imported once, then every
// test changes the memory and the database through the real paths (store methods and their journal, the real handlers
// with `SqlPersistence` as the port), and ends with a load that must equal the memory (`expectWorld`).
// Covered: round trip of every change kind, idempotency, atomicity and abort, insert-only audit, injection-shaped text,
// counters and the evidence file check. Run by `make test-db` (vitest.db.config.ts).
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { IncomingMessage, ServerResponse } from 'node:http'
import { Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createEvent } from 'h3'
import type { Kysely } from 'kysely'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { Database } from '~~/server/database/schema'
import { appDb, migrateToLatest, ownerDb, resetData } from '~~/server/database/tests/helpers'
import { authFor, createHandlerApp, fill, request } from '~~/server/tests/harness'
import type { TestFetch, TestUser } from '~~/server/tests/harness'
import type { Incident } from '../../shared/tower'
import type { TowerChange } from '../persistence/port'
import { setTowerPersistence } from '../persistence/port'
import { loadTower } from '../persistence/sql/load'
import type { TowerLoaded } from '../persistence/sql/load'
import { atParam, localDateOf } from '../persistence/sql/rows'
import { importSeedBundle } from '../persistence/sql/seed-import'
import { CommitAbortedError, SqlPersistence } from '../persistence/sql/sql-persistence'
import { TowerWriteConflictError } from '../persistence/sql/writers'
import type { ReleasesResponse } from '../../shared/tower-releases'
import type { NewOutage, TowerStore, StoredFinding, StoredOutage } from '../store/store'
import { replaceTowerStore } from '../store/store'
import { applyMachineChange, audit, nextIncidentId, towerState } from '../utils/tower-data'
import { USERS } from './handlers.cases'
import { clearTestReleaseCatalog, releaseBody, useTestReleaseCatalog } from './release-helpers'
import { SEED_NOW, seedFindingId } from './seed-data'
import { expectSameState, expectSameStore } from './store-compare'
import { frozenBundle, resetTowerState, resetTowerStore } from './state'

const API_DIR = fileURLToPath(new URL('../api', import.meta.url))
const iso = (ms: number) => new Date(ms).toISOString()
/** Text with every shape that a careless SQL builder breaks: quotes, a comment, LIKE wildcards, non-ASCII, an emoji. */
const NASTY = `O'Brien "x" ; DROP TABLE tower.audit_entry;-- 100% _a_ [b] ñandú Ünïcödé 🚧`

let owner: Kysely<Database>
let app: Kysely<Database>
let fetch: TestFetch
let ds: TowerStore
let persistence: SqlPersistence
let evidenceDir: string

async function call(user: TestUser, method: string, path: string, body?: unknown): Promise<unknown> {
  const res = await request(fetch, { method, path, body, as: user })
  expect(res.status, `${method} ${path}: ${res.text}`).toBeLessThan(300)
  return res.json
}

/** Commits the journal of the store (apply then persist, like the ingest chain). */
async function commitJournal(): Promise<TowerChange[]> {
  const changes = ds.drainChanges()
  await persistence.commit(changes)
  return changes
}

/** Loads from the database and checks that the load equals the memory (store and durable user state). */
async function expectWorld(): Promise<TowerLoaded> {
  await knownUsersSettled()
  const loaded = await loadTower(app, { nowMs: SEED_NOW, evidenceDir })
  expect(loaded.report.invalid).toEqual({})
  // The last signal of the presence is ephemeral: these tests write the store without the ingestion that sets it.
  expectSameStore(ds, loaded.store, { lastSignal: false })
  expectSameState(towerState(), loaded.state, ds.incidents.map(i => i.id))
  return loaded
}

type CountedTable = 'tower.finding' | 'tower.health_event' | 'tower.audit_entry' | 'tower.finding_review' | 'tower.snapshot_receipt' | 'tower.evidence_export'
const countOf = async (table: CountedTable) => Number((await owner.selectFrom(table).select(eb => eb.fn.countAll<number>().as('n')).executeTakeFirstOrThrow()).n)

/**
 * Waits until the best-effort writes of the known users (`pointScope()` commits them without waiting) reached the
 * database: every known user of the memory has its row with the same last visit. At most 5 s.
 */
async function knownUsersSettled(): Promise<void> {
  for (let i = 0; i < 50; i++) {
    const rows = await owner.selectFrom('tower.app_user').select(['sub', 'last_seen_at']).execute()
    const stored = new Map(rows.map(r => [r.sub, r.last_seen_at?.toISOString() ?? null]))
    if ([...ds.knownUsers.values()].every(u => stored.has(u.sub) && stored.get(u.sub) === (u.lastSeenAt === null ? null : new Date(u.lastSeenAt).toISOString()))) return
    await new Promise(resolve => setTimeout(resolve, 100))
  }
}

/** A live finding made from a seed finding of the point (new id, new code, a live receive time, `capturedAt`). */
function liveFinding(pointId: string, capturedAt: string): StoredFinding {
  const base = structuredClone(ds.findings.find(f => f.pointId === pointId && f.publishedAt !== null)!) as StoredFinding
  const id = randomUUID()
  return {
    ...base,
    id,
    code: ds.nextCode(),
    capturedAt,
    detectedAt: capturedAt,
    publishedAt: capturedAt,
    evidence: { ...base.evidence, imageUrl: `/api/tower/findings/${id}/evidence/image`, clipUrl: `/api/tower/findings/${id}/evidence/clip`, complete: false, boxes: [{ label: 'Sin casco', kind: 'person', bbox: [0.1, 0.2, 0.3, 0.4] }] },
    review: { status: 'pending', decidedAt: null, decidedBy: null, reason: null, note: null, escalatedTo: null },
    preserved: false,
    preservation: null,
    closedAt: null,
    source: 'live',
    locationEstimated: true,
    frame: { width: 1920, height: 1080 },
    live: { receivedMs: Date.parse(capturedAt) + 1500, capturedAtEdge: null, clockSkewSeconds: null, zoneSource: 'default' },
  }
}

beforeAll(async () => {
  vi.spyOn(console, 'info').mockImplementation(() => undefined)
  owner = ownerDb()
  app = appDb()
  await migrateToLatest(owner)
  await resetData(owner)
  evidenceDir = await mkdtemp(join(tmpdir(), 'gchub-sql-evidence-'))
  await mkdir(join(evidenceDir, 'snapshots'))
  fetch = (await createHandlerApp(API_DIR)).fetch
  resetTowerState()
  await resetTowerStore()
  // The memory and the database start from the same seed load (also the same `loadedAt` of the seed info).
  const imported = await importSeedBundle(app, await frozenBundle())
  replaceTowerStore(imported.store)
  ds = imported.store
  persistence = new SqlPersistence(app, { evidenceDir })
  setTowerPersistence(persistence)
})

afterAll(async () => {
  resetTowerState()
  await rm(evidenceDir, { recursive: true, force: true })
  await app?.destroy()
  await owner?.destroy()
})

describe('round trip: commit -> load = memory', () => {
  it('stores the changes of the ingestion (every store change kind) and loads them back', async () => {
    // inventory.set: a live inventory of P-01 that drops a zone that findings use (it stays known) and adds one.
    const current = structuredClone(ds.inventory.get('P-01')!.data)
    const dropped = current.zones.find(z => ds.findings.some(f => f.zoneId === z.zoneId))!
    const added = { ...structuredClone(dropped), zoneId: 'Z-P01-NEW', name: 'Zona nueva ñandú 🚧' }
    const inventory = { ...current, name: 'Punto ñandú 🚧 "uno"', zonesVersion: current.zonesVersion + 1, zones: [...current.zones.filter(z => z.zoneId !== dropped.zoneId), added] }
    expect(ds.setInventory(inventory, 'live', SEED_NOW)).toBe(true)
    // finding.added (live) at the end of daylight saving time in Chile: 02:30Z and 03:30Z are both 23:30 local on 3 April.
    const before = liveFinding('P-01', '2027-04-04T02:30:00.000Z')
    expect(ds.addFinding(before)).toBe(true)
    const after = liveFinding('P-01', '2027-04-04T03:30:00.000Z')
    const afterEventId = randomUUID()
    expect(ds.addFinding(after, afterEventId)).toBe(true)
    // finding.closed, evidence.record (announce, manifest, fetch with render), finding.evidence (stored file).
    // The path of the episode goes with the close (ADR 0034): fractions of the frame, never an id of a person.
    const path = [{ at: '2027-04-04T03:30:00.000Z', x: 0.1, y: 0.2 }, { at: '2027-04-04T03:31:07.000Z', x: 0.9, y: 0.8 }]
    expect(ds.closeFinding(after.id, '2027-04-04T03:31:07.123Z', path)).toBe(true)
    ds.announceEvidence(after.id, ['thumbnail', 'clip'])
    const jpeg = Buffer.from('fake jpeg for the persistence test')
    const expected = { sha256: 'a'.repeat(64), bytes: jpeg.byteLength, source: 'manifest' as const }
    expect(ds.expectEvidence(after.id, 'thumbnail', expected)).toBe(true)
    expect(ds.expectEvidence(after.id, 'clip', { sha256: 'b'.repeat(64), bytes: 500_000_000, source: 'fetch', durationMs: 120_000, render: { boxes: [{ label: 'Equipo móvil', kind: 'vehicle', bbox: [0, 0, 1, 1] }], frame: { width: 640, height: 360 } } })).toBe(true)
    const file = join(evidenceDir, `${after.id}-thumbnail.jpg`)
    await writeFile(file, jpeg)
    ds.markEvidenceStored(ds.findingsById.get(after.id) as StoredFinding, 'thumbnail', file, iso(SEED_NOW), expected)
    // bucket.upsert at the DST change, outage.added and outage.closed, health.added, sample.upsert.
    expect(ds.mergeObservations({ pointId: 'P-01', zoneId: 'Z-P01-NEW', periodStart: '2027-04-04T02:55:00.000Z', periodEnd: '2027-04-04T03:05:00.000Z', condition: 'night', observations: 12, compliant: 9, noHelmet: 2, noVest: 1, dataGap: true }, { source: 'live', nowMs: SEED_NOW })).toBe('merged')
    // The anonymous occupancy grid of a period (ADR 0034) is a JSON column of the period and comes back as a grid.
    const occupancy = { cameraId: 'P-01-PAN-1', cols: 3, rows: 2, frame: { width: 1280, height: 720 }, cells: [0, 1, 2, 3, 4, 5] }
    expect(ds.mergeObservations({ pointId: 'P-01', zoneId: 'Z-P01-NEW', periodStart: new Date(SEED_NOW - 600_000).toISOString(), periodEnd: new Date(SEED_NOW - 300_000).toISOString(), condition: 'normal', observations: 5, compliant: 5, noHelmet: 0, noVest: 0, dataGap: false, occupancy }, { source: 'live', nowMs: SEED_NOW })).toBe('merged')
    const outage: NewOutage = { pointId: 'P-02', start: iso(SEED_NOW - 600_000), end: null, cause: 'link', note: NASTY, source: 'derived' }
    expect(ds.addOutage(outage)).toBe(true)
    expect(ds.closeOutage(outage as StoredOutage, iso(SEED_NOW - 60_000))).toBe(true)
    // health.added as `applyHealth` writes it: the log, the presence of the component and the camera.
    const down = { component: 'camera' as const, cameraId: 'P-01-PTZ-2', status: 'down' as const, reason: 'video_loss' as const, observedAt: iso(SEED_NOW - 30_000) }
    ds.addHealth({ ...down, pointId: 'P-01', source: 'live' }, randomUUID())
    ds.setPresenceHealth('P-01', 'camera:P-01-PTZ-2', down)
    ds.setCameraOnline('P-01', 'P-01-PTZ-2', false)
    ds.addSample('P-05', { at: '2027-04-04T03:00:00.000Z', noData: true, reason: `Sin dato: ${NASTY}`, batterySocPct: null, solarW: null, loadW: null, linkType: 'satellite', linkLatencyMs: null, edgeTempC: null, inferenceFps: null, camerasOnline: 0, linkTxKb: null, storageUsedPct: null, cpuPct: null, gpuPct: null, framesVideo: null, framesAnalyzed: null, inferenceMs: null })
    // known-user.noted with injection-shaped text, snapshot.stored, snapshot.receipt, snapshot.schedule (ephemeral).
    ds.noteUser({ sub: `o'brien;--%_`, name: NASTY, initials: `O'` }, ['viewer', `r'1`], iso(SEED_NOW))
    const snapshot = join(evidenceDir, 'snapshots', 'P-01-PAN-1.jpg')
    await writeFile(snapshot, jpeg)
    ds.setSnapshot('P-01-PAN-1', snapshot, iso(SEED_NOW - 5_000))
    ds.addSnapshotReceipt('P-01-PAN-1', SEED_NOW - 5_000)
    ds.setSnapshotSchedule({ sinceMs: SEED_NOW - 3_600_000, periodMs: 300_000 })
    const kinds = new Set((await commitJournal()).map(c => c.kind))
    expect([...kinds].sort()).toEqual(['bucket.upsert', 'evidence.record', 'finding.added', 'finding.closed', 'finding.evidence', 'health.added', 'inventory.set', 'known-user.noted', 'outage.added', 'outage.closed', 'sample.upsert', 'snapshot.receipt', 'snapshot.schedule', 'snapshot.stored'])
    // The CloudEvent id of a live finding is stored (`event_id`); a finding without one keeps NULL.
    const eventIds = await owner.selectFrom('tower.finding').select(['finding_id', 'event_id']).where('finding_id', 'in', [before.id, after.id]).execute()
    expect(Object.fromEntries(eventIds.map(r => [String(r.finding_id).toLowerCase(), r.event_id === null ? null : String(r.event_id).toLowerCase()]))).toEqual({ [before.id]: null, [after.id]: afterEventId })

    const loaded = await expectWorld()
    // The dropped zone stays a row, marked as no longer in the inventory, and comes back as a known older zone.
    const zone = await owner.selectFrom('tower.zone').select(['in_inventory']).where('zone_id', '=', dropped.zoneId).executeTakeFirstOrThrow()
    expect(zone.in_inventory).toBe(false)
    expect(loaded.store.zonesById.has(dropped.zoneId)).toBe(true)
    // The local date of both findings is the local day of their capture (America/Santiago), across the DST change.
    const days = await owner.selectFrom('tower.finding').select(['finding_id', 'local_date', 'captured_at']).where('finding_id', 'in', [before.id, after.id]).execute()
    for (const row of days) expect(row.local_date.toISOString().slice(0, 10)).toBe(localDateOf(row.captured_at.getTime()))
    expect(days.map(d => d.local_date.toISOString().slice(0, 10))).toEqual(['2027-04-03', '2027-04-03'])
    expect(loaded.store.findingsById.get(after.id)?.capturedAt).toBe('2027-04-04T03:30:00.000Z')
    expect(loaded.store.findingsById.get(after.id)?.path).toEqual(path)
    expect(loaded.store.findingsById.get(before.id)?.path).toBeUndefined()
    expect(loaded.store.occupancyOf('P-01', SEED_NOW - 3_600_000, SEED_NOW)).toMatchObject({ cameraId: 'P-01-PAN-1', cells: [0, 1, 2, 3, 4, 5], periods: 1 })
  })

  it('stores the user actions of the real handlers and the machine changes, and loads them back', async () => {
    const pending = seedFindingId({ pointId: 'P-01', review: 'pending' })
    const other = seedFindingId({ pointId: 'P-02', review: 'pending' })
    // A note at the maximum length (1000 UTF-16 units), with non-ASCII text and an emoji at the end.
    const longNote = `${NASTY} ${'ñ'.repeat(1000)}`.slice(0, 998) + '🚧'
    expect(longNote.length).toBe(1000)
    await call(USERS.admin, 'POST', fill('/api/tower/findings/:id/decision', { id: pending }), { decision: 'escalate', escalatedTo: 'HSS BHP · Jefe de área', note: longNote })
    await call(USERS.admin, 'POST', fill('/api/tower/findings/:id/notes', { id: other }), { note: NASTY })
    await call(USERS.admin, 'POST', fill('/api/tower/findings/:id/preserve', { id: other }), { reason: 'legal_request' })
    await call(USERS.admin, 'POST', fill('/api/tower/findings/:id/export', { id: other }), { reason: `Investigación ${NASTY}` })
    await call(USERS.analyst, 'POST', '/api/tower/incidents', { pointId: 'P-01', component: 'link', description: `Corte del enlace. ${NASTY}` })
    await call(USERS.admin, 'PUT', fill('/api/tower/users/:sub/scope', { sub: 'analista' }), { pointScope: ['P-02', 'P-01'] })
    const zone = { name: 'Berma Norte ñ', kind: 'monitoring', polygon: [[-40, 20], [-10, 22], [-8, -5], [-38, -6]], activeEventTypeIds: ['no_helmet', 'no_vest'], schedule: 'always' }
    await call(USERS.admin, 'PUT', '/api/tower/zones/Z-P02-BER', zone)
    const version = await call(USERS.admin, 'POST', '/api/tower/zones/publish', { pointId: 'P-02', reason: `Publicación ${NASTY}` }) as { version: number }
    await call(USERS.admin, 'PUT', '/api/tower/zones/Z-P02-BER', { ...zone, name: 'Berma Sur' })
    await call(USERS.admin, 'POST', '/api/tower/zones/discard', { pointId: 'P-02' })
    await call(USERS.admin, 'PUT', '/api/tower/zones/Z-P02-CRU', { ...zone, name: 'Cruce ñ 🚧'.replace('🚧', '') })
    await call(USERS.admin, 'PUT', '/api/tower/event-rules', { id: 'no_helmet', severity: 'critical', minConfidence: 0.72, active: true })
    await call(USERS.admin, 'POST', '/api/tower/event-rules', { label: 'Uso de celular ñ', severity: 'non_critical', rule: `Persona usa celular "x" ;-- 100% _a_` })
    await call(USERS.admin, 'PUT', '/api/tower/report-schedules', { type: 'daily', time: '06:30', language: 'es', recipients: ['role:hss_bhp', 'role:control_tower'], publishToSharePoint: true, active: true })
    await call(USERS.admin, 'POST', '/api/tower/reports/generate', { type: 'weekly' })
    // Machine changes inside an edge message: an automatic incident (with its health key), its resolution, a zone delivery.
    const auto: Incident = { ...(towerState().incidents[0] as Incident), id: nextIncidentId(ds), component: 'camera', componentLabel: 'Cámara', title: 'Cámara sin video', note: 'Automático', assignee: null }
    applyMachineChange(ds, { kind: 'incident.added', incident: auto, healthKey: 'camera:P-01-PTZ-2' })
    ds.setHealthIncident('P-01', 'camera:P-01-PTZ-2', auto.id)
    const open: Incident = { ...auto, id: nextIncidentId(ds), status: 'open' }
    applyMachineChange(ds, { kind: 'incident.added', incident: open, healthKey: 'camera:P-01-PTZ-3' })
    ds.setHealthIncident('P-01', 'camera:P-01-PTZ-3', open.id)
    applyMachineChange(ds, { kind: 'incident.updated', incidentId: auto.id, status: 'resolved', resolvedAt: iso(SEED_NOW) })
    ds.setHealthIncident('P-01', 'camera:P-01-PTZ-2', null)
    applyMachineChange(ds, { kind: 'zone.delivery', pointId: 'P-02', version: version.version, versionStatus: 'delivered', delivery: 'delivered' })
    await commitJournal()

    const loaded = await expectWorld()
    expect(loaded.state.reviews.get(pending)?.note).toBe(longNote)
    expect(loaded.state.audit.some(a => a.action === 'evidence_export' && a.target?.exportId)).toBe(true)
    // The export register row goes with its audit entry; the open automatic incident comes back in the presence.
    expect(await countOf('tower.evidence_export')).toBe(1)
    expect(loaded.store.presence.get('P-01')?.incidents.get('camera:P-01-PTZ-3')).toBe(open.id)
  })

  it('loads a stored evidence file that is missing on disk as "not stored"', async () => {
    const [finding] = await owner.selectFrom('tower.finding_evidence').select(['finding_id', 'stored_path']).where('stored_path', 'is not', null).execute()
    expect(finding).toBeDefined()
    const id = finding!.finding_id.toLowerCase()
    const loaded = await loadTower(app, { nowMs: SEED_NOW, evidenceDir, fileExists: async () => false })
    expect(loaded.report.missingFiles).toBe(2)
    expect(loaded.store.evidence.get(id)?.stored).toEqual({})
    expect(loaded.store.evidence.get(id)?.announced).toEqual(new Set(['thumbnail', 'clip']))
    expect(loaded.store.snapshots.size).toBe(0)
  })
})

describe('releases of the edge (ADR 0028)', () => {
  it('stores a published release and its progress, loads them back, and keeps the sequence of the point', async () => {
    useTestReleaseCatalog()
    try {
      const first = await call(USERS.admin, 'POST', '/api/tower/releases/publish', releaseBody(['P-01', 'P-02'], { reason: `Versión ${NASTY}` })) as ReleasesResponse
      const p01 = first.items.find(p => p.pointId === 'P-01')!.latest!
      expect(p01).toMatchObject({ sequence: 1, status: 'pending_delivery' })
      // Progress inside an edge message (machine change), committed with the journal.
      applyMachineChange(ds, { kind: 'release.progress', releaseId: p01.releaseId, pointId: 'P-01', status: 'in_progress', phase: 'downloading', progressPct: 37.5, errorCode: null, at: iso(SEED_NOW) })
      await commitJournal()
      const second = await call(USERS.admin, 'POST', '/api/tower/releases/publish', releaseBody(['P-01'])) as ReleasesResponse
      const next = second.items.find(p => p.pointId === 'P-01')!.latest!
      expect(next.sequence).toBe(2)
      applyMachineChange(ds, { kind: 'release.progress', releaseId: next.releaseId, pointId: 'P-01', status: 'rolled_back', phase: 'rolled_back', progressPct: null, errorCode: 'health_check_failed', at: iso(SEED_NOW + 1000) })
      await commitJournal()

      const loaded = await expectWorld()
      expect(loaded.state.releases.get('P-01')?.map(r => [r.sequence, r.status, r.phase, r.progressPct, r.errorCode])).toEqual([[2, 'rolled_back', 'rolled_back', null, 'health_check_failed'], [1, 'in_progress', 'downloading', 37.5, null]])
      expect(loaded.state.releases.get('P-01')?.[1]?.reason).toBe(`Versión ${NASTY}`)
      expect(await persistence.storedSequence({ kind: 'release', pointId: 'P-01' })).toBe(2)
      expect(await persistence.storedSequence({ kind: 'release', pointId: 'P-03' })).toBe(0)

      // The same release again is a retried commit (no-op); another release with a used sequence is a conflict.
      const stored = towerState().releases.get('P-01')![0]!
      await persistence.commit([{ kind: 'release.published', release: structuredClone(stored) as typeof stored }])
      await expect(persistence.commit([{ kind: 'release.published', release: { ...structuredClone(stored), releaseId: randomUUID() } as typeof stored }])).rejects.toBeInstanceOf(TowerWriteConflictError)
      await expect(persistence.commit([{ kind: 'release.published', release: { ...structuredClone(stored), softwareVersion: 'otra' } as typeof stored }])).rejects.toBeInstanceOf(TowerWriteConflictError)
      const rows = await owner.selectFrom('tower.edge_release').select(['point_id', 'sequence', 'status']).orderBy('point_id').orderBy('sequence').execute()
      expect(rows).toEqual([
        { point_id: 'P-01', sequence: 1, status: 'in_progress' },
        { point_id: 'P-01', sequence: 2, status: 'rolled_back' },
        { point_id: 'P-02', sequence: 1, status: 'pending_delivery' },
      ])
    }
    finally {
      clearTestReleaseCatalog()
    }
  })

  it('refuses a status, a phase or an error code outside the contract (CHECK constraints)', async () => {
    const row = await owner.selectFrom('tower.edge_release').select(['release_id']).where('point_id', '=', 'P-02').executeTakeFirstOrThrow()
    for (const set of [{ status: 'done' }, { phase: 'sleeping' }, { error_code: 'oops' }, { progress_pct: 101 }] as const) {
      await expect(app.updateTable('tower.edge_release').set(set).where('release_id', '=', row.release_id).execute()).rejects.toBeDefined()
    }
  })
})

describe('idempotency (ADR 0025 section 3.5)', () => {
  it('writes each row once when the same ingest changes commit twice', async () => {
    const f = liveFinding('P-03', iso(SEED_NOW - 120_000))
    expect(ds.addFinding(f)).toBe(true)
    ds.announceEvidence(f.id, ['thumbnail'])
    // A period after the end of the seed history (the seed has every hour before it), less than 2 h before "now".
    const start = SEED_NOW + 10 * 60_000
    const obs = { pointId: 'P-03', zoneId: ds.currentZones('P-03')[0]!.id, periodStart: iso(start), periodEnd: iso(start + 300_000), condition: 'normal' as const, observations: 10, compliant: 8, noHelmet: 1, noVest: 1, dataGap: false }
    expect(ds.mergeObservations(obs, { source: 'live', nowMs: SEED_NOW })).toBe('merged')
    const eventId = randomUUID()
    const degraded = { component: 'link' as const, cameraId: null, status: 'degraded' as const, reason: 'link_degraded' as const, observedAt: iso(SEED_NOW - 10_000) }
    ds.addHealth({ ...degraded, pointId: 'P-03', source: 'live' }, eventId)
    ds.setPresenceHealth('P-03', 'link:', degraded)
    // After the newest seed sample (the store keeps the samples in time order).
    const sample = { at: iso(SEED_NOW + 70_000), noData: false, batterySocPct: 80, solarW: 10, loadW: 5, linkType: 'lte', linkLatencyMs: 40, edgeTempC: 40, inferenceFps: 15, camerasOnline: 4, linkTxKb: 1, storageUsedPct: 2, cpuPct: 37.5, gpuPct: 62, framesVideo: 900, framesAnalyzed: 290, inferenceMs: 83.4 }
    ds.addSample('P-03', sample)
    const changes = ds.drainChanges()
    await persistence.commit(changes)
    await persistence.commit(changes)
    const findingRows = () => owner.selectFrom('tower.finding').select('code').where('finding_id', '=', f.id).execute()
    const healthRows = () => owner.selectFrom('tower.health_event').select('health_id').where('event_id', '=', eventId).execute()
    expect(await findingRows()).toHaveLength(1)
    expect(await owner.selectFrom('tower.finding_evidence').select('kind').where('finding_id', '=', f.id).execute()).toHaveLength(1)
    expect(await healthRows()).toHaveLength(1)

    // A live period replaced within the window updates its row; a second sample of the same minute replaces the first.
    expect(ds.mergeObservations({ ...obs, observations: 20, compliant: 18 }, { source: 'live', nowMs: SEED_NOW })).toBe('replaced')
    ds.addSample('P-03', { ...sample, at: iso(SEED_NOW + 79_000), batterySocPct: 79 })
    // The same health event again (a redelivered message after a restart): one row.
    const again = changes.filter(c => c.kind === 'health.added')
    await persistence.commit([...ds.drainChanges(), ...again])
    const period = await owner.selectFrom('tower.observation_period').select(['observations', 'compliant']).where('zone_id', '=', obs.zoneId).where('period_start', '=', atParam(iso(start))).execute()
    expect(period).toEqual([{ observations: 20, compliant: 18 }])
    const minute = await owner.selectFrom('tower.telemetry_sample').select(['battery_soc_pct', 'at']).where('point_id', '=', 'P-03').where('minute_start', '=', atParam(iso(Math.floor((SEED_NOW + 70_000) / 60_000) * 60_000))).execute()
    expect(minute).toHaveLength(1)
    expect(minute[0]!.battery_soc_pct).toBe(79)
    expect(await healthRows()).toHaveLength(1)
    expect(await findingRows()).toHaveLength(1)
    await expectWorld()
  })
})

describe('atomicity', () => {
  it('writes no row of a batch whose last change violates a constraint', async () => {
    const id = seedFindingId({ pointId: 'P-02', review: 'pending', severity: 'critical' })
    const reviewsBefore = await countOf('tower.finding_review')
    const auditBefore = await countOf('tower.audit_entry')
    const broken: TowerChange[] = [
      { kind: 'review.set', findingId: id, review: { status: 'confirmed', decidedAt: iso(SEED_NOW), decidedBy: { sub: 'admin', name: 'Ana Admin', initials: 'AA' }, reason: null, note: null, escalatedTo: null } },
      { kind: 'trace.added', findingId: id, entry: { step: 'decided', label: 'Confirmado', at: iso(SEED_NOW), actor: { kind: 'user', sub: 'admin', name: 'Ana Admin', initials: 'AA' } } },
      // `action` is nvarchar(40): 60 characters break the statement.
      { kind: 'audit.added', entry: { id: randomUUID(), at: iso(SEED_NOW), action: 'a'.repeat(60), user: { sub: 'admin', name: 'Ana Admin', initials: 'AA' }, role: 'admin', target: { kind: 'finding', id }, reason: null, result: 'ok' } },
    ]
    await expect(persistence.commit(broken)).rejects.toBeTruthy()
    expect(await countOf('tower.finding_review')).toBe(reviewsBefore)
    expect(await countOf('tower.audit_entry')).toBe(auditBefore)
    expect(await owner.selectFrom('tower.finding_trace').select('trace_id').where('finding_id', '=', id).where('step', '=', 'decided').execute()).toEqual([])
  })

  it('rolls back on an abort: before the start and while the statements run', async () => {
    const receipts = (n: number): TowerChange[] => Array.from({ length: n }, (_, i) => ({ kind: 'snapshot.receipt', cameraId: 'P-09-PAN-1', at: iso(SEED_NOW - 86_400_000 + i * 1000) }))
    const before = await countOf('tower.snapshot_receipt')
    const early = new AbortController()
    early.abort()
    await expect(persistence.commit(receipts(10), { signal: early.signal })).rejects.toBeInstanceOf(CommitAbortedError)
    const late = new AbortController()
    const pending = persistence.commit(receipts(3000), { signal: late.signal })
    setTimeout(() => late.abort(), 0)
    await expect(pending).rejects.toBeInstanceOf(CommitAbortedError)
    expect(await countOf('tower.snapshot_receipt')).toBe(before)
    // The pool still works: no transaction was left open on its connections.
    await persistence.commit(receipts(1))
    expect(await countOf('tower.snapshot_receipt')).toBe(before + 1)
    ds.addSnapshotReceipt('P-09-PAN-1', SEED_NOW - 86_400_000)
    ds.drainChanges()
    await expectWorld()
  })
})

describe('insert-only audit through the port', () => {
  it('no writer updates or deletes audit_entry or evidence_export', async () => {
    const source = await readFile(fileURLToPath(new URL('../persistence/sql/writers.ts', import.meta.url)), 'utf8')
    expect(source).not.toMatch(/(updateTable|deleteFrom)\(\s*'tower\.(audit_entry|evidence_export)'/)
    expect(source).toMatch(/writeRows\(ctx, 'tower\.audit_entry', \['audit_id'\], [^\n]*'insert-missing'\)/)
    // The export register is compared, then inserted when missing (`writeExports`): never updated.
    expect(source).toMatch(/ctx\.db\.insertInto\('tower\.evidence_export'\)/)
  })

  it('never rewrites an audit entry, and a repeated refused request writes once', async () => {
    const entry = { id: randomUUID(), at: iso(SEED_NOW), action: 'evidence_view', user: { sub: 'admin', name: 'Ana Admin', initials: 'AA' }, role: 'admin', target: { kind: 'finding', id: 'x' }, reason: null, result: 'ok' as const }
    await persistence.commit([{ kind: 'audit.added', entry }])
    await persistence.commit([{ kind: 'audit.added', entry: { ...entry, reason: 'otro motivo', result: 'denied' } }])
    const rows = await owner.selectFrom('tower.audit_entry').select(['reason', 'result']).where('audit_id', '=', entry.id).execute()
    expect(rows).toEqual([{ reason: null, result: 'ok' }])

    // `audit()` keeps one refused entry per user, action and minute: the second call does not commit.
    const req = new IncomingMessage(new Socket())
    req.method = 'GET'
    req.url = '/api/tower/findings/x/evidence/image'
    req.headers = { host: 'localhost' }
    const event = createEvent(req, new ServerResponse(req))
    const before = await countOf('tower.audit_entry')
    await audit(event, authFor(USERS.viewer), 'evidence_view_image', { kind: 'finding', id: 'x' }, null, 'denied')
    await audit(event, authFor(USERS.viewer), 'evidence_view_image', { kind: 'finding', id: 'x' }, null, 'denied')
    expect(await countOf('tower.audit_entry')).toBe(before + 1)
    expect(towerState().audit.filter(a => a.action === 'evidence_view_image' && a.user.sub === USERS.viewer.sub)).toHaveLength(1)
  })
})

describe('counters (data model 9.3)', () => {
  it('never moves a counter backward, and a load continues every sequence', async () => {
    const year = 2026
    await persistence.commit([{ kind: 'export.sequence', year, last: 9 }])
    await persistence.commit([{ kind: 'export.sequence', year, last: 3 }])
    const counter = async (name: string, scopeYear: number) => Number((await owner.selectFrom('tower.counter').select('last_value').where('name', '=', name).where('scope_year', '=', scopeYear).executeTakeFirstOrThrow()).last_value)
    expect(await counter('export', year)).toBe(9)
    // A repeated finding with a lower code (a redelivery) changes neither the row nor the counter.
    const findingCounter = await counter('finding', 0)
    const first = ds.findings[0]!
    await persistence.commit([{ kind: 'finding.added', finding: { ...first, code: 'H-00001' } as StoredFinding, eventId: null }])
    expect(await counter('finding', 0)).toBe(findingCounter)

    const loaded = await loadTower(app, { nowMs: SEED_NOW, evidenceDir })
    expect(loaded.state.exportSequence).toEqual({ year, last: 9 })
    expect(loaded.store.nextCode()).toBe(`H-${String(findingCounter + 1).padStart(5, '0')}`)
    expect(ds.nextCode()).toBe(`H-${String(findingCounter + 1).padStart(5, '0')}`)
    expect(loaded.state.incidentSequence).toBe(await counter('incident', 0))
    expect(loaded.state.incidentSequence).toBeGreaterThanOrEqual(Math.max(...towerState().incidents.map(i => Number(i.id.slice(4)))))
  })
})

// Last: a new import rewrites the seed rows of the known users, so the memory and the database differ after it.
describe('seed import again', () => {
  it('imports the seed again without a duplicate or an error (every writer is idempotent)', async () => {
    const before = { audit: await countOf('tower.audit_entry'), findings: await countOf('tower.finding'), health: await countOf('tower.health_event'), reviews: await countOf('tower.finding_review') }
    await importSeedBundle(app, await frozenBundle())
    expect({ audit: await countOf('tower.audit_entry'), findings: await countOf('tower.finding'), health: await countOf('tower.health_event'), reviews: await countOf('tower.finding_review') }).toEqual(before)
  })
})

// Recovery rules of the SQL persistence against the real test database `gchub_test` (ADR 0025), with the app login for
// every commit and load (the owner login only alters rows on purpose). Covered:
// - the seed import is ONE transaction: a failure in the middle leaves no seed row; a partial import of the old code
//   (seed rows without `seed_import`) is detected, and the startup stops on it;
// - the evidence file of a preserved finding older than the load window is never deleted by the startup clean-up;
// - the user audit after a load is the ring of a running process (views never push out configuration changes);
// - an export id or a zone version with other content is a write conflict, the same row again is a no-op, and a
//   commit that reached the database but failed for the client never makes the next number fail;
// - rows of the tables without a decoder before (scopes, zone delivery, snapshots, receipts, counters) are decoded,
//   and a refused counter falls back to the highest id in its table.
// Run by `make test-db` (vitest.db.config.ts). One world for the whole file, in order.
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Kysely } from 'kysely'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { dbFault, setDbFault } from '~~/server/database/health'
import type { Database } from '~~/server/database/schema'
import { appDb, migrateToLatest, ownerDb, resetData } from '~~/server/database/tests/helpers'
import { createHandlerApp, fill, request } from '~~/server/tests/harness'
import type { TestFetch } from '~~/server/tests/harness'
import { EVIDENCE_FILE, reconcileDecision, reconcileEvidenceDir } from '../edge/evidence'
import { evidenceFilesInUse, liveFilesInUse } from '../edge/live'
import type { TowerChange, TowerPersistence } from '../persistence/port'
import { setTowerPersistence } from '../persistence/port'
import { setTowerReadinessGate } from '../persistence/readiness'
import { loadTower, swapLoadedTower } from '../persistence/sql/load'
import { auditDecoder, PENDING_REVIEW } from '../persistence/sql/rows'
import { importSeedBundle, seedImported, seedPartiallyImported } from '../persistence/sql/seed-import'
import { SqlPersistence } from '../persistence/sql/sql-persistence'
import { TowerWriteConflictError } from '../persistence/sql/writers'
import { startTowerStartup } from '../persistence/startup'
import { applySeedBundle } from '../store/seed'
import type { TowerStore, StoredFinding } from '../store/store'
import { TowerStore as Store, replaceTowerStore } from '../store/store'
import type { AuditEntry } from '../utils/tower-data'
import { applyStateChange, AUDIT_MAX, nextIncidentId } from '../utils/tower-data'
import { publishedZones } from '../utils/tower-config'
import { USERS } from './handlers.cases'
import { SEED_NOW, seedFindingId } from './seed-data'
import { frozenBundle, resetTowerState, resetTowerStore } from './state'

const API_DIR = fileURLToPath(new URL('../api', import.meta.url))
const DAY_MS = 86_400_000
const iso = (ms: number) => new Date(ms).toISOString()
const ADMIN = { sub: 'admin', name: 'Ana Admin', initials: 'AA' }

let owner: Kysely<Database>
let app: Kysely<Database>
let fetch: TestFetch
let ds: TowerStore
let persistence: SqlPersistence
let evidenceDir: string

type SeedTable = 'tower.point' | 'tower.finding' | 'tower.observation_period' | 'tower.audit_entry' | 'tower.telemetry_sample' | 'tower.seed_import' | 'tower.evidence_export' | 'tower.zone_version'
const countOf = async (table: SeedTable) => Number((await owner.selectFrom(table).select(eb => eb.fn.countAll<number>().as('n')).executeTakeFirstOrThrow()).n)
const seedRows = async () => Object.fromEntries(await Promise.all((['tower.point', 'tower.finding', 'tower.observation_period', 'tower.audit_entry', 'tower.telemetry_sample', 'tower.seed_import'] as const).map(async t => [t, await countOf(t)] as const)))

/** One line of measurements on stdout (the console is muted). */
function measure(data: Record<string, unknown>): void {
  process.stdout.write(`${JSON.stringify({ type: 'seed_import_measure', ...data })}\n`)
}

/** The ring of a process that saw every entry, oldest first (`applyStateChange`): newest first. */
function ringOf(entries: readonly AuditEntry[]): AuditEntry[] {
  const target = { audit: [] as AuditEntry[] } as unknown as Parameters<typeof applyStateChange>[0]
  for (const entry of entries) applyStateChange(target, { kind: 'audit.added', entry })
  return target.audit
}

beforeAll(async () => {
  vi.spyOn(console, 'info').mockImplementation(() => undefined)
  owner = ownerDb()
  app = appDb()
  await migrateToLatest(owner)
  await resetData(owner)
  evidenceDir = await mkdtemp(join(tmpdir(), 'gchub-recovery-evidence-'))
  await mkdir(join(evidenceDir, 'snapshots'))
  fetch = (await createHandlerApp(API_DIR)).fetch
  resetTowerState()
  await resetTowerStore()
})

afterAll(async () => {
  resetTowerState()
  setTowerReadinessGate(null)
  setDbFault(null)
  await rm(evidenceDir, { recursive: true, force: true })
  await app?.destroy()
  await owner?.destroy()
})

describe('seed import: one transaction', () => {
  it('leaves no seed row when the import fails in the middle', async () => {
    const bundle = await frozenBundle()
    let chunks = 0
    const failing = importSeedBundle(app, bundle, {
      afterChunk: () => {
        // Several chunks are written in the transaction, then the import fails.
        if (++chunks === 3) throw new Error('web stopped in the middle of the import')
      },
    })
    await expect(failing).rejects.toThrow('web stopped in the middle of the import')
    expect(chunks).toBe(3)
    expect(await seedRows()).toEqual({ 'tower.point': 0, 'tower.finding': 0, 'tower.observation_period': 0, 'tower.audit_entry': 0, 'tower.telemetry_sample': 0, 'tower.seed_import': 0 })
    expect(await seedImported(app)).toBe(false)
    expect(await seedPartiallyImported(app)).toBe(false)
  })

  it('detects a partial import of the old code (seed rows, no seed_import row), and the startup stops on it', async () => {
    // The old import: one transaction per chunk; the process died after the first one.
    let first = true
    await applySeedBundle(new Store(), await frozenBundle(), async (chunk) => {
      if (!first) return
      first = false
      await new SqlPersistence(app, { origin: 'seed' }).commit(chunk)
    })
    expect(await countOf('tower.point')).toBeGreaterThan(0)
    expect(await seedImported(app)).toBe(false)
    expect(await seedPartiallyImported(app)).toBe(true)

    const startup = startTowerStartup({ database: () => app, seed: { dir: '/nonexistent-seed', waitMs: 10 }, evidenceDir: null, install: () => undefined })
    try {
      expect(await startup.ready).toBe(false)
      expect(startup.phase()).toBe('seed_partial')
      expect(dbFault()).toBe('seed_import_partial')
    }
    finally {
      startup.stop()
      setTowerReadinessGate(null)
      setDbFault(null)
    }
    await resetData(owner)
  })

  it('imports the whole bundle in one transaction, with seed_import (measured)', async () => {
    const bundle = await frozenBundle()
    const started = performance.now()
    const imported = await importSeedBundle(app, bundle)
    const seconds = Math.round(performance.now() - started) / 1000
    const rows = await seedRows()
    measure({ seconds, changes: imported.changes, transactions: imported.commits, records: Object.values(bundle.counts).reduce((n, c) => n + c.loaded, 0), rows })
    expect(imported.commits).toBe(1)
    expect(rows['tower.seed_import']).toBe(1)
    expect(rows['tower.finding']).toBe(imported.store.findings.length)
    expect(await seedPartiallyImported(app)).toBe(true)
    expect(await seedImported(app)).toBe(true)
    replaceTowerStore(imported.store)
    ds = imported.store
    persistence = new SqlPersistence(app, { evidenceDir })
    setTowerPersistence(persistence)
  })
})

describe('startup clean-up of the evidence folder (DAT-05)', () => {
  it('keeps the file of a preserved finding older than the load window, and of any finding a row references', async () => {
    const base = structuredClone(ds.findings.find(f => f.pointId === 'P-01' && f.publishedAt !== null)!) as StoredFinding
    const old = (code: string, ageDays: number): StoredFinding => {
      const capturedAt = iso(SEED_NOW - ageDays * DAY_MS)
      return { ...base, id: randomUUID(), code, capturedAt, detectedAt: capturedAt, publishedAt: capturedAt, review: { ...PENDING_REVIEW }, preserved: false, preservation: null, closedAt: null }
    }
    const preserved = old('H-90001', 90)
    const plain = old('H-90002', 120)
    const jpeg = Buffer.from('fake jpeg of an old finding')
    const fileOf = (f: StoredFinding) => join(evidenceDir, `${f.id}.thumbnail.jpg`)
    const record = (f: StoredFinding): TowerChange => ({ kind: 'evidence.record', findingId: f.id, announced: ['thumbnail'], expected: { thumbnail: { sha256: 'a'.repeat(64), bytes: jpeg.byteLength, source: 'manifest' } }, stored: { thumbnail: { file: fileOf(f), at: f.capturedAt } } })
    await persistence.commit([
      { kind: 'finding.added', finding: preserved, eventId: null },
      { kind: 'finding.added', finding: plain, eventId: null },
      record(preserved),
      record(plain),
      { kind: 'preserved.added', findingId: preserved.id, reason: 'legal_request', at: iso(SEED_NOW - 89 * DAY_MS), by: ADMIN },
    ])
    await writeFile(fileOf(preserved), jpeg)
    await writeFile(fileOf(plain), jpeg)
    const orphan = join(evidenceDir, `${randomUUID()}.clip.mp4`)
    await writeFile(orphan, jpeg)

    const loaded = await loadTower(app, { nowMs: SEED_NOW, evidenceDir })
    expect(loaded.store.findingsById.has(preserved.id)).toBe(false)
    // The rule before this fix: only the memory -> the file of the preserved finding was an orphan.
    expect(reconcileDecision(`${preserved.id}.thumbnail.jpg`, fileOf(preserved), EVIDENCE_FILE, liveFilesInUse(loaded.store))).toBe('orphan')

    const inUse = await evidenceFilesInUse(loaded.store)
    expect(inUse?.has(fileOf(preserved))).toBe(true)
    const result = await reconcileEvidenceDir(evidenceDir, inUse)
    expect(result.removedOrphans).toBe(1)
    expect(existsSync(fileOf(preserved))).toBe(true)
    expect(existsSync(fileOf(plain))).toBe(true)
    expect(existsSync(orphan)).toBe(false)
    // The row keeps its path, and the file is still there for the next load.
    const stored = await owner.selectFrom('tower.finding_evidence').select('stored_path').where('finding_id', '=', preserved.id).executeTakeFirstOrThrow()
    expect(stored.stored_path).toBe(`${preserved.id}.thumbnail.jpg`)
  })
})

describe('user audit after a load', () => {
  it('keeps older configuration changes when more than AUDIT_MAX evidence views follow them, as the ring does', async () => {
    const entry = (i: number, action: string, result: 'ok' | 'denied' = 'ok'): AuditEntry => ({ id: randomUUID(), at: iso(SEED_NOW - 3 * DAY_MS + i * 1000), action, user: ADMIN, role: 'admin', target: { kind: 'point', id: 'P-01' }, reason: null, result })
    const changes = [entry(0, 'zone_publish'), entry(1, 'event_rule_update'), entry(2, 'scope_change')]
    const denied = [entry(3, 'report_download', 'denied'), entry(70, 'report_download', 'denied')]
    const views = Array.from({ length: AUDIT_MAX + 150 }, (_, i) => entry(200 + i, i % 3 ? 'evidence_view_image' : 'evidence_request'))
    for (const batch of [changes, denied, ...Array.from({ length: Math.ceil(views.length / 1000) }, (_, i) => views.slice(i * 1000, i * 1000 + 1000))]) {
      await persistence.commit(batch.map(e => ({ kind: 'audit.added', entry: e })))
    }
    const loaded = await loadTower(app, { nowMs: SEED_NOW, evidenceDir })
    expect(loaded.state.audit).toHaveLength(AUDIT_MAX)
    for (const change of changes) expect(loaded.state.audit.map(a => a.id)).toContain(change.id)
    // The same entries as the ring of a process that saw every stored entry, in the same order.
    const rows = await owner.selectFrom('tower.audit_entry').selectAll().where('source', '=', 'user').orderBy('audit_seq').execute()
    const history = rows.map(r => auditDecoder.parse(r).entry)
    expect(loaded.state.audit).toEqual(ringOf(history))
    expect(loaded.report.invalid).toEqual({})
  })
})

describe('numbered rows: conflict, retry and recovery', () => {
  it('refuses an export id with other content, and writes the same export again as a no-op', async () => {
    const findingId = seedFindingId({ pointId: 'P-02', review: 'pending' })
    const exportEntry = (verificationCode: string, id = randomUUID()): AuditEntry => ({ id, at: iso(SEED_NOW), action: 'evidence_export', user: ADMIN, role: 'admin', target: { kind: 'finding', id: findingId, exportId: 'EXP-2025-000777', verificationCode }, reason: 'Investigación de prueba.', result: 'ok' })
    const first = exportEntry('K7Q2-M9TX-4B')
    await persistence.commit([{ kind: 'audit.added', entry: first }])
    await persistence.commit([{ kind: 'audit.added', entry: first }])
    const before = { exports: await countOf('tower.evidence_export'), audit: await countOf('tower.audit_entry') }
    await expect(persistence.commit([{ kind: 'audit.added', entry: exportEntry('ZZZZ-ZZZZ-ZZ') }])).rejects.toBeInstanceOf(TowerWriteConflictError)
    await expect(persistence.commit([{ kind: 'audit.added', entry: exportEntry('K7Q2-M9TX-4B') }])).rejects.toBeInstanceOf(TowerWriteConflictError)
    expect({ exports: await countOf('tower.evidence_export'), audit: await countOf('tower.audit_entry') }).toEqual(before)
    const row = await owner.selectFrom('tower.evidence_export').select(['verification_code', 'audit_id']).where('export_id', '=', 'EXP-2025-000777').executeTakeFirstOrThrow()
    expect({ code: row.verification_code, audit: row.audit_id.toLowerCase() }).toEqual({ code: 'K7Q2-M9TX-4B', audit: first.id })
  })

  it('refuses a zone version with other content, and writes the same version again as a no-op', async () => {
    const zones = publishedZones(ds, 'P-03')
    expect(zones.length).toBeGreaterThan(0)
    const change = (name: string, publishedAt = iso(SEED_NOW)): TowerChange => ({
      kind: 'zones.published',
      pointId: 'P-03',
      version: { version: 90, pointId: 'P-03', publishedAt, by: ADMIN, reason: 'Publicación de prueba.', status: 'delivered', changes: ['Cambia una zona'] },
      zones: zones.map((z, i) => (i === 0 ? { ...z, name } : z)),
      delivery: 'delivered',
      baseline: null,
      droppedVersions: [],
    })
    await persistence.commit([change('Zona A')])
    await persistence.commit([change('Zona A')])
    const before = await countOf('tower.zone_version')
    await expect(persistence.commit([change('Zona B')])).rejects.toBeInstanceOf(TowerWriteConflictError)
    await expect(persistence.commit([change('Zona A', iso(SEED_NOW + 1000))])).rejects.toBeInstanceOf(TowerWriteConflictError)
    expect(await countOf('tower.zone_version')).toBe(before)
    expect(await persistence.storedSequence({ kind: 'zone-version', pointId: 'P-03' })).toBe(90)
  })

  it('gives the next export id and zone version after commits that reached the database but failed for the client', async () => {
    let lose = false
    const numbered = (changes: readonly TowerChange[]) => changes.some(c => c.kind === 'export.sequence' || c.kind === 'zones.published')
    const lossy: TowerPersistence = {
      commit: async (changes, options) => {
        await persistence.commit(changes, options)
        if (lose && numbered(changes)) {
          lose = false
          throw new Error('connection_lost_after_commit')
        }
      },
      storedSequence: (sequence, options) => persistence.storedSequence(sequence, options),
      referencedFiles: options => persistence.referencedFiles(options),
    }
    setTowerPersistence(lossy)
    try {
      const findingId = seedFindingId({ pointId: 'P-01', review: 'pending' })
      const exportFinding = () => request(fetch, { as: USERS.admin, method: 'POST', path: fill('/api/tower/findings/:id/export', { id: findingId }), body: { reason: 'Investigación de prueba.' } })
      expect((await exportFinding()).status).toBe(200)
      lose = true
      expect((await exportFinding()).status).toBe(500)
      const retry = await exportFinding()
      expect(retry.status).toBe(200)
      const year = new Date(SEED_NOW).getUTCFullYear()
      const sequences = (await owner.selectFrom('tower.evidence_export').select('sequence').where('local_year', '=', year).orderBy('sequence').execute()).map(r => r.sequence)
      expect(sequences).toEqual([1, 2, 3])
      expect((retry.json as { exportId: string }).exportId).toBe(`EXP-${year}-000003`)

      const ZONE = { name: 'Berma Norte', kind: 'monitoring', polygon: [[-40, 20], [-10, 22], [-8, -5], [-38, -6]], activeEventTypeIds: ['no_helmet'], schedule: 'always' }
      expect((await request(fetch, { as: USERS.admin, method: 'PUT', path: '/api/tower/zones/Z-P02-BER', body: ZONE })).status).toBe(200)
      const publish = () => request(fetch, { as: USERS.admin, method: 'POST', path: '/api/tower/zones/publish', body: { pointId: 'P-02', reason: 'Publicación de prueba.' } })
      lose = true
      expect((await publish()).status).toBe(500)
      const again = await publish()
      expect(again.status).toBe(200)
      const versions = (await owner.selectFrom('tower.zone_version').select('version').where('point_id', '=', 'P-02').orderBy('version').execute()).map(r => r.version)
      expect(versions).toEqual([2, 3, 4])
      expect((again.json as { publishedVersion: number }).publishedVersion).toBe(4)
    }
    finally {
      setTowerPersistence(persistence)
    }
  })
})

// Last: it alters rows with the owner login.
describe('rows of every table pass a decoder', () => {
  it('skips and counts refused rows, and falls back to the highest id when a counter row is refused', async () => {
    const at = iso(SEED_NOW - 3_600_000)
    await owner.insertInto('tower.user_scope').values({ sub: 'u-bad', source: 'live', all_points: false, updated_at: at }).execute()
    await owner.insertInto('tower.user_scope_point').values({ sub: 'u-bad', source: 'live', point_id: 'P-01' }).execute()
    await owner.insertInto('tower.point_zone_state').values({ point_id: 'P-09', delivery: 'bogus', updated_at: at, source: 'user' }).execute()
    await owner.insertInto('tower.camera_snapshot').values({ camera_id: 'NOT-A-CAMERA', stored_path: 'snapshots/BAD.jpg', captured_at: at, source: 'live' }).execute()
    await owner.insertInto('tower.snapshot_receipt').values({ camera_id: 'bad-cam', received_at: at, source: 'live' }).execute()
    await owner.updateTable('tower.counter').set({ last_value: '1152921504606846976' }).where('name', '=', 'incident').execute()
    await owner.updateTable('tower.counter').set({ last_value: -1 }).where('name', '=', 'finding').execute()
    await owner.insertInto('tower.counter').values({ name: 'bogus', scope_year: 0, last_value: 1 }).execute()

    const loaded = await loadTower(app, { nowMs: SEED_NOW, evidenceDir })
    expect(loaded.report.invalid).toEqual({ user_scope: 1, user_scope_point: 1, point_zone_state: 1, camera_snapshot: 1, snapshot_receipt: 1, counter: 3 })
    expect(loaded.state.scopes.has('u-bad')).toBe(false)
    expect(loaded.state.zones?.delivery.has('P-09') ?? false).toBe(false)
    expect(loaded.store.snapshots.has('NOT-A-CAMERA')).toBe(false)

    // The counters fall back to the highest id that the tables hold.
    const incidentIds = (await owner.selectFrom('tower.incident').select('incident_id').execute()).map(r => Number(/^INC-(\d+)$/.exec(r.incident_id)?.[1] ?? 0))
    const topIncident = Math.max(...incidentIds)
    expect(loaded.state.incidentSequence).toBe(topIncident)
    const codes = (await owner.selectFrom('tower.finding').select('code').execute()).map(r => Number(/^H-(\d+)$/.exec(r.code)?.[1] ?? 0))
    expect(loaded.store.nextCode()).toBe(`H-${String(Math.max(...codes) + 1).padStart(5, '0')}`)
    resetTowerState()
    swapLoadedTower(loaded)
    expect(nextIncidentId(loaded.store)).toBe(`INC-${String(topIncident + 1).padStart(4, '0')}`)
  })
})

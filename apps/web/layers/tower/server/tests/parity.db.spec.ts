// PARITY (ADR 0025 section 11.4, the main persistence test), against the real test database `gchub_test`:
// frozen seed `fixtures/seed` -> `applySeedBundle` into store A, its journal committed through `SqlPersistence` (app
// login) -> `loadTower` into store B -> A and B are equal on every durable collection, and the views give the same
// answer from A and from B. Run by `make test-db` (vitest.db.config.ts).
import type { Kysely } from 'kysely'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { Database } from '~~/server/database/schema'
import { appDb, migrateToLatest, ownerDb, resetData } from '~~/server/database/tests/helpers'
import { findingsQuerySchema, summaryQuerySchema } from '../../shared/tower'
import { complianceQuerySchema } from '../../shared/tower-compliance'
import { auditQuerySchema } from '../../shared/tower-config'
import { loadTower, swapLoadedTower } from '../persistence/sql/load'
import { importSeedBundle, seedImported } from '../persistence/sql/seed-import'
import type { SeedImportOutcome } from '../persistence/sql/seed-import'
import type { TowerLoaded } from '../persistence/sql/load'
import type { TowerStore } from '../store/store'
import { setTowerClock } from '../store/store'
import { compliance } from '../utils/tower-compliance'
import { auditPage } from '../utils/tower-config'
import { emptyDurableState } from '../persistence/durable-state'
import { nextIncidentId } from '../utils/tower-data'
import { kpis, monthOf } from '../utils/tower-kpis'
import { allIncidents, findingsPage, summary } from '../utils/tower-views'
import { SEED_NOW } from './seed-data'
import { canonical, expectSameState, expectSameStore } from './store-compare'
import { frozenBundle, resetTowerState } from './state'

let owner: Kysely<Database>
let app: Kysely<Database>
let imported: SeedImportOutcome
let loaded: TowerLoaded
const timings = { importMs: 0, loadMs: 0 }

/** One line of measurements on stdout (the console is muted: the store logs every import step). */
function report(data: Record<string, unknown>): void {
  process.stdout.write(`${JSON.stringify({ type: 'parity_measure', ...data })}\n`)
}

beforeAll(async () => {
  vi.spyOn(console, 'info').mockImplementation(() => undefined)
  owner = ownerDb()
  app = appDb()
  await migrateToLatest(owner)
  await resetData(owner)
  setTowerClock(() => SEED_NOW)
  resetTowerState()
  const bundle = await frozenBundle()
  let started = performance.now()
  imported = await importSeedBundle(app, bundle)
  timings.importMs = Math.round(performance.now() - started)
  started = performance.now()
  loaded = await loadTower(app, { nowMs: SEED_NOW })
  timings.loadMs = Math.round(performance.now() - started)
})

afterAll(async () => {
  resetTowerState()
  setTowerClock(null)
  await app?.destroy()
  await owner?.destroy()
})

describe('parity of the frozen seed: memory -> SQL Server -> memory', () => {
  it('imports the seed once with the app login, and records the bundle last', async () => {
    expect(await seedImported(app)).toBe(true)
    const row = await owner.selectFrom('tower.seed_import').selectAll().executeTakeFirstOrThrow()
    expect(row.seed_now.toISOString()).toBe(new Date(SEED_NOW).toISOString())
    const counts = await Promise.all((['tower.point', 'tower.zone', 'tower.camera', 'tower.finding', 'tower.finding_review', 'tower.finding_preservation', 'tower.observation_period', 'tower.outage', 'tower.health_event', 'tower.telemetry_sample', 'tower.incident', 'tower.maintenance', 'tower.audit_entry', 'tower.app_user', 'tower.user_scope'] as const)
      .map(async table => [table, Number((await owner.selectFrom(table).select(eb => eb.fn.countAll<number>().as('n')).executeTakeFirstOrThrow()).n)] as const))
    const rows = Object.fromEntries(counts)
    report({ ...timings, changes: imported.changes, transactions: imported.commits, rows, loaded: loaded.report.loaded, invalid: loaded.report.invalid })
    expect(rows['tower.finding']).toBe(imported.store.findings.length)
    expect(rows['tower.audit_entry']).toBe(imported.store.seedAudit.length)
    expect(rows['tower.point']).toBe(imported.store.inventory.size)
  })

  it('loads without an invalid row, a missing file or a journaled change', () => {
    expect(loaded.report.invalid).toEqual({})
    expect(loaded.report.missingFiles).toBe(0)
    expect(loaded.store.pendingChanges).toBe(0)
  })

  it('gives a store B equal to the store A on every durable collection', () => {
    expectSameStore(imported.store, loaded.store)
  })

  it('gives the durable user state of a new process (the seed has no user state)', () => {
    expectSameState(emptyDurableState(), loaded.state, imported.store.incidents.map(i => i.id))
  })

  it('continues the sequences after the load: next finding code and next incident id', () => {
    const codeA = imported.store.nextCode()
    const codeB = loaded.store.nextCode()
    expect(codeB).toBe(codeA)
    resetTowerState()
    const incidentA = nextIncidentId(imported.store)
    swapLoadedTower(loaded)
    const incidentB = nextIncidentId(loaded.store)
    expect(incidentB).toBe(incidentA)
  })

  it('gives the same views from A and from B (findings, summary, compliance, KPIs, incidents, audit)', () => {
    // Known difference, not compared: the energy and edge tiles of the summary read the newest raw telemetry
    // (`latestTelemetry`), which is ephemeral (data model 5.4). After a load they show no telemetry until the next
    // telemetry message of each edge. Every other part of the summary is compared.
    const telemetryTiles = new Set(['energy', 'edge'])
    const summaryOf = (ds: TowerStore) => {
      const s = summary(ds, summaryQuerySchema.parse({ period: '30d' }), 'all')
      return { ...s, health: s.health.filter(h => !telemetryTiles.has(h.component)) }
    }
    const views = (ds: TowerStore) => canonical({
      findings: findingsPage(ds, findingsQuerySchema.parse({ pageSize: '100' }), 'all'),
      pending: findingsPage(ds, findingsQuerySchema.parse({ review: 'pending', pointIds: 'P-01,P-02', pageSize: '100' }), 'all'),
      summary: summaryOf(ds),
      compliance: compliance(ds, complianceQuerySchema.parse({}), 'all'),
      kpis: kpis(ds, monthOf(SEED_NOW)),
      incidents: allIncidents(ds),
      audit: auditPage(ds, auditQuerySchema.parse({ pageSize: '100' })),
      auditDenied: auditPage(ds, auditQuerySchema.parse({ result: 'denied', page: '2' })),
    })
    resetTowerState()
    const fromA = views(imported.store)
    swapLoadedTower(loaded)
    const fromB = views(loaded.store)
    for (const key of Object.keys(fromA as Record<string, unknown>)) {
      expect((fromB as Record<string, unknown>)[key], `view ${key}`).toEqual((fromA as Record<string, unknown>)[key])
    }
  })
})

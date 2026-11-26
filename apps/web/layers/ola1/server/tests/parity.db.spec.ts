// PARITY (ADR 0025 section 11.4, the main persistence test), against the real test database `gchub_test`:
// frozen seed `fixtures/seed` -> `applySeedBundle` into store A, its journal committed through `SqlPersistence` (app
// login) -> `loadOla1` into store B -> A and B are equal on every durable collection, and the views give the same
// answer from A and from B. Run by `make test-db` (vitest.db.config.ts).
import type { Kysely } from 'kysely'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { Database } from '~~/server/database/schema'
import { appDb, migrateToLatest, ownerDb, resetData } from '~~/server/database/tests/helpers'
import { findingsQuerySchema, summaryQuerySchema } from '../../shared/ola1'
import { complianceQuerySchema } from '../../shared/ola1-compliance'
import { auditQuerySchema } from '../../shared/ola1-config'
import { loadOla1, swapLoadedOla1 } from '../persistence/sql/load'
import { importSeedBundle, seedImported } from '../persistence/sql/seed-import'
import type { SeedImportOutcome } from '../persistence/sql/seed-import'
import type { Ola1Loaded } from '../persistence/sql/load'
import type { Ola1Store } from '../store/store'
import { setOla1Clock } from '../store/store'
import { compliance } from '../utils/ola1-compliance'
import { auditPage } from '../utils/ola1-config'
import { emptyDurableState } from '../persistence/durable-state'
import { nextIncidentId } from '../utils/ola1-data'
import { kpis, monthOf } from '../utils/ola1-kpis'
import { allIncidents, findingsPage, summary } from '../utils/ola1-views'
import { SEED_NOW } from './seed-data'
import { canonical, expectSameState, expectSameStore } from './store-compare'
import { frozenBundle, resetOla1State } from './state'

let owner: Kysely<Database>
let app: Kysely<Database>
let imported: SeedImportOutcome
let loaded: Ola1Loaded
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
  setOla1Clock(() => SEED_NOW)
  resetOla1State()
  const bundle = await frozenBundle()
  let started = performance.now()
  imported = await importSeedBundle(app, bundle)
  timings.importMs = Math.round(performance.now() - started)
  started = performance.now()
  loaded = await loadOla1(app, { nowMs: SEED_NOW })
  timings.loadMs = Math.round(performance.now() - started)
})

afterAll(async () => {
  resetOla1State()
  setOla1Clock(null)
  await app?.destroy()
  await owner?.destroy()
})

describe('parity of the frozen seed: memory -> SQL Server -> memory', () => {
  it('imports the seed once with the app login, and records the bundle last', async () => {
    expect(await seedImported(app)).toBe(true)
    const row = await owner.selectFrom('ola1.seed_import').selectAll().executeTakeFirstOrThrow()
    expect(row.seed_now.toISOString()).toBe(new Date(SEED_NOW).toISOString())
    const counts = await Promise.all((['ola1.point', 'ola1.zone', 'ola1.camera', 'ola1.finding', 'ola1.finding_review', 'ola1.finding_preservation', 'ola1.observation_period', 'ola1.outage', 'ola1.health_event', 'ola1.telemetry_sample', 'ola1.incident', 'ola1.maintenance', 'ola1.audit_entry', 'ola1.app_user', 'ola1.user_scope'] as const)
      .map(async table => [table, Number((await owner.selectFrom(table).select(eb => eb.fn.countAll<number>().as('n')).executeTakeFirstOrThrow()).n)] as const))
    const rows = Object.fromEntries(counts)
    report({ ...timings, changes: imported.changes, transactions: imported.commits, rows, loaded: loaded.report.loaded, invalid: loaded.report.invalid })
    expect(rows['ola1.finding']).toBe(imported.store.findings.length)
    expect(rows['ola1.audit_entry']).toBe(imported.store.seedAudit.length)
    expect(rows['ola1.point']).toBe(imported.store.inventory.size)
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
    resetOla1State()
    const incidentA = nextIncidentId(imported.store)
    swapLoadedOla1(loaded)
    const incidentB = nextIncidentId(loaded.store)
    expect(incidentB).toBe(incidentA)
  })

  it('gives the same views from A and from B (findings, summary, compliance, KPIs, incidents, audit)', () => {
    // Known difference, not compared: the energy and edge tiles of the summary read the newest raw telemetry
    // (`latestTelemetry`), which is ephemeral (data model 5.4). After a load they show no telemetry until the next
    // telemetry message of each edge. Every other part of the summary is compared.
    const telemetryTiles = new Set(['energy', 'edge'])
    const summaryOf = (ds: Ola1Store) => {
      const s = summary(ds, summaryQuerySchema.parse({ period: '30d' }), 'all')
      return { ...s, health: s.health.filter(h => !telemetryTiles.has(h.component)) }
    }
    const views = (ds: Ola1Store) => canonical({
      findings: findingsPage(ds, findingsQuerySchema.parse({ pageSize: '100' }), 'all'),
      pending: findingsPage(ds, findingsQuerySchema.parse({ review: 'pending', pointIds: 'P-01,P-02', pageSize: '100' }), 'all'),
      summary: summaryOf(ds),
      compliance: compliance(ds, complianceQuerySchema.parse({}), 'all'),
      kpis: kpis(ds, monthOf(SEED_NOW)),
      incidents: allIncidents(ds),
      audit: auditPage(ds, auditQuerySchema.parse({ pageSize: '100' })),
      auditDenied: auditPage(ds, auditQuerySchema.parse({ result: 'denied', page: '2' })),
    })
    resetOla1State()
    const fromA = views(imported.store)
    swapLoadedOla1(loaded)
    const fromB = views(loaded.store)
    for (const key of Object.keys(fromA as Record<string, unknown>)) {
      expect((fromB as Record<string, unknown>)[key], `view ${key}`).toEqual((fromA as Record<string, unknown>)[key])
    }
  })
})

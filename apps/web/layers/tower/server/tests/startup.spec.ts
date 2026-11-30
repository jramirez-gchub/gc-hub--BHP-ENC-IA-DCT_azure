// Startup of the control tower data with a database (persistence/startup.ts, ADR 0025 sections 9 and 10), with doubles for
// every database step: the schema check, the seed import and the load. The real steps have their own database specs
// (parity.db.spec.ts, persistence-sql.db.spec.ts, server/database/tests). Covered here:
// - a schema mismatch keeps the data closed (health fault, 503) and retries until the migration appears;
// - a database error at startup is retried, and logs a code, never a message;
// - the seed is imported once; a later bundle on disk is ignored with one log line; a database with a seed import that
//   stopped half way (old code) stops the startup with a fault and a line that says to run `make reset`;
// - the import and the load run alone in the ingest chain (no ingest step runs at the same time);
// - the reload of the ingestion after a database failure is the load of the startup.
import { rm } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { buildTopic } from '@gchub/edge-contract'
import type { Kysely } from 'kysely'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { dbFault, setDbFault } from '~~/server/database/health'
import type { Database } from '~~/server/database/schema'
import type { SchemaCheck } from '~~/server/database/schema-version'
import { EXPECTED_MIGRATION } from '~~/server/database/schema-version'
import { createHandlerApp, request } from '~~/server/tests/harness'
import type { TestFetch } from '~~/server/tests/harness'
import { testRuntimeConfig } from '~~/server/tests/runtime-config'
import { emptyDurableState } from '../persistence/durable-state'
import { enqueueIngest, ingestIdle, ingestStopped, resetIngestPolicy } from '../persistence/journal'
import type { TowerPersistence } from '../persistence/port'
import { setTowerPersistence } from '../persistence/port'
import { towerReadinessGate, setTowerReadinessGate } from '../persistence/readiness'
import type { TowerLoaded } from '../persistence/sql/load'
import type { SeedImportOutcome } from '../persistence/sql/seed-import'
import { SqlPersistence } from '../persistence/sql/sql-persistence'
import type { TowerStartup, TowerStartupOptions } from '../persistence/startup'
import { startTowerStartup, startupBackoff } from '../persistence/startup'
import { applySeedBundle, bundleKey } from '../store/seed'
import { towerStore, TowerStore as Store, setTowerClock } from '../store/store'
import type { AuditEntry } from '../utils/tower-data'
import { commitChanges, towerState } from '../utils/tower-data'
import { edgeEvent, enableSimMode, fakeBroker, findingData, startTestIngestion } from './edge-helpers'
import { USERS } from './handlers.cases'
import { SEED_DIR, SEED_NOW } from './seed-data'
import { frozenBundle, resetTowerState } from './state'

const API_DIR = fileURLToPath(new URL('../api', import.meta.url))
/** Never used: every step that would read it is a double. */
const fakeDb = {} as Kysely<Database>
const configuredDatabase = { host: 'mssql.test.invalid', port: 1433, name: 'gchub', user: 'gchub_app', password: 'not-a-secret-test-value', caFile: '' }
const savedDatabase = { ...testRuntimeConfig.database }
const savedEdge = { ...testRuntimeConfig.tower.edge }

let fetch: TestFetch
let startup: TowerStartup | undefined

/** Every backoff wait of the startup waits here until the test lets it end. */
function manualSleep() {
  const waits: (() => void)[] = []
  const delays: number[] = []
  return {
    delays,
    sleep: (ms: number) => new Promise<void>((resolve) => {
      delays.push(ms)
      waits.push(resolve)
    }),
    next: async () => {
      await vi.waitFor(() => expect(waits.length).toBeGreaterThan(0))
      waits.shift()!()
    },
  }
}

/** What a load from the database gives: here a store built from the frozen seed, and no user state. */
async function loadedSeed(): Promise<TowerLoaded> {
  const store = new Store()
  await applySeedBundle(store, await frozenBundle())
  store.drainChanges()
  return { store, state: emptyDurableState(), report: { loaded: { finding: store.findings.length }, invalid: {}, missingFiles: 0, durationMs: 1 } }
}

const ok: SchemaCheck = { ok: true, migration: EXPECTED_MIGRATION }
const lines = (action: string) => vi.mocked(console.info).mock.calls.map(c => String(c[0])).filter(l => l.includes(`"action":"${action}"`))

function start(options: Partial<TowerStartupOptions>): TowerStartup {
  startup = startTowerStartup({ database: () => fakeDb, seed: null, evidenceDir: null, checkSchema: async () => ok, load: loadedSeed, install: () => undefined, isSeedPartial: async () => false, ...options })
  return startup
}

beforeAll(async () => {
  vi.spyOn(console, 'info').mockImplementation(() => undefined)
  fetch = (await createHandlerApp(API_DIR)).fetch
})

afterAll(() => {
  Object.assign(testRuntimeConfig.database, savedDatabase)
})

beforeEach(() => {
  vi.mocked(console.info).mockClear()
  Object.assign(testRuntimeConfig.database, configuredDatabase)
  setTowerClock(() => SEED_NOW)
  resetTowerState()
})

afterEach(async () => {
  startup?.stop()
  startup = undefined
  setTowerReadinessGate(null)
  setDbFault(null)
  await ingestIdle()
  resetIngestPolicy()
  setTowerPersistence(null)
  Object.assign(testRuntimeConfig.tower.edge, savedEdge)
})

describe('schema version at startup', () => {
  it('keeps the data closed while the schema is not migrated (health error, 503), then loads when the migration appears', async () => {
    const clock = manualSleep()
    let schema: SchemaCheck = { ok: false, reason: 'not_migrated', expected: EXPECTED_MIGRATION, applied: null }
    const checkSchema = vi.fn(async () => schema)
    const load = vi.fn(loadedSeed)
    const install = vi.fn()
    start({ sleep: clock.sleep, checkSchema, load, install })
    await vi.waitFor(() => expect(startup!.phase()).toBe('schema_mismatch'))
    expect(dbFault()).toBe('schema_mismatch')
    expect(load).not.toHaveBeenCalled()
    expect(install).not.toHaveBeenCalled()
    // The gate answers at once during a fault: a request never waits for the backoff.
    const before = performance.now()
    expect(await towerReadinessGate()!.waitReady(5000)).toBe(false)
    expect(performance.now() - before).toBeLessThan(1000)
    const closed = await request(fetch, { as: USERS.viewer, path: '/api/tower/summary' })
    expect(closed.status).toBe(503)
    // Another check with the same result: one log line in all.
    await clock.next()
    await vi.waitFor(() => expect(checkSchema).toHaveBeenCalledTimes(2))
    // A database ahead of (or behind) this build is a mismatch too, with its own line.
    schema = { ok: false, reason: 'mismatch', expected: EXPECTED_MIGRATION, applied: '0002_future' }
    await clock.next()
    await vi.waitFor(() => expect(checkSchema).toHaveBeenCalledTimes(3))
    expect(lines('db_schema_mismatch').map(l => JSON.parse(l) as Record<string, unknown>)).toEqual([
      expect.objectContaining({ reason: 'not_migrated', expected: EXPECTED_MIGRATION, applied: null }),
      expect.objectContaining({ reason: 'mismatch', applied: '0002_future' }),
    ])
    // The migration job ends.
    schema = ok
    await clock.next()
    expect(await startup!.ready).toBe(true)
    expect(startup!.phase()).toBe('ready')
    expect(dbFault()).toBeNull()
    expect(clock.delays).toEqual([startupBackoff(0), startupBackoff(1), startupBackoff(2)])
    expect(clock.delays).toEqual([1000, 2000, 4000])
    expect(load).toHaveBeenCalledOnce()
    expect(install).toHaveBeenCalledOnce()
    expect(install.mock.calls[0]![0]).toBeInstanceOf(SqlPersistence)
    const open = await request(fetch, { as: USERS.viewer, path: '/api/tower/summary' })
    expect(open.status).toBe(200)
    expect(lines('db_schema_ok')).toHaveLength(1)
    expect(lines('tower_loaded')).toHaveLength(1)
  })

  it('caps the backoff at 30 s', () => {
    expect([0, 1, 2, 3, 4, 5, 6, 20].map(startupBackoff)).toEqual([1000, 2000, 4000, 8000, 16000, 30000, 30000, 30000])
  })

  it('retries a database error, and logs its class and code, never its message', async () => {
    const clock = manualSleep()
    let down = true
    const checkSchema = vi.fn(async () => {
      if (down) throw Object.assign(new Error('Failed to connect to mssql.test.invalid:1433 as gchub_app'), { code: 'ESOCKET', name: 'ConnectionError' })
      return ok
    })
    start({ sleep: clock.sleep, checkSchema })
    await vi.waitFor(() => expect(startup!.phase()).toBe('db_error'))
    expect(dbFault()).toBe('startup_failed')
    expect((await request(fetch, { as: USERS.viewer, path: '/api/tower/findings' })).status).toBe(503)
    const [line] = lines('db_startup_failed')
    expect(JSON.parse(line!)).toMatchObject({ phase: 'starting', error: 'ConnectionError', code: 'ESOCKET' })
    expect(line).not.toContain('mssql.test.invalid')
    expect(line).not.toContain('gchub_app')
    down = false
    await clock.next()
    expect(await startup!.ready).toBe(true)
    expect(dbFault()).toBeNull()
  })

  it('makes a request that comes during the load wait for it, up to its limit', async () => {
    let release!: () => void
    const held = new Promise<void>(resolve => (release = resolve))
    start({ load: async () => {
      await held
      return loadedSeed()
    } })
    await vi.waitFor(() => expect(startup!.phase()).toBe('loading'))
    expect(await startup!.waitReady(20)).toBe(false)
    const waiting = request(fetch, { as: USERS.viewer, path: '/api/tower/summary' })
    release()
    expect((await waiting).status).toBe(200)
  })

  it('opens no gate after a stop: the ingestion of a closing server never starts', async () => {
    const clock = manualSleep()
    start({ sleep: clock.sleep, checkSchema: async () => ({ ok: false, reason: 'not_migrated', expected: EXPECTED_MIGRATION, applied: null }) })
    await vi.waitFor(() => expect(startup!.phase()).toBe('schema_mismatch'))
    startup!.stop()
    expect(await startup!.ready).toBe(false)
    expect(startup!.phase()).toBe('stopped')
  })
})

describe('seed import (development)', () => {
  it('imports the seed once; a later startup ignores another bundle on disk with one line that says how to import again', async () => {
    const bundle = await frozenBundle()
    let imported = false
    const waitForBundle = vi.fn(async () => bundle)
    const importSeed = vi.fn(async (): Promise<SeedImportOutcome> => {
      imported = true
      const store = new Store()
      return { store, result: { manifest: bundle.manifest, counts: bundle.counts }, changes: 42, commits: 1 }
    })
    const seed = { dir: SEED_DIR, waitMs: 100 }
    const common = { seed, isSeedImported: async () => imported, waitForBundle, importSeed }
    expect(await start({ ...common }).ready).toBe(true)
    expect(importSeed).toHaveBeenCalledOnce()
    expect(JSON.parse(lines('seed_imported')[0]!)).toMatchObject({ changes: 42, transactions: 1, findings: bundle.counts.findings!.loaded })
    expect(lines('seed_bundle_ignored')).toEqual([])
    startup!.stop()

    // Restart with the same bundle on disk: no import, no line.
    expect(await start({ ...common, bundleOnDisk: async () => bundleKey(bundle.manifest) }).ready).toBe(true)
    startup!.stop()
    // Restart after the simulator wrote another bundle: still no import, one line.
    const other = bundleKey({ ...bundle.manifest, generatedAt: '2026-11-20T10:00:00Z' })
    expect(await start({ ...common, bundleOnDisk: async () => other }).ready).toBe(true)
    expect(importSeed).toHaveBeenCalledOnce()
    expect(waitForBundle).toHaveBeenCalledOnce()
    const ignored = lines('seed_bundle_ignored')
    expect(ignored).toHaveLength(1)
    expect(JSON.parse(ignored[0]!)).toMatchObject({ reason: 'already_imported' })
    expect(ignored[0]).toContain('make reset')
    expect(ignored[0]).not.toContain(SEED_DIR)
  })

  it('imports again after a failed import (it left nothing in the database), and loads only after the import', async () => {
    const clock = manualSleep()
    const bundle = await frozenBundle()
    const order: string[] = []
    let fails = 1
    const importSeed = vi.fn(async (): Promise<SeedImportOutcome> => {
      order.push('import')
      if (fails-- > 0) throw Object.assign(new Error('timeout'), { code: 'ETIMEOUT', name: 'RequestError' })
      return { store: new Store(), result: { manifest: bundle.manifest, counts: bundle.counts }, changes: 1, commits: 1 }
    })
    start({
      sleep: clock.sleep,
      seed: { dir: SEED_DIR, waitMs: 100 },
      isSeedImported: async () => false,
      waitForBundle: async () => bundle,
      importSeed,
      load: async () => {
        order.push('load')
        return loadedSeed()
      },
    })
    await vi.waitFor(() => expect(startup!.phase()).toBe('db_error'))
    expect(JSON.parse(lines('db_startup_failed')[0]!)).toMatchObject({ phase: 'seeding', code: 'ETIMEOUT' })
    await clock.next()
    expect(await startup!.ready).toBe(true)
    expect(order).toEqual(['import', 'import', 'load'])
  })

  it('stops for good on a seed import that stopped half way: no import, no load, a fault and one line with the fix', async () => {
    const clock = manualSleep()
    const waitForBundle = vi.fn()
    const importSeed = vi.fn()
    const load = vi.fn(loadedSeed)
    const install = vi.fn()
    start({ sleep: clock.sleep, seed: { dir: SEED_DIR, waitMs: 100 }, isSeedImported: async () => false, isSeedPartial: async () => true, waitForBundle, importSeed, load, install })
    expect(await startup!.ready).toBe(false)
    expect(startup!.phase()).toBe('seed_partial')
    expect(dbFault()).toBe('seed_import_partial')
    expect(await startup!.waitReady(5000)).toBe(false)
    expect((await request(fetch, { as: USERS.viewer, path: '/api/tower/summary' })).status).toBe(503)
    expect(waitForBundle).not.toHaveBeenCalled()
    expect(importSeed).not.toHaveBeenCalled()
    expect(load).not.toHaveBeenCalled()
    // No retry: the backoff never runs.
    expect(clock.delays).toEqual([])
    const [line, ...more] = lines('seed_import_partial')
    expect(more).toEqual([])
    expect(line).toContain('make reset')
    expect(line).not.toContain(SEED_DIR)
  })

  it('gives the import a signal that the stop of the server aborts', async () => {
    let signal: AbortSignal | undefined
    let release!: () => void
    const held = new Promise<void>(resolve => (release = resolve))
    const bundle = await frozenBundle()
    start({
      seed: { dir: SEED_DIR, waitMs: 100 },
      isSeedImported: async () => false,
      waitForBundle: async () => bundle,
      importSeed: async (_db, _bundle, options) => {
        signal = options.signal
        await held
        throw new Error('aborted')
      },
    })
    await vi.waitFor(() => expect(startup!.phase()).toBe('seeding'))
    expect(signal?.aborted).toBe(false)
    startup!.stop()
    expect(signal?.aborted).toBe(true)
    release()
    expect(await startup!.ready).toBe(false)
    // The attempt ends (its error is logged) and no other attempt follows.
    await vi.waitFor(() => expect(lines('db_startup_failed')).toHaveLength(1))
    expect(startup!.phase()).toBe('stopped')
  })

  it('never waits for a bundle without a seed folder (production): it only loads', async () => {
    const waitForBundle = vi.fn()
    const isSeedImported = vi.fn()
    expect(await start({ seed: null, waitForBundle, isSeedImported }).ready).toBe(true)
    expect(waitForBundle).not.toHaveBeenCalled()
    expect(isSeedImported).not.toHaveBeenCalled()
  })
})

describe('the startup and the ingest chain', () => {
  it('runs the load alone in the chain: a step queued during the load runs after the swap, on the loaded store', async () => {
    let release!: () => void
    const held = new Promise<void>(resolve => (release = resolve))
    const order: string[] = []
    let loaded: TowerLoaded | undefined
    start({ load: async () => {
      order.push('load:start')
      await held
      loaded = await loadedSeed()
      order.push('load:end')
      return loaded
    } })
    await vi.waitFor(() => expect(order).toEqual(['load:start']))
    const step = enqueueIngest(async () => towerStore(), (ds) => {
      order.push('step')
      return ds
    })
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(order).toEqual(['load:start'])
    release()
    const ds = await step
    expect(order).toEqual(['load:start', 'load:end', 'step'])
    expect(ds).toBe(loaded!.store)
  })

  it('never lets a reload cross a user action: the action applies once, and the load after it sees it', async () => {
    expect(await start({}).ready).toBe(true)
    const entry: AuditEntry = { id: 'a-t8-1', at: new Date(SEED_NOW).toISOString(), action: 'scope_change', user: { sub: 'admin', name: 'Ana Admin', initials: 'AA' }, role: 'admin', target: { kind: 'user', id: 'u-x' }, reason: null, result: 'ok' }
    // The database: the commit holds until the test releases it; then the row is there.
    let committed = false
    let releaseCommit!: () => void
    const held = new Promise<void>(resolve => (releaseCommit = resolve))
    setTowerPersistence({ commit: async () => {
      await held
      committed = true
    } })
    const order: string[] = []
    const reload = vi.fn(async (): Promise<TowerLoaded> => {
      order.push(`load:committed=${committed}`)
      const loaded = await loadedSeed()
      if (committed) loaded.state.audit = [entry]
      return loaded
    })
    const reloading = start({ load: reload })
    expect(await reloading.ready).toBe(true)
    reload.mockClear()
    order.length = 0
    const action = commitChanges([{ kind: 'audit.added', entry }])
    await new Promise(resolve => setTimeout(resolve, 10))
    // A reload of the ingestion comes while the commit runs: it waits for the action to apply.
    const reloaded = reloading.reload()
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(reload).not.toHaveBeenCalled()
    releaseCommit()
    await action
    await reloaded
    expect(order).toEqual(['load:committed=true'])
    expect(towerState().audit.filter(a => a.id === entry.id)).toHaveLength(1)
  })

  it('reloads from the database through the startup when the ingestion recovers from a database failure', async () => {
    setTowerClock(null)
    const evidenceDir = await enableSimMode()
    try {
      const stores: Store[] = []
      const load = vi.fn(async () => {
        const next = await loadedSeed()
        stores.push(next.store)
        return next
      })
      expect(await start({ load }).ready).toBe(true)
      const failing: TowerPersistence & { down: boolean } = {
        down: true,
        commit: async () => {
          if (failing.down) throw Object.assign(new Error('connection lost'), { code: 'ESOCKET' })
        },
      }
      setTowerPersistence(failing)
      const broker = fakeBroker()
      const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, Math.min(ms, 1)))
      const ingestion = await startTestIngestion(broker, {
        sleep,
        probeDatabase: async () => {
          if (failing.down) throw new Error('down')
        },
        reloadFromDatabase: startup!.reload,
      })
      try {
        broker.send(buildTopic('P-01', 'finding'), JSON.stringify(edgeEvent('finding', findingData())))
        await vi.waitFor(() => expect(ingestStopped()).not.toBeNull())
        // Applied in memory, not in the database: the reload removes it.
        expect(towerStore().findings.filter(f => f.source === 'live')).toHaveLength(1)
        failing.down = false
        await vi.waitFor(() => expect(ingestStopped()).toBeNull())
        await ingestion.recovered()
        expect(load).toHaveBeenCalledTimes(2)
        expect(towerStore()).toBe(stores[1])
        expect(lines('tower_reloaded')).toHaveLength(1)
        expect(broker.connections()).toBe(2)
      }
      finally {
        await ingestion.stop()
      }
    }
    finally {
      await rm(evidenceDir, { recursive: true, force: true })
    }
  })
})

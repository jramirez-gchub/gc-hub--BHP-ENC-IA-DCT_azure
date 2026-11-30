// Startup of the control tower data with SQL Server (ADR 0025 sections 9 and 10). One orchestrator per server process:
// the plugin `tower-store.ts` starts it, `towerData()` waits for its gate (readiness.ts), and `tower-edge.ts` starts the
// live ingestion only after it is ready. Without a database (the unit tests) it never runs: the seed loader keeps the
// history in memory (store/loader.ts). This folder is not scanned by Nitro: nothing here is an auto-import.
//
// States (`phase()`), in order:
//   starting         connects and compares the newest applied migration with the one of this build.
//   schema_mismatch  they differ (or the database is not migrated): no load, health `db: error`, data handlers 503,
//                    one log line; a new check after a backoff (1 s, doubling, at most 30 s). The migration job may
//                    still be running.
//   db_error         the database cannot be read (connection, login, a failed import or load): same as above.
//   seed_waiting     development only, no seed imported yet: waits for the complete bundle of the simulator.
//   seed_partial     development only: the database has seed rows and no `seed_import` row (an import of the old
//                    code that stopped half way). Health `db: error`, data handlers 503, one log line that says to run
//                    `make reset`. Terminal: the app never imports on top of it.
//   seeding          imports the seed ONCE (`importSeedBundle`, one transaction), in one exclusive step of the ingest
//                    chain. A failed import leaves nothing: the next attempt imports the bundle on disk from zero.
//   loading          `loadTower` then `swapLoadedTower`, in one exclusive step of the ingest chain.
//   ready            the gate opens; the ingestion may connect to the broker. Terminal.
//   stopped          the server stops. Terminal.
// A seed bundle on disk that differs from the imported one is ignored with one log line (`make reset` imports again).
// Production never imports a seed (`tower-guard.ts` refuses the seed folder, and the caller passes `seed: null`).
import type { Kysely } from 'kysely'
import { setDbFault } from '~~/server/database/health'
import type { DbFault } from '~~/server/database/health'
import type { Database } from '~~/server/database/schema'
import type { SchemaCheck } from '~~/server/database/schema-version'
import { checkSchemaVersion } from '~~/server/database/schema-version'
import { db, dbConfigured } from '~~/server/utils/db'
import { edgeConfig } from '../edge/config'
import { isProduction, seedStartDecision, sourceConfig } from '../store/config'
import type { SeedBundle } from '../store/seed'
import { bundleKey, readSeedManifest, waitForSeedBundle } from '../store/seed'
import type { TowerStore } from '../store/store'
import { towerNow } from '../store/store'
import { runIngestExclusive } from './journal'
import type { TowerPersistence } from './port'
import { setTowerPersistence } from './port'
import { setTowerReadinessGate } from './readiness'
import { withExclusiveState } from './state-lock'
import type { TowerLoaded } from './sql/load'
import { loadTower, swapLoadedTower } from './sql/load'
import type { SeedImportOutcome } from './sql/seed-import'
import { importSeedBundle, seedImported, seedPartiallyImported } from './sql/seed-import'
import { SqlPersistence } from './sql/sql-persistence'

export type TowerStartupPhase = 'starting' | 'schema_mismatch' | 'db_error' | 'seed_waiting' | 'seed_partial' | 'seeding' | 'loading' | 'ready' | 'stopped'

export interface TowerStartupOptions {
  /** The database of the app (the app login). Called once per attempt. */
  database: () => Kysely<Database>
  /** Development seed to import once. Null: no seed (production, or no seed folder). */
  seed: { dir: string, waitMs: number, retryMs?: number } | null
  /** Folder of the evidence and snapshot files. Null: every stored file loads as "not stored". */
  evidenceDir: string | null
  /** "Now" of a load. Default: the store clock. */
  now?: () => number
  /** Waits `ms`: the backoff of a retry and of the seed wait. Tests inject a fake. */
  sleep?: (ms: number) => Promise<void>
  // The functions of each step. The tests inject doubles; the defaults are the real ones.
  checkSchema?: (db: Kysely<Database>) => Promise<SchemaCheck>
  isSeedImported?: (db: Kysely<Database>) => Promise<boolean>
  /** True when the database holds a seed import that stopped half way (read only when no seed is imported). */
  isSeedPartial?: (db: Kysely<Database>) => Promise<boolean>
  waitForBundle?: (dir: string, options: { waitMs: number, retryMs?: number, sleep?: (ms: number) => Promise<void>, stopped: () => boolean }) => Promise<SeedBundle | null>
  importSeed?: (db: Kysely<Database>, bundle: SeedBundle, options: { evidenceDir: string | null, signal?: AbortSignal }) => Promise<SeedImportOutcome>
  load?: (db: Kysely<Database>, options: { nowMs: number, evidenceDir: string | null }) => Promise<TowerLoaded>
  swap?: (loaded: TowerLoaded) => void
  install?: (persistence: TowerPersistence) => void
  /** The key of the bundle on disk now (`bundleKey`), or null. Only read when a seed is already imported. */
  bundleOnDisk?: (dir: string) => Promise<string | null>
}

export interface TowerStartup {
  phase: () => TowerStartupPhase
  /** Resolves true when the data is loaded, false when the startup stopped first. Never rejects. */
  ready: Promise<boolean>
  /** The gate of `towerData()` (readiness.ts). */
  waitReady: (ms: number) => Promise<boolean>
  /**
   * Loads the store and the user state from the database again and swaps them in (the reload of the ingestion after a
   * failure of the database, `startEdgeIngestion({ reloadFromDatabase })`). It runs INSIDE a step of the ingest chain:
   * it never waits for the chain. Rejects when the database cannot be read (the chain stays stopped and retries).
   */
  reload: () => Promise<void>
  stop: () => void
}

/** Backoff of a new attempt: 1 s, doubling, at most 30 s. */
export function startupBackoff(attempt: number): number {
  return Math.min(1000 * 2 ** Math.min(attempt, 5), 30_000)
}

const realSleep = (ms: number) => new Promise<void>((resolve) => {
  setTimeout(resolve, ms).unref?.()
})

/** Structured log line of the startup. Only counts, durations, fixed codes and migration names: never a value or a path. */
function log(action: string, data: Record<string, unknown> = {}): void {
  console.info(JSON.stringify({ type: 'tower_startup', action, ...data, at: new Date().toISOString() }))
}

/** Class and code of an error, for the log: never its message (it may name the host or the login). */
function errorCode(error: unknown): { error: string, code?: string, number?: number } {
  const first: unknown = Array.isArray(error) ? error[0] : error instanceof AggregateError ? error.errors[0] : error
  if (!(first instanceof Error)) return { error: 'unknown' }
  const { code, number } = first as { code?: unknown, number?: unknown }
  return { error: first.name, ...(typeof code === 'string' ? { code } : {}), ...(typeof number === 'number' ? { number } : {}) }
}

const sum = (counts: Record<string, number>) => Object.values(counts).reduce((a, b) => a + b, 0)

async function defaultBundleOnDisk(dir: string): Promise<string | null> {
  const manifest = await readSeedManifest(dir)
  return manifest.ok ? bundleKey(manifest.manifest) : null
}

/** The key of the imported bundle (`tower.seed_import`, loaded into `store.seed`). */
function importedKey(store: TowerStore): string | null {
  const seed = store.seed
  if (!seed) return null
  return bundleKey({ generatedAt: new Date(seed.generatedAtMs).toISOString(), now: new Date(seed.nowMs).toISOString(), seed: seed.seed, windowDays: seed.windowDays })
}

/** Same key with both instants in the millisecond form (the manifest may have `...00Z`). */
const canonicalKey = (key: string) => key.split('|').map(part => (/^\d{4}-\d{2}-\d{2}T/.test(part) && !Number.isNaN(Date.parse(part)) ? new Date(part).toISOString() : part)).join('|')

/** Starts the startup sequence. It sets the readiness gate of the process at once (data handlers answer 503 until ready). */
export function startTowerStartup(options: TowerStartupOptions): TowerStartup {
  const sleep = options.sleep ?? realSleep
  const now = options.now ?? towerNow
  const checkSchema = options.checkSchema ?? (database => checkSchemaVersion(database))
  const isSeedImported = options.isSeedImported ?? seedImported
  const isSeedPartial = options.isSeedPartial ?? seedPartiallyImported
  const waitForBundle = options.waitForBundle ?? waitForSeedBundle
  const importSeed = options.importSeed ?? importSeedBundle
  const load = options.load ?? loadTower
  const swap = options.swap ?? swapLoadedTower
  const install = options.install ?? setTowerPersistence
  const bundleOnDisk = options.bundleOnDisk ?? defaultBundleOnDisk
  const { evidenceDir } = options

  let phase: TowerStartupPhase = 'starting'
  let stopped = false
  /** Aborts an import in progress when the server stops (it rolls back). */
  const stopping = new AbortController()
  /** Set when the startup must end without data (a partial seed import): no retry. */
  let halted = false
  let resolveReady!: (ready: boolean) => void
  const ready = new Promise<boolean>(resolve => (resolveReady = resolve))
  /** The fault that the last log line reported (one line per change, not per retry). */
  let reported: string | null = null

  const fault = (next: 'schema_mismatch' | 'db_error', dbFault: DbFault, data: Record<string, unknown>) => {
    phase = next
    setDbFault(dbFault)
    const key = `${next}|${JSON.stringify(data)}`
    if (reported === key) return
    reported = key
    log(next === 'schema_mismatch' ? 'db_schema_mismatch' : 'db_startup_failed', { ...data, retry: 'backoff' })
  }

  // Exclusive: a user action never commits between the read and the swap, nor applies after it (state-lock.ts).
  const loadAndSwap = (database: Kysely<Database>, action: string): Promise<TowerLoaded> => withExclusiveState(async () => {
    const loaded = await load(database, { nowMs: now(), evidenceDir })
    swap(loaded)
    const { report } = loaded
    log(action, { rows: sum(report.loaded), loaded: report.loaded, invalidRows: sum(report.invalid), missingFiles: report.missingFiles, durationMs: report.durationMs })
    return loaded
  })

  const attempt = async (): Promise<boolean> => {
    phase = 'starting'
    const database = options.database()
    const schema = await checkSchema(database)
    if (!schema.ok) {
      fault('schema_mismatch', 'schema_mismatch', { reason: schema.reason, expected: schema.expected, applied: schema.applied })
      return false
    }
    log('db_schema_ok', { migration: schema.migration })
    reported = null
    install(new SqlPersistence(database, { evidenceDir }))
    let imported = false
    if (options.seed && !(await isSeedImported(database))) {
      if (await isSeedPartial(database)) {
        // Seed rows of an import that stopped half way (old code, one transaction per chunk): never import on top.
        phase = 'seed_partial'
        setDbFault('seed_import_partial')
        halted = true
        log('seed_import_partial', { hint: 'the database holds a seed import that stopped half way: run make reset (it deletes the database volume) and start again' })
        return false
      }
      phase = 'seed_waiting'
      const seed = options.seed
      const bundle = await waitForBundle(seed.dir, { waitMs: seed.waitMs, retryMs: seed.retryMs, sleep, stopped: () => stopped })
      if (!bundle) return false
      phase = 'seeding'
      const started = performance.now()
      const outcome = await runIngestExclusive(() => importSeed(database, bundle, { evidenceDir, signal: stopping.signal }))
      imported = true
      log('seed_imported', {
        findings: outcome.result.counts.findings?.loaded ?? 0,
        invalidLines: Object.values(outcome.result.counts).reduce((n, c) => n + c.invalid, 0),
        changes: outcome.changes,
        transactions: outcome.commits,
        durationMs: Math.round(performance.now() - started),
      })
    }
    phase = 'loading'
    const loaded = await runIngestExclusive(() => loadAndSwap(database, 'tower_loaded'))
    if (options.seed && !imported) {
      // A seed is already in the database: a new bundle of the simulator never replaces it (ADR 0025 section 10).
      const onDisk = await bundleOnDisk(options.seed.dir).catch(() => null)
      const current = importedKey(loaded.store)
      if (onDisk !== null && current !== null && canonicalKey(onDisk) !== canonicalKey(current)) {
        log('seed_bundle_ignored', { reason: 'already_imported', hint: 'run make reset to import a new seed (it deletes the database volume)' })
      }
    }
    return true
  }

  const run = async () => {
    for (let n = 0; !stopped; n++) {
      try {
        if (await attempt()) break
      }
      catch (error) {
        fault('db_error', 'startup_failed', { phase, ...errorCode(error) })
      }
      if (halted) {
        resolveReady(false)
        return
      }
      if (stopped) break
      await sleep(startupBackoff(n))
    }
    if (stopped) {
      phase = 'stopped'
      resolveReady(false)
      return
    }
    setDbFault(null)
    phase = 'ready'
    log('tower_ready')
    resolveReady(true)
  }

  const startup: TowerStartup = {
    phase: () => phase,
    ready,
    waitReady: async (ms) => {
      if (phase === 'ready') return true
      if (phase === 'schema_mismatch' || phase === 'db_error' || phase === 'seed_partial' || phase === 'stopped') return false
      let timer: ReturnType<typeof setTimeout> | undefined
      const timeout = new Promise<boolean>((resolve) => {
        timer = setTimeout(() => resolve(false), ms)
        timer.unref?.()
      })
      try {
        return await Promise.race([ready, timeout])
      }
      finally {
        clearTimeout(timer)
      }
    },
    reload: async () => {
      await loadAndSwap(options.database(), 'tower_reloaded')
    },
    stop: () => {
      if (stopped) return
      stopped = true
      stopping.abort()
      if (phase !== 'ready') {
        phase = 'stopped'
        resolveReady(false)
      }
    },
  }
  setTowerReadinessGate(startup)
  void run()
  return startup
}

/**
 * The options of the startup of this process, from the runtime configuration. Null without a database. The seed is
 * null in production and without a seed folder (`seedStartDecision`): production never imports a seed.
 */
export function towerStartupOptions(): TowerStartupOptions | null {
  if (!dbConfigured()) return null
  const source = sourceConfig()
  const seed = seedStartDecision(source, { production: isProduction() }).start ? { dir: source.seedDir, waitMs: source.seedWaitSeconds * 1000 } : null
  return { database: db, seed, evidenceDir: edgeConfig().evidenceDir || null }
}

let instance: TowerStartup | null = null

/**
 * The startup of this server process: started on the first call, only when the database is configured. Null without a
 * database (the unit tests): the caller keeps the in-memory path (seed loader).
 */
export function ensureTowerStartup(): TowerStartup | null {
  if (instance) return instance
  const options = towerStartupOptions()
  if (!options) return null
  instance = startTowerStartup(options)
  return instance
}

/** Tests: stop and forget the startup of the process, and remove its gate. */
export function forgetTowerStartup(): void {
  instance?.stop()
  instance = null
  setTowerReadinessGate(null)
}

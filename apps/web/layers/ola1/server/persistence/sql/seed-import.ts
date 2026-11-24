// Import of the development seed into SQL Server (ADR 0025 section 10). DEVELOPMENT ONLY: production never loads a seed
// (`ola1-guard.ts`). The startup wiring and the "import once" decision belong to the caller (persistence/startup.ts):
//
//   if (!(await seedImported(db))) {
//     if (await seedPartiallyImported(db)) stop: the database needs `make reset`
//     const { store } = await importSeedBundle(db, bundle, { evidenceDir })   // one transaction, `seed_import` last
//   }
//   swapLoadedOla1(await loadOla1(db, { nowMs, evidenceDir }))                  // the app always serves the load
//
// The import uses the app login and the same writers as the app (origin `seed`): every row gets `source = 'seed'`.
// ATOMIC: the whole bundle, `ola1.seed_import` included, is ONE transaction. The seed load drains its journal chunk by
// chunk (`applySeedBundle`, every file and every `SEED_DRAIN_RECORDS` records) and each chunk is written in that one
// transaction. It has its own time limit (`SEED_IMPORT_TIMEOUT_MS`), not the 10 s of a normal commit. A failure, a
// stop of the process or the time limit leaves NOTHING of the bundle in the database: a later start imports the bundle
// on disk then, from zero. So two bundles of the simulator (same ids, other times) are never mixed.
// The import before this rule committed chunk by chunk: a database with seed rows and no `seed_import` row is such a
// stopped import. The app never imports on top of it (`seedPartiallyImported`); the audit rows are insert only, so only
// `make reset` (a new database volume) clears it.
import type { Kysely } from 'kysely'
import type { SeedBundle, SeedImportResult } from '../../store/seed'
import { applySeedBundle } from '../../store/seed'
import { ola1Now, Ola1Store } from '../../store/store'
import type { Database } from './database'
import { CommitAbortedError, inTransaction } from './sql-persistence'
import { writeChanges } from './writers'

/**
 * Longest time of the import transaction. The frozen seed (about 10,000 records) takes a few seconds; the limit leaves
 * room for a slow development machine. Then the import rolls back and the startup retries after its backoff.
 */
export const SEED_IMPORT_TIMEOUT_MS = 10 * 60_000

/** True when a seed is already imported (`ola1.seed_import` has its row). Reads with the app login. */
export async function seedImported(db: Kysely<Database>): Promise<boolean> {
  const row = await db.selectFrom('ola1.seed_import').select('import_id').where('import_id', '=', 1).executeTakeFirst()
  return row !== undefined
}

/** Tables that every seed import writes, with their `source` column. */
const SEED_TABLES = ['ola1.point', 'ola1.finding', 'ola1.observation_period', 'ola1.telemetry_sample', 'ola1.audit_entry', 'ola1.health_event', 'ola1.incident', 'ola1.outage'] as const

/**
 * True when the database has rows of a seed and no `seed_import` row: an import of the old code (one transaction per
 * chunk) that stopped half way. Call it only when `seedImported` is false. Reads with the app login.
 */
export async function seedPartiallyImported(db: Kysely<Database>): Promise<boolean> {
  for (const table of SEED_TABLES) {
    const row = await db.selectFrom(table).select('source').where('source', '=', 'seed').top(1).executeTakeFirst()
    if (row) return true
  }
  return false
}

export interface SeedImportOptions {
  /** Folder of the evidence files (a seed has none today; kept for the same writers). */
  evidenceDir?: string | null
  /** Time limit of the import transaction. Default `SEED_IMPORT_TIMEOUT_MS`. */
  timeoutMs?: number
  /** Stops the import (the server stops): it rolls back. */
  signal?: AbortSignal
  /** Tests: called after each chunk is written, inside the transaction. A throw rolls the import back. */
  afterChunk?: (written: number) => void | Promise<void>
}

export interface SeedImportOutcome {
  /** The store that the seed load built (the same data as the database now has). */
  store: Ola1Store
  result: SeedImportResult
  /** Changes committed and transactions used (always 1). */
  changes: number
  commits: number
}

/** The import ran over its time limit: it was rolled back. */
export class SeedImportTimeoutError extends Error {
  constructor() {
    super('seed_import_timeout')
    this.name = 'SeedImportTimeoutError'
  }
}

/**
 * Loads a validated bundle into a new store and commits its whole journal in ONE transaction. It does not check
 * `seedImported`: the caller decides. Rejects on any failure, and then nothing of the bundle is in the database.
 */
export async function importSeedBundle(db: Kysely<Database>, bundle: SeedBundle, options: SeedImportOptions = {}): Promise<SeedImportOutcome> {
  const store = new Ola1Store()
  const abort = new AbortController()
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    abort.abort()
  }, options.timeoutMs ?? SEED_IMPORT_TIMEOUT_MS)
  timer.unref?.()
  const stop = () => abort.abort()
  options.signal?.addEventListener('abort', stop, { once: true })
  if (options.signal?.aborted) abort.abort()
  let changes = 0
  try {
    const result = await inTransaction(db, abort.signal, trx => applySeedBundle(store, bundle, async (chunk) => {
      await writeChanges(trx, chunk, { signal: abort.signal, evidenceDir: options.evidenceDir ?? null, origin: 'seed', nowIso: new Date(ola1Now()).toISOString() })
      changes += chunk.length
      await options.afterChunk?.(changes)
    }))
    return { store, result, changes, commits: 1 }
  }
  catch (error) {
    if (timedOut && error instanceof CommitAbortedError) throw new SeedImportTimeoutError()
    throw error
  }
  finally {
    clearTimeout(timer)
    options.signal?.removeEventListener('abort', stop)
  }
}

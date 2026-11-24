// Import of the development seed into SQL Server (ADR 0025 section 10). DEVELOPMENT ONLY: production never loads a seed
// (`ola1-guard.ts`). The startup wiring and the "import once" decision belong to the caller (T8):
//
//   if (!(await seedImported(db))) {
//     const { store } = await importSeedBundle(db, bundle, { evidenceDir })   // writes every row, `seed_import` last
//   }
//   swapLoadedOla1(await loadOla1(db, { nowMs, evidenceDir }))                  // the app always serves the load
//
// The import uses the app login and the same writers as the app (`SqlPersistence`, origin `seed`): every row gets
// `source = 'seed'`. It commits the journal of the seed load chunk by chunk (`applySeedBundle` drains it after each file
// and every `SEED_DRAIN_RECORDS` records), each chunk in transactions of at most `SEED_COMMIT_CHANGES` changes.
// `ola1.seed_import` gets its row in the LAST transaction (`seed.info` is the last change of a seed load): a row there
// means the whole seed is in. An import that stopped half way has no row; the next import writes the same rows again
// (every writer is idempotent on its natural key) and finishes.
import type { Kysely } from 'kysely'
import type { SeedBundle, SeedImportResult } from '../../store/seed'
import { applySeedBundle } from '../../store/seed'
import { Ola1Store } from '../../store/store'
import type { Ola1Change } from '../port'
import type { Database } from './database'
import { SqlPersistence } from './sql-persistence'

/** Changes per transaction of the import. One transaction per chunk keeps the locks and the log of each one small. */
export const SEED_COMMIT_CHANGES = 5_000

/** True when a seed is already imported (`ola1.seed_import` has its row). Reads with the app login. */
export async function seedImported(db: Kysely<Database>): Promise<boolean> {
  const row = await db.selectFrom('ola1.seed_import').select('import_id').where('import_id', '=', 1).executeTakeFirst()
  return row !== undefined
}

export interface SeedImportOptions {
  /** Folder of the evidence files (a seed has none today; kept for the same writers). */
  evidenceDir?: string | null
}

/** Commits one drained chunk of a seed load, in transactions of at most `SEED_COMMIT_CHANGES` changes, in order. */
export async function importSeedChanges(db: Kysely<Database>, changes: readonly Ola1Change[], options: SeedImportOptions = {}): Promise<void> {
  const persistence = new SqlPersistence(db, { evidenceDir: options.evidenceDir ?? null, origin: 'seed' })
  for (let i = 0; i < changes.length; i += SEED_COMMIT_CHANGES) await persistence.commit(changes.slice(i, i + SEED_COMMIT_CHANGES))
}

export interface SeedImportOutcome {
  /** The store that the seed load built (the same data as the database now has). */
  store: Ola1Store
  result: SeedImportResult
  /** Changes committed and transactions used. */
  changes: number
  commits: number
}

/**
 * Loads a validated bundle into a new store and commits its whole journal (`importSeedChanges`). It does not check
 * `seedImported`: the caller decides. Rejects on the first failed transaction (the rows of earlier transactions stay;
 * a new import completes them).
 */
export async function importSeedBundle(db: Kysely<Database>, bundle: SeedBundle, options: SeedImportOptions = {}): Promise<SeedImportOutcome> {
  const store = new Ola1Store()
  let changes = 0
  let commits = 0
  const result = await applySeedBundle(store, bundle, async (chunk) => {
    changes += chunk.length
    commits += Math.ceil(chunk.length / SEED_COMMIT_CHANGES)
    await importSeedChanges(db, chunk, options)
  })
  return { store, result, changes, commits }
}

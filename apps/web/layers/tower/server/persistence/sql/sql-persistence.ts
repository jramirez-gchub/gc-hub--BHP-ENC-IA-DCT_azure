// SQL Server implementation of the persistence port (port.ts, ADR 0025). One `commit` call is one transaction: every
// change of the call is written, or none. The app login (`gchub_app`, role `tower_app`) has DML only; `audit_entry` and
// `evidence_export` are insert only for it, and no writer updates or deletes them.
import type { Kysely } from 'kysely'
import { towerNow } from '../../store/store'
import type { TowerChange, TowerCommitOptions, TowerPersistence, TowerSequence } from '../port'
import type { Database } from './database'
import { absoluteStoredPath } from './rows'
import { writeChanges } from './writers'

export interface SqlPersistenceOptions {
  /** Folder of the evidence and snapshot files (`NUXT_TOWER_EDGE_EVIDENCE_DIR`). Null: a change with a stored file fails. */
  evidenceDir?: string | null
  /** `source` of the rows whose change carries none (telemetry samples). `seed` only for a seed import. Default `live`. */
  origin?: 'seed' | 'live'
}

/** The commit was aborted by its signal before it committed: the transaction was rolled back. */
export class CommitAbortedError extends Error {
  constructor() {
    super('persistence_aborted')
    this.name = 'CommitAbortedError'
  }
}

/**
 * Runs `work` in one transaction and commits it. Rejects (and commits nothing) on any failure. With `signal`: an abort
 * before the commit cancels the statement in flight, rolls back and rejects with `CommitAbortedError`. The transaction
 * is never left open: every path ends in a commit or a rollback.
 */
export async function inTransaction<T>(db: Kysely<Database>, signal: AbortSignal | undefined, work: (trx: Kysely<Database>) => Promise<T>): Promise<T> {
  if (signal?.aborted) throw new CommitAbortedError()
  const trx = await db.startTransaction().execute()
  let committed = false
  try {
    const result = await work(trx)
    if (signal?.aborted) throw new CommitAbortedError()
    await trx.commit().execute()
    committed = true
    return result
  }
  catch (error) {
    if (signal?.aborted && !(error instanceof CommitAbortedError)) throw new CommitAbortedError()
    throw error
  }
  finally {
    // A failed rollback (a broken connection) leaves nothing committed: SQL Server rolls back an open transaction
    // when its connection closes.
    if (!committed) await trx.rollback().execute().catch(() => undefined)
  }
}

export class SqlPersistence implements TowerPersistence {
  readonly #db: Kysely<Database>
  readonly #evidenceDir: string | null
  readonly #origin: 'seed' | 'live'

  constructor(db: Kysely<Database>, options: SqlPersistenceOptions = {}) {
    this.#db = db
    this.#evidenceDir = options.evidenceDir ?? null
    this.#origin = options.origin ?? 'live'
  }

  /** Writes the changes in one transaction (`inTransaction`). Rejects (and writes nothing) on any failure. */
  async commit(changes: readonly TowerChange[], options: TowerCommitOptions = {}): Promise<void> {
    if (!changes.length) return
    const { signal } = options
    await inTransaction(this.#db, signal, trx => writeChanges(trx, changes, { signal, evidenceDir: this.#evidenceDir, origin: this.#origin, nowIso: new Date(towerNow()).toISOString() }))
  }

  /**
   * The export counter of the year (`tower.counter`), the newest zone version of the point, or the newest release
   * sequence of the point. 0 when there is none.
   */
  async storedSequence(sequence: TowerSequence, options: TowerCommitOptions = {}): Promise<number> {
    const query = { signal: options.signal, inflightQueryAbortStrategy: 'cancel query' as const }
    let value: unknown
    if (sequence.kind === 'export') {
      const row = await this.#db.selectFrom('tower.counter').select('last_value').where('name', '=', 'export').where('scope_year', '=', sequence.year).executeTakeFirst(query)
      value = row?.last_value ?? 0
    }
    else if (sequence.kind === 'release') {
      const row = await this.#db.selectFrom('tower.edge_release').select(eb => eb.fn.max<number | null>('sequence').as('top')).where('point_id', '=', sequence.pointId).executeTakeFirst(query)
      value = row?.top ?? 0
    }
    else {
      const row = await this.#db.selectFrom('tower.zone_version').select(eb => eb.fn.max<number | null>('version').as('top')).where('point_id', '=', sequence.pointId).executeTakeFirst(query)
      value = row?.top ?? 0
    }
    const number = Number(value)
    if (!Number.isSafeInteger(number) || number < 0) throw new Error('persistence_invalid_sequence')
    return number
  }

  /**
   * Every stored evidence and snapshot file, in one query with no window. A path that leaves the folder is not
   * returned (it is refused, never followed). Without a folder there is no file.
   */
  async referencedFiles(options: TowerCommitOptions = {}): Promise<ReadonlySet<string>> {
    const files = new Set<string>()
    const dir = this.#evidenceDir
    if (!dir) return files
    const rows = await this.#db.selectFrom('tower.finding_evidence').select('stored_path').where('stored_path', 'is not', null)
      .unionAll(this.#db.selectFrom('tower.camera_snapshot').select('stored_path'))
      .execute({ signal: options.signal, inflightQueryAbortStrategy: 'cancel query' })
    for (const row of rows) {
      const file = typeof row.stored_path === 'string' ? absoluteStoredPath(dir, row.stored_path) : null
      if (file) files.add(file)
    }
    return files
  }
}

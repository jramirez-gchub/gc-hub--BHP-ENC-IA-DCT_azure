// SQL Server implementation of the persistence port (port.ts, ADR 0025). One `commit` call is one transaction: every
// change of the call is written, or none. The app login (`gchub_app`, role `ola1_app`) has DML only; `audit_entry` and
// `evidence_export` are insert only for it, and no writer updates or deletes them.
import type { Kysely } from 'kysely'
import { ola1Now } from '../../store/store'
import type { Ola1Change, Ola1CommitOptions, Ola1Persistence } from '../port'
import type { Database } from './database'
import { writeChanges } from './writers'

export interface SqlPersistenceOptions {
  /** Folder of the evidence and snapshot files (`NUXT_OLA1_EDGE_EVIDENCE_DIR`). Null: a change with a stored file fails. */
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

export class SqlPersistence implements Ola1Persistence {
  readonly #db: Kysely<Database>
  readonly #evidenceDir: string | null
  readonly #origin: 'seed' | 'live'

  constructor(db: Kysely<Database>, options: SqlPersistenceOptions = {}) {
    this.#db = db
    this.#evidenceDir = options.evidenceDir ?? null
    this.#origin = options.origin ?? 'live'
  }

  /**
   * Writes the changes in one transaction. Rejects (and writes nothing) on any failure. With `signal`: an abort before
   * the commit cancels the statement in flight, rolls back and rejects with `CommitAbortedError`. The transaction is
   * never left open: every path ends in a commit or a rollback.
   */
  async commit(changes: readonly Ola1Change[], options: Ola1CommitOptions = {}): Promise<void> {
    if (!changes.length) return
    const { signal } = options
    if (signal?.aborted) throw new CommitAbortedError()
    const trx = await this.#db.startTransaction().execute()
    let committed = false
    try {
      await writeChanges(trx, changes, { signal, evidenceDir: this.#evidenceDir, origin: this.#origin, nowIso: new Date(ola1Now()).toISOString() })
      if (signal?.aborted) throw new CommitAbortedError()
      await trx.commit().execute()
      committed = true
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
}

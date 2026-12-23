// Class of a failed commit of the ingest chain (ADR 0025 section 3, point 4). A pure function, so it has its own tests.
//
// How a SQL Server error reaches the chain: tedious makes a `RequestError` (code `EREQUEST`) with the server error
// `number` for each error token of a statement (lib/token/handler.js, `onErrorMessage`). With more than one token (a
// constraint violation is followed by 3621 "The statement has been terminated") tedious gives an `AggregateError`, and
// the Kysely MSSQL driver (dialect/mssql/mssql-driver.js) rejects with its `errors` ARRAY. The SQL persistence and
// `commitBounded` pass the error on unchanged; a timeout of `commitBounded` is a `CommitTimeoutError`.
// The writers themselves refuse a change that no retry can write (`TowerPersistenceDataError`, sql/rows.ts, and its
// subclass `TowerWriteConflictError`, sql/writers.ts): a data error too.
import { isTransientDbError } from '~~/server/utils/db'
import { CommitTimeoutError } from './port'
import { TowerPersistenceDataError } from './sql/rows'

/**
 * SQL Server errors about the data of the statement: the same change set fails the same way on every try.
 * 515 NULL into a NOT NULL column, 547 foreign key or check constraint, 2601 and 2627 duplicate key, 2628 and 8152
 * string or binary data truncated, 241 and 242 date or time conversion, 245 and 8114 conversion, 8115 and 220
 * arithmetic overflow, 8134 divide by zero.
 * Not here on purpose: permission errors (229, 230) and every other number. They are not about one message: they would
 * quarantine every message, with health still "ok". They take the transient path (stop, `db: 'error'`), and the cap of
 * stops per message (journal.ts) ends a message that never commits.
 */
export const DATA_ERROR_NUMBERS: ReadonlySet<number> = new Set([515, 547, 2601, 2627, 2628, 8152, 241, 242, 245, 8114, 8115, 220, 8134])

/**
 * Server errors that end on their own and that `isTransientDbError` (server/utils/db.ts) does not list: 1205 deadlock
 * victim, 1222 lock request timeout, 3960 snapshot update conflict, 701, 8645 and 8651 memory.
 */
const WAIT_ERROR_NUMBERS: ReadonlySet<number> = new Set([1205, 1222, 3960, 701, 8645, 8651])

/**
 * `data`: `number` is the SQL Server error number, or null for a refusal of the writers (`TowerPersistenceDataError`).
 */
export type CommitFailure
  = | { kind: 'transient', reason: 'ingest_commit_failed' | 'ingest_commit_timeout' }
    | { kind: 'data', number: number | null }

/** The parts of a failure: the elements of an array (Kysely) or of an `AggregateError` (tedious), or the error itself. */
function partsOf(error: unknown): unknown[] {
  if (Array.isArray(error)) return error
  if (error instanceof AggregateError) return error.errors
  return [error]
}

/** The SQL Server error number of a tedious `RequestError`, or null. */
function requestErrorNumber(part: unknown): number | null {
  if (typeof part !== 'object' || part === null) return null
  const { code, number } = part as { code?: unknown, number?: unknown }
  return code === 'EREQUEST' && typeof number === 'number' && Number.isInteger(number) ? number : null
}

/**
 * `data` when the writers refused the change (`TowerPersistenceDataError`, number null), or when a part is a tedious
 * `RequestError` whose number is in `DATA_ERROR_NUMBERS` and no part is transient. Everything else is `transient`: a
 * `CommitTimeoutError`, a transient error (`isTransientDbError` or a wait error), and an unknown or non-database error.
 */
export function classifyCommitFailure(error: unknown): CommitFailure {
  if (error instanceof CommitTimeoutError) return { kind: 'transient', reason: 'ingest_commit_timeout' }
  // The mapping refused the change before any statement: the same change fails the same way on every try.
  if (error instanceof TowerPersistenceDataError) return { kind: 'data', number: null }
  const parts = partsOf(error)
  const transient = parts.some((part) => {
    const number = requestErrorNumber(part)
    return isTransientDbError(part) || (number !== null && WAIT_ERROR_NUMBERS.has(number))
  })
  if (!transient) {
    for (const part of parts) {
      const number = requestErrorNumber(part)
      if (number !== null && DATA_ERROR_NUMBERS.has(number)) return { kind: 'data', number }
    }
  }
  return { kind: 'transient', reason: 'ingest_commit_failed' }
}

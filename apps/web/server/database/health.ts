// Health state of the database, as the ingestion sees it (ADR 0025 section 3, point 4). `/api/health` answers
// `db: 'error'` while a fault is set, without a ping. Only a fixed reason code is kept: never an error text of the
// driver. Not a folder of Nitro auto-imports: import it explicitly.

/** Why the database is down for the ingestion. `ingest_commit_*`: the ingest chain stopped after its retries. */
export type DbFault = 'ingest_commit_failed' | 'ingest_commit_timeout'

let fault: DbFault | null = null

/** Sets the fault (the ingestion stopped) or clears it (`null`: the ingestion runs again). */
export function setDbFault(next: DbFault | null): void {
  fault = next
}

/** The fault of now, or null. */
export function dbFault(): DbFault | null {
  return fault
}

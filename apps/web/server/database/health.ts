// Health state of the database, as the startup and the ingestion see it (ADR 0025 section 3, point 4). `/api/health` answers
// `db: 'error'` while a fault is set, without a ping. Only a fixed reason code is kept: never an error text of the
// driver. Not a folder of Nitro auto-imports: import it explicitly.

/**
 * Why the database is down for the app. `ingest_commit_*`: the ingest chain stopped after its retries. `schema_mismatch`:
 * at startup the newest applied migration is not the one of this build (or there is none). `startup_failed`: the
 * startup could not read the database (it retries). Both startup faults end when the load is done
 * (layers/tower/server/persistence/startup.ts). `seed_import_partial`: the database holds a seed import that stopped half
 * way (old code); the startup stops for good and the developer runs `make reset`.
 */
export type DbFault = 'ingest_commit_failed' | 'ingest_commit_timeout' | 'schema_mismatch' | 'startup_failed' | 'seed_import_partial'

let fault: DbFault | null = null

/** Sets the fault (the ingestion stopped, the startup waits) or clears it (`null`: the ingestion runs again, the load is done). */
export function setDbFault(next: DbFault | null): void {
  fault = next
}

/** The fault of now, or null. */
export function dbFault(): DbFault | null {
  return fault
}

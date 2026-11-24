// Schema version check (ADR 0025 section 9). The app reads the newest applied migration with its own login
// (`gchub_app`, role ola1_app: SELECT on `migration.kysely_migration` only, see `migrateToLatest`). No Nuxt code here.
import { sql } from 'kysely'
import type { Kysely } from 'kysely'

/** The table of the migrator does not exist: the database was never migrated. The message has no value. */
export class DatabaseNotMigratedError extends Error {
  constructor() {
    super('the database is not migrated: table migration.kysely_migration does not exist')
    this.name = 'DatabaseNotMigratedError'
  }
}

// SQL Server error 208: invalid object name (the table or its schema does not exist).
const INVALID_OBJECT_NAME = 208

function isInvalidObjectName(error: unknown): boolean {
  return (Array.isArray(error) ? error : [error]).some((item: unknown) => (item as { number?: unknown } | null)?.number === INVALID_OBJECT_NAME)
}

/**
 * Name of the newest applied migration, or null when the migrator table has no rows.
 * Rejects with DatabaseNotMigratedError when the table does not exist. Any other error (no login, no permission,
 * network) is rethrown unchanged. Kysely orders the migrations by name, so the newest is the greatest name.
 */
export async function appliedMigration<DB>(db: Kysely<DB>): Promise<string | null> {
  try {
    const { rows } = await sql<{ name: string }>`SELECT TOP (1) name FROM migration.kysely_migration ORDER BY name DESC`.execute(db)
    return rows[0]?.name ?? null
  }
  catch (error) {
    if (isInvalidObjectName(error)) throw new DatabaseNotMigratedError()
    throw error
  }
}

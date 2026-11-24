// Static list of the migrations (ADR 0025 section 8): no directory scan at run time. Kysely runs them in the
// alphanumeric order of their names. Add a new migration here, with the next number, in the same change.
import { Migrator } from 'kysely/migration'
import type { Migration } from 'kysely/migration'
import type { Kysely } from 'kysely'
import * as m0001 from './0001_ola1_initial.ts'

/** Schema of the tables of the migrator (`kysely_migration`, `kysely_migration_lock`). The app role has no rights on it. */
export const MIGRATION_TABLE_SCHEMA = 'migration'

export const MIGRATIONS: Readonly<Record<string, Migration>> = Object.freeze({
  '0001_ola1_initial': { up: m0001.up, down: m0001.down },
})

/** Name of the newest migration. The app compares it with the newest applied one at startup (ADR 0025 section 9). */
export const LATEST_MIGRATION = '0001_ola1_initial'

/** The migrator of the app. Used by migrate.ts and by the integration tests. */
export function createMigrator<DB>(db: Kysely<DB>): Migrator {
  return new Migrator({
    db,
    provider: { getMigrations: async () => ({ ...MIGRATIONS }) },
    migrationTableSchema: MIGRATION_TABLE_SCHEMA,
  })
}

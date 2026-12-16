// Static list of the migrations (ADR 0025 section 8): no directory scan at run time. Kysely runs them in the
// alphanumeric order of their names. Add a new migration here, with the next number, in the same change.
import { Migrator } from 'kysely/migration'
import type { Migration, MigrationResultSet } from 'kysely/migration'
import { sql } from 'kysely'
import type { Kysely } from 'kysely'
import * as m0001 from './0001_ola1_initial.ts'
import * as m0002 from './0002_tower_schema.ts'
import * as m0003 from './0003_edge_release.ts'
import * as m0004 from './0004_telemetry_load.ts'
import * as m0005 from './0005_episode_path_occupancy.ts'

/** Schema of the tables of the migrator (`kysely_migration`, `kysely_migration_lock`). The app role has no rights on it. */
export const MIGRATION_TABLE_SCHEMA = 'migration'

export const MIGRATIONS: Readonly<Record<string, Migration>> = Object.freeze({
  '0001_ola1_initial': { up: m0001.up, down: m0001.down },
  '0002_tower_schema': { up: m0002.up, down: m0002.down },
  '0003_edge_release': { up: m0003.up, down: m0003.down },
  '0004_telemetry_load': { up: m0004.up, down: m0004.down },
  '0005_episode_path_occupancy': { up: m0005.up, down: m0005.down },
})

/** Name of the newest migration. The app compares it with the newest applied one at startup (ADR 0025 section 9). */
export { LATEST_MIGRATION } from './latest.ts'

/** The migrator of the app. Used by migrate.ts and by the integration tests. */
export function createMigrator<DB>(db: Kysely<DB>): Migrator {
  return new Migrator({
    db,
    provider: { getMigrations: async () => ({ ...MIGRATIONS }) },
    migrationTableSchema: MIGRATION_TABLE_SCHEMA,
  })
}

/**
 * Applies every pending migration, then lets the app role read the list of applied migrations. Use it instead of
 * `createMigrator(db).migrateToLatest()` (the CLI and the tests do).
 *
 * Why here and not in migration 0001: the grant must also reach a database that already applied 0001, and the
 * migrator creates `migration.kysely_migration` itself (before any migration runs), so the grant has to be repeatable.
 * It is one idempotent statement, run by the owner. Only that table, only SELECT: the app role gets nothing on
 * `kysely_migration_lock` and cannot write (ADR 0025 section 9). It runs only when the migrations succeeded, because
 * the role `tower_app` is created by migration 0001 (as `ola1_app`) and renamed by 0002.
 */
export async function migrateToLatest<DB>(db: Kysely<DB>): Promise<MigrationResultSet> {
  const result = await createMigrator(db).migrateToLatest()
  if (result.error === undefined) {
    await sql`GRANT SELECT ON OBJECT::migration.kysely_migration TO tower_app`.execute(db)
  }
  return result
}

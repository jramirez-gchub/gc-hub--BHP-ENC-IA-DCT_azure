// Helpers of the integration tests (`*.db.spec.ts`, `make test-db`). They connect to a real SQL Server.
//
// ADVERTENCIA: some helpers delete every row or drop every table. They refuse to run unless the database name is
// exactly `gchub_test`, both in the settings and in the database that answers (`DB_NAME()`). The development
// database `gchub` is never touched.
//
// Environment (service `db-test` of infra/compose.dev.yaml):
//   DATABASE_HOST, DATABASE_PORT, DATABASE_NAME (gchub_test), DATABASE_USER (gchub_test_owner), DATABASE_PASSWORD,
//   DATABASE_CA_FILE, and DATABASE_APP_USER (gchub_test_app), DATABASE_APP_PASSWORD for the runtime login.
import { sql } from 'kysely'
import type { Kysely } from 'kysely'
import { NO_MIGRATIONS } from 'kysely/migration'
import { createDatabase, readDatabaseSettings } from '../connection'
import type { DatabaseSettings } from '../connection'
import { createMigrator, MIGRATION_TABLE_SCHEMA, migrateToLatest as migrateOwner } from '../migrations'
import type { Database, TableName } from '../schema'
import { TABLE_COLUMNS } from '../schema'

export const TEST_DATABASE = 'gchub_test'

/** Throws unless the name is exactly `gchub_test`. */
export function assertTestDatabaseName(name: string): void {
  if (name !== TEST_DATABASE) throw new Error(`refused: the integration tests only run on database ${TEST_DATABASE}`)
}

/** Settings of the owner login (migrations, cleanup). */
export function ownerSettings(): DatabaseSettings {
  const settings = readDatabaseSettings(process.env)
  assertTestDatabaseName(settings.database)
  return { ...settings, appName: 'gchub-db-test' }
}

/** Settings of the runtime login (`gchub_test_app`, member of tower_app). Same server, database and CA as the owner. */
export function appSettings(): DatabaseSettings {
  const user = (process.env.DATABASE_APP_USER ?? '').trim()
  const password = process.env.DATABASE_APP_PASSWORD ?? ''
  if (!user || !password) throw new Error('missing variables: DATABASE_APP_USER, DATABASE_APP_PASSWORD')
  return { ...ownerSettings(), user, password }
}

export function ownerDb(): Kysely<Database> {
  return createDatabase(ownerSettings())
}

export function appDb(pool = { min: 0, max: 4 }): Kysely<Database> {
  return createDatabase({ ...appSettings(), pool })
}

/** Throws unless the connection answers from `gchub_test`. Every destructive helper calls it first. */
export async function assertConnectedToTestDatabase(db: Kysely<Database>): Promise<void> {
  const { rows } = await sql<{ name: string }>`SELECT DB_NAME() AS name`.execute(db)
  assertTestDatabaseName(rows[0]?.name ?? '')
}

/** Order that respects the foreign keys: children first. */
export const DELETE_ORDER: readonly TableName[] = [
  'tower.edge_release',
  'tower.evidence_export',
  'tower.finding_evidence',
  'tower.finding_review',
  'tower.finding_preservation',
  'tower.finding_trace',
  'tower.finding',
  'tower.observation_period',
  'tower.zone',
  'tower.camera',
  'tower.user_scope_point',
  'tower.user_scope',
  'tower.zone_version',
  'tower.zone_draft',
  'tower.point_zone_state',
  'tower.outage',
  'tower.incident',
  'tower.maintenance',
  'tower.health_event',
  'tower.telemetry_sample',
  'tower.audit_entry',
  'tower.app_user',
  'tower.event_rule',
  'tower.report_schedule_version',
  'tower.report_request',
  'tower.camera_snapshot',
  'tower.snapshot_receipt',
  'tower.seed_import',
  'tower.counter',
  'tower.point',
]

/** DESTRUCTIVE. Drops every table of the migrations and the migrator tables: an empty database. */
export async function wipeTestDatabase(owner: Kysely<Database>): Promise<void> {
  assertTestDatabaseName(ownerSettings().database)
  await assertConnectedToTestDatabase(owner)
  const { rows } = await sql<{ n: number }>`SELECT COUNT(*) AS n FROM sys.tables WHERE name = N'kysely_migration' AND schema_id = SCHEMA_ID(${MIGRATION_TABLE_SCHEMA})`.execute(owner)
  if ((rows[0]?.n ?? 0) > 0) {
    const { error } = await createMigrator(owner).migrateTo(NO_MIGRATIONS)
    if (error !== undefined) throw error
  }
  await sql`DROP TABLE IF EXISTS migration.kysely_migration`.execute(owner)
  await sql`DROP TABLE IF EXISTS migration.kysely_migration_lock`.execute(owner)
  await sql`DROP SCHEMA IF EXISTS migration`.execute(owner)
}

/** Applies every pending migration. Throws on failure. */
export async function migrateToLatest(owner: Kysely<Database>): Promise<void> {
  await assertConnectedToTestDatabase(owner)
  const { error } = await migrateOwner(owner)
  if (error !== undefined) throw error
}

/** DESTRUCTIVE. Deletes every row of schema tower and puts the counters back at 0. */
export async function resetData(owner: Kysely<Database>): Promise<void> {
  assertTestDatabaseName(ownerSettings().database)
  await assertConnectedToTestDatabase(owner)
  await owner.transaction().execute(async (trx) => {
    for (const table of DELETE_ORDER) await trx.deleteFrom(table).execute()
    await trx.insertInto('tower.counter').values([
      { name: 'finding', scope_year: 0, last_value: 0 },
      { name: 'incident', scope_year: 0, last_value: 0 },
    ]).execute()
  })
}

/** Every table of schema.ts appears once in DELETE_ORDER. */
export function deleteOrderIsComplete(): boolean {
  const tables = Object.keys(TABLE_COLUMNS).sort()
  return JSON.stringify([...DELETE_ORDER].sort()) === JSON.stringify(tables)
}

/**
 * SQL Server errors of a rejected query. When SQL Server returns several errors for one statement, Kysely rejects with
 * an array of them (for example 15247 then 2759 for a refused CREATE SCHEMA).
 */
export function sqlErrors(error: unknown): { number: number | undefined, message: string }[] {
  return (Array.isArray(error) ? error : [error]).map((item: unknown) => {
    const number = (item as { number?: unknown } | null)?.number
    return { number: typeof number === 'number' ? number : undefined, message: item instanceof Error ? item.message : String(item) }
  })
}

/**
 * Runs the promise, expects a rejection, and returns the first SQL Server error number and every message (joined with
 * ` | `).
 */
export async function refusal(promise: Promise<unknown>): Promise<{ number: number | undefined, message: string }> {
  try {
    await promise
  }
  catch (error) {
    const errors = sqlErrors(error)
    return { number: errors[0]?.number, message: errors.map(item => item.message).join(' | ') }
  }
  throw new Error('expected the database to refuse the statement')
}

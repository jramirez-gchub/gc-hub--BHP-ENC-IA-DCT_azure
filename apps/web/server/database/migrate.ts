// Migration CLI (ADR 0025 section 8). Node runs it directly: `node server/database/migrate.ts` (pnpm script
// `db:migrate`, service `db-migrate`, Dockerfile target `migrate`). Only the owner login (`gchub_owner`) runs it.
//
// Input: DATABASE_HOST, DATABASE_PORT (default 1433), DATABASE_NAME, DATABASE_USER, DATABASE_PASSWORD and the
// optional DATABASE_CA_FILE. Output: one JSON line per event on stdout. No line has the password. A driver message may
// name the host or the login ("Login failed for user ..."): neither is a secret.
// Exit code: 0 when the database is at the newest migration, 1 otherwise.
import { createDatabase, DatabaseSettingsError, readDatabaseSettings } from './connection.ts'
import type { DatabaseSettings } from './connection.ts'
import { createMigrator, LATEST_MIGRATION } from './migrations/index.ts'

type Level = 'info' | 'error'

function log(level: Level, msg: string, fields: Record<string, unknown> = {}): void {
  process.stdout.write(`${JSON.stringify({ time: new Date().toISOString(), level, component: 'db-migrate', msg, ...fields })}\n`)
}

/** Fields of an error that are safe to log: class, driver code, SQL Server error number and message. */
function describe(error: unknown): Record<string, unknown> {
  if (!(error instanceof Error)) return { error: 'unknown error' }
  const { code, number } = error as { code?: unknown, number?: unknown }
  return {
    error: error.name,
    ...(typeof code === 'string' ? { code } : {}),
    ...(typeof number === 'number' ? { number } : {}),
    message: error.message,
  }
}

async function main(): Promise<number> {
  let settings: DatabaseSettings
  try {
    settings = readDatabaseSettings(process.env)
  }
  catch (error) {
    log('error', 'invalid settings', error instanceof DatabaseSettingsError ? { message: error.message } : describe(error))
    return 1
  }
  const db = createDatabase({ ...settings, appName: 'gchub-db-migrate', pool: { min: 0, max: 1 } })
  try {
    const { error, results } = await createMigrator(db).migrateToLatest()
    for (const result of results ?? []) {
      log(result.status === 'Error' ? 'error' : 'info', 'migration', { migration: result.migrationName, direction: result.direction, status: result.status })
    }
    if (error !== undefined) {
      log('error', 'migration failed', describe(error))
      return 1
    }
    const applied = (results ?? []).filter(result => result.status === 'Success').length
    log('info', applied > 0 ? 'migrations applied' : 'no pending migrations', { applied, latest: LATEST_MIGRATION })
    return 0
  }
  catch (error) {
    log('error', 'migration failed', describe(error))
    return 1
  }
  finally {
    await db.destroy()
  }
}

process.exitCode = await main()

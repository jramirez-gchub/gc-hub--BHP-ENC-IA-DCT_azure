import { sql } from 'kysely'
import type { Kysely } from 'kysely'
import { createDatabase } from '../database/connection'
import type { DatabaseSettings } from '../database/connection'
import type { Database } from '../database/schema'

// SQL Server client (ADR 0025). The connection is built by server/database/connection.ts, shared with the migration
// CLI: TLS is always on and the server certificate is always verified, with no setting that changes it (AGENTS.md 6).
let instance: Kysely<Database> | undefined

function settings(): DatabaseSettings {
  const { database } = useRuntimeConfig()
  return {
    host: database.host,
    port: Number(database.port) || 1433,
    database: database.name,
    user: database.user,
    password: database.password,
    ...(database.caFile ? { caFile: database.caFile } : {}),
    appName: 'gchub-web',
  }
}

/** True when the 4 required values are set. The CA file is optional (Azure SQL uses the system CAs). */
export function dbConfigured(): boolean {
  const { host, database, user, password } = settings()
  return Boolean(host && database && user && password)
}

/** Lazy singleton. Never put the settings or the password in an error or a log. */
export function db(): Kysely<Database> {
  if (!instance) {
    if (!dbConfigured()) throw new Error('NUXT_DATABASE_* is not set')
    instance = createDatabase<Database>(settings())
  }
  return instance
}

/** `SELECT 1` through Kysely. Rejects when the database is not configured or not reachable. */
export async function dbPing(): Promise<void> {
  await sql`select 1 as ok`.execute(db())
}

/** Destroys the pool. Safe to call twice. */
export async function closeDb(): Promise<void> {
  const current = instance
  instance = undefined
  if (current) await current.destroy()
}

// Azure SQL transient errors, plus network errors that a retry can fix.
const TRANSIENT_NUMBERS = new Set([40613, 40197, 40501, 49918, 49919, 49920, 4060, 10928, 10929, 10053, 10054, 10060, 233])
// Codes of tedious (lib/errors, connection.js): socket, timeout, closed connection and reset.
const TRANSIENT_CODES = new Set(['ESOCKET', 'ETIMEOUT', 'ECLOSE', 'ECONNRESET'])

/** True when the error is transient and an idempotent operation can run again. */
export function isTransientDbError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false
  const { number, code, isTransient, cause } = error as { number?: unknown, code?: unknown, isTransient?: unknown, cause?: unknown }
  if (isTransient === true) return true
  if (typeof number === 'number' && TRANSIENT_NUMBERS.has(number)) return true
  if (typeof code === 'string' && TRANSIENT_CODES.has(code)) return true
  return cause !== undefined && cause !== error && isTransientDbError(cause)
}

/** Runs an idempotent function again on a transient error: exponential backoff (200 ms, 400 ms, ...). */
export async function withDbRetry<T>(fn: () => Promise<T>, { attempts = 3, baseDelayMs = 200 }: { attempts?: number, baseDelayMs?: number } = {}): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn()
    }
    catch (error) {
      if (attempt >= attempts || !isTransientDbError(error)) throw error
      await new Promise(resolve => setTimeout(resolve, baseDelayMs * 2 ** (attempt - 1)))
    }
  }
}

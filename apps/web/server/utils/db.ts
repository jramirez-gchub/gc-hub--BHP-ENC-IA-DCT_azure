import { readFileSync } from 'node:fs'
import { Kysely, MssqlDialect, sql } from 'kysely'
import * as Tarn from 'tarn'
import * as Tedious from 'tedious'
import type { Database } from '../database/schema'

// SQL Server client (ADR 0025). TLS is always on and the server certificate is always verified:
// there is no setting that changes it (AGENTS.md 6).
const POOL = { min: 0, max: 10, acquireTimeoutMillis: 10_000, createTimeoutMillis: 15_000 }
const CONNECT_TIMEOUT_MS = 15_000
const REQUEST_TIMEOUT_MS = 30_000

let instance: Kysely<Database> | undefined

interface DatabaseSettings { host: string, port: number, name: string, user: string, password: string, caFile: string }

function settings(): DatabaseSettings {
  const { database } = useRuntimeConfig()
  return {
    host: database.host,
    port: Number(database.port) || 1433,
    name: database.name,
    user: database.user,
    password: database.password,
    caFile: database.caFile,
  }
}

/** True when the 4 required values are set. The CA file is optional (Azure SQL uses the system CAs). */
export function dbConfigured(): boolean {
  const { host, name, user, password } = settings()
  return Boolean(host && name && user && password)
}

/** Lazy singleton. Never put the settings or the password in an error or a log. */
export function db(): Kysely<Database> {
  if (!instance) {
    if (!dbConfigured()) throw new Error('NUXT_DATABASE_* is not set')
    const { host, port, name, user, password, caFile } = settings()
    // Read once: the connection factory runs for every pooled connection.
    const ca = caFile ? readFileSync(caFile, 'utf8') : undefined
    instance = new Kysely<Database>({
      dialect: new MssqlDialect({
        tarn: { ...Tarn, options: POOL },
        tedious: {
          ...Tedious,
          connectionFactory: () => new Tedious.Connection({
            server: host,
            authentication: { type: 'default', options: { userName: user, password } },
            options: {
              port,
              database: name,
              encrypt: true,
              trustServerCertificate: false,
              ...(ca ? { cryptoCredentialsDetails: { ca } } : {}),
              useUTC: true,
              appName: 'gchub-web',
              connectTimeout: CONNECT_TIMEOUT_MS,
              requestTimeout: REQUEST_TIMEOUT_MS,
            },
          }),
        },
      }),
    })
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

// Connection to SQL Server (ADR 0025), shared by the migration CLI (migrate.ts), the integration tests and the app.
// No Nuxt code here: Node runs this file directly (type stripping), so it uses explicit `.ts` imports, `import type`
// for types, and no enums, namespaces or parameter properties.
//
// TLS: always `encrypt: true` and `trustServerCertificate: false`. There is no option to skip the verification
// (AGENTS.md section 6). With `caFile`, the server certificate must chain to that CA (development CA of `mssql-tls`).
// Without it, Node verifies with the system CAs (Azure SQL Database). The server name is always verified.
import { readFileSync } from 'node:fs'
import { Kysely, MssqlDialect } from 'kysely'
import * as Tarn from 'tarn'
import * as Tedious from 'tedious'
import type { Database } from './schema.ts'

export interface DatabaseSettings {
  host: string
  port: number
  database: string
  user: string
  password: string
  /** PEM file of the CA that signs the server certificate. Omit it to use the system CAs. */
  caFile?: string
  /** Shown in sys.dm_exec_sessions. Default `gchub`. */
  appName?: string
  /** Pool size. Default min 0, max 10. */
  pool?: { min: number, max: number }
  /** Default 15 000 ms. */
  connectTimeoutMs?: number
  /** Default 30 000 ms. */
  requestTimeoutMs?: number
}

/** Error of the settings. The message names variables only, never a value. */
export class DatabaseSettingsError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'DatabaseSettingsError'
  }
}

const DEFAULT_POOL = { min: 0, max: 10 }

/**
 * Reads `<prefix>HOST`, `<prefix>PORT` (default 1433), `<prefix>NAME`, `<prefix>USER`, `<prefix>PASSWORD` and the
 * optional `<prefix>CA_FILE`. Throws a DatabaseSettingsError that names the missing or invalid variables.
 */
export function readDatabaseSettings(env: Readonly<Record<string, string | undefined>>, prefix = 'DATABASE_'): DatabaseSettings {
  const value = (name: string): string => (env[prefix + name] ?? '').trim()
  const missing = ['HOST', 'NAME', 'USER', 'PASSWORD'].filter(name => value(name) === '').map(name => prefix + name)
  if (missing.length > 0) throw new DatabaseSettingsError(`missing variables: ${missing.join(', ')}`)
  const portText = value('PORT') || '1433'
  const port = Number(portText)
  if (!/^\d{1,5}$/.test(portText) || port < 1 || port > 65_535) throw new DatabaseSettingsError(`invalid variable: ${prefix}PORT`)
  const caFile = value('CA_FILE')
  return {
    host: value('HOST'),
    port,
    database: value('NAME'),
    user: value('USER'),
    // Never trimmed: a password may start or end with a space.
    password: env[prefix + 'PASSWORD'] ?? '',
    ...(caFile ? { caFile } : {}),
  }
}

/** Kysely dialect for SQL Server. Reads the CA file once: the factory runs for every pooled connection. */
export function createDialect(settings: DatabaseSettings): MssqlDialect {
  const ca = settings.caFile ? readFileSync(settings.caFile, 'utf8') : undefined
  return new MssqlDialect({
    // propagateCreateError: a failed login rejects the waiting query at once. The tarn default (false) retries the
    // login every 200 ms for 30 s: about 150 failed logins for one wrong password.
    tarn: { ...Tarn, options: { ...(settings.pool ?? DEFAULT_POOL), propagateCreateError: true } },
    tedious: {
      ...Tedious,
      connectionFactory: () => new Tedious.Connection({
        server: settings.host,
        authentication: { type: 'default', options: { userName: settings.user, password: settings.password } },
        options: {
          port: settings.port,
          database: settings.database,
          encrypt: true,
          trustServerCertificate: false,
          ...(ca ? { cryptoCredentialsDetails: { ca } } : {}),
          // datetime2 values are UTC (ADR 0025 section 5.4).
          useUTC: true,
          appName: settings.appName ?? 'gchub',
          connectTimeout: settings.connectTimeoutMs ?? 15_000,
          requestTimeout: settings.requestTimeoutMs ?? 30_000,
        },
      }),
    },
  })
}

/** A Kysely instance with its own pool. Call `destroy()` when done. */
export function createDatabase<DB = Database>(settings: DatabaseSettings): Kysely<DB> {
  return new Kysely<DB>({ dialect: createDialect(settings) })
}

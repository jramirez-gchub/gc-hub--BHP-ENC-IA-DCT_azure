// ADR 0025 section 8.5: the migrations apply on an empty database, a second run changes nothing, and `down` then `up`
// works. The CLI (`node server/database/migrate.ts`) runs with Node type stripping, as in the `db-migrate` service.
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { sql } from 'kysely'
import type { Kysely } from 'kysely'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { NO_MIGRATIONS } from 'kysely/migration'
import { createMigrator, LATEST_MIGRATION, MIGRATIONS } from '../migrations'
import type { Database } from '../schema'
import { TABLE_COLUMNS } from '../schema'
import { createDatabase } from '../connection'
import { appDb, assertConnectedToTestDatabase, assertTestDatabaseName, migrateToLatest, ownerDb, ownerSettings, refusal, resetData, wipeTestDatabase } from './helpers'
import { auditRow, pointRow } from './rows'

const WEB_ROOT = fileURLToPath(new URL('../../..', import.meta.url))
const TABLE_COUNT = Object.keys(TABLE_COLUMNS).length
/** Every migration, in order, as the migrator reports them. */
const ALL = (direction: 'Up' | 'Down') => {
  const names = Object.keys(MIGRATIONS)
  return (direction === 'Up' ? names : [...names].reverse()).map(migrationName => ({ migrationName, direction, status: 'Success' }))
}

let owner: Kysely<Database>

/** Two tables of migration 0001, in schema `ola1` (before migration 0002, ADR 0029). */
interface OldDatabase {
  point: Database['tower.point']
  audit_entry: Database['tower.audit_entry']
}

async function towerTableCount(): Promise<number> {
  const { rows } = await sql<{ n: number }>`SELECT COUNT(*) AS n FROM sys.tables WHERE schema_id = SCHEMA_ID(N'tower')`.execute(owner)
  return rows[0]?.n ?? -1
}

function runCli(): { status: number | null, lines: Record<string, unknown>[], raw: string } {
  const result = spawnSync(process.execPath, ['server/database/migrate.ts'], { cwd: WEB_ROOT, env: process.env, encoding: 'utf8', timeout: 120_000 })
  const raw = `${result.stdout}${result.stderr}`
  const lines = result.stdout.split('\n').filter(Boolean).map(line => JSON.parse(line) as Record<string, unknown>)
  return { status: result.status, lines, raw }
}

beforeAll(async () => {
  owner = ownerDb()
  await wipeTestDatabase(owner)
})

afterAll(async () => {
  // Leave the database migrated for the other spec files.
  await migrateToLatest(owner)
  await owner.destroy()
})

describe('guard of the destructive helpers', () => {
  it('refuses any database name other than gchub_test', () => {
    expect(() => assertTestDatabaseName('gchub')).toThrow(/refused/)
    expect(() => assertTestDatabaseName('GCHUB_TEST')).toThrow(/refused/)
    expect(() => assertTestDatabaseName('gchub_test ')).toThrow(/refused/)
    expect(() => assertTestDatabaseName('gchub_test')).not.toThrow()
  })

  // The other database is `master`, never `gchub`: the owner login enters `master` as `guest`, without any write right.
  // If a future change weakened the guard, this test could not damage the development data.
  it('refuses a connection that answers from another database, before any change', async () => {
    const other = createDatabase<Database>({ ...ownerSettings(), database: 'master', pool: { min: 0, max: 1 } })
    try {
      await expect(assertConnectedToTestDatabase(other)).rejects.toThrow(/refused/)
      await expect(wipeTestDatabase(other)).rejects.toThrow(/refused/)
      await expect(resetData(other)).rejects.toThrow(/refused/)
    }
    finally {
      await other.destroy()
    }
  })
})

describe('migrations', () => {
  it('knows the migrations in order and the newest one', () => {
    expect(Object.keys(MIGRATIONS)).toEqual([...Object.keys(MIGRATIONS)].sort())
    expect(Object.keys(MIGRATIONS).at(-1)).toBe(LATEST_MIGRATION)
  })

  it('starts from an empty database', async () => {
    expect(await towerTableCount()).toBe(0)
  })

  it('applies every migration on an empty database, and a second run changes nothing', async () => {
    const first = await createMigrator(owner).migrateToLatest()
    expect(first.error).toBeUndefined()
    expect(first.results).toEqual(ALL('Up'))
    expect(await towerTableCount()).toBe(TABLE_COUNT)

    const second = await createMigrator(owner).migrateToLatest()
    expect(second.error).toBeUndefined()
    expect(second.results).toEqual([])
    expect(await towerTableCount()).toBe(TABLE_COUNT)

    const applied = await sql<{ name: string }>`SELECT name FROM migration.kysely_migration ORDER BY name`.execute(owner)
    expect(applied.rows.map(row => row.name)).toEqual(Object.keys(MIGRATIONS))
  })

  it('creates the counters of the readable codes', async () => {
    const rows = await owner.selectFrom('tower.counter').select(['name', 'scope_year', 'last_value']).orderBy('name').execute()
    expect(rows).toEqual([
      { name: 'finding', scope_year: 0, last_value: '0' },
      { name: 'incident', scope_year: 0, last_value: '0' },
    ])
  })

  it('goes down to an empty schema and up again', async () => {
    const down = await createMigrator(owner).migrateTo(NO_MIGRATIONS)
    expect(down.error).toBeUndefined()
    expect(down.results).toEqual(ALL('Down'))
    expect(await towerTableCount()).toBe(0)

    const up = await createMigrator(owner).migrateToLatest()
    expect(up.error).toBeUndefined()
    expect(up.results).toEqual(ALL('Up'))
    expect(await towerTableCount()).toBe(TABLE_COUNT)
  })

  // ADR 0029: a database that applied only 0001 (schema `ola1`, role `ola1_app`) keeps its rows and its privileges.
  it('moves a database of 0001 to schema tower with its rows and the privileges of the app role', async () => {
    await wipeTestDatabase(owner)
    const to0001 = await createMigrator(owner).migrateTo('0001_ola1_initial')
    expect(to0001.error).toBeUndefined()
    const old = (owner as unknown as Kysely<OldDatabase>).withSchema('ola1')
    const point = pointRow()
    const entry = auditRow()
    await old.insertInto('point').values(point).execute()
    await old.insertInto('audit_entry').values(entry).execute()

    await migrateToLatest(owner)
    expect(await towerTableCount()).toBe(TABLE_COUNT)
    expect(await owner.selectFrom('tower.point').select('point_id').execute()).toEqual([{ point_id: point.point_id }])
    expect(await owner.selectFrom('tower.audit_entry').select('audit_id').execute()).toEqual([{ audit_id: entry.audit_id }])
    const leftovers = await sql<{ schemas: number, roles: number }>`SELECT
      (SELECT COUNT(*) FROM sys.schemas WHERE name = N'ola1') AS schemas,
      (SELECT COUNT(*) FROM sys.database_principals WHERE name = N'ola1_app') AS roles`.execute(owner)
    expect(leftovers.rows[0]).toEqual({ schemas: 0, roles: 0 })

    const app = appDb({ min: 0, max: 1 })
    try {
      const membership = await sql<{ member: number }>`SELECT IS_ROLEMEMBER(N'tower_app') AS member`.execute(app)
      expect(membership.rows[0]?.member).toBe(1)
      expect(await app.selectFrom('tower.point').select('point_id').execute()).toHaveLength(1)
      await app.updateTable('tower.point').set({ name: point.name }).where('point_id', '=', point.point_id).execute()
      const update = await refusal(app.updateTable('tower.audit_entry').set({ reason: 'cambio' }).where('audit_id', '=', entry.audit_id).execute())
      expect(update.number).toBe(229)
      const remove = await refusal(app.deleteFrom('tower.audit_entry').where('audit_id', '=', entry.audit_id).execute())
      expect(remove.number).toBe(229)
    }
    finally {
      await app.destroy()
    }
  })

  it('runs as a Node CLI: JSON lines, no password, exit code 0, then a no-op', async () => {
    await wipeTestDatabase(owner)
    const first = runCli()
    expect(first.status, first.raw).toBe(0)
    expect(first.lines.map(line => [line.msg, line.migration ?? null, line.status ?? null])).toEqual([
      ...Object.keys(MIGRATIONS).map(name => ['migration', name, 'Success']),
      ['migrations applied', null, null],
    ])
    expect(first.raw).not.toContain(ownerSettings().password)

    const second = runCli()
    expect(second.status, second.raw).toBe(0)
    expect(second.lines.map(line => line.msg)).toEqual(['no pending migrations'])
  })

  it('exits with code 1 and names the missing variables when the settings are incomplete', () => {
    const result = spawnSync(process.execPath, ['server/database/migrate.ts'], { cwd: WEB_ROOT, env: { PATH: process.env.PATH }, encoding: 'utf8', timeout: 60_000 })
    expect(result.status).toBe(1)
    const line = JSON.parse(result.stdout.trim()) as Record<string, unknown>
    expect(line).toMatchObject({ level: 'error', msg: 'invalid settings', message: 'missing variables: DATABASE_HOST, DATABASE_NAME, DATABASE_USER, DATABASE_PASSWORD' })
  })

  it('exits with code 1 on a wrong password at the first login, without printing it', () => {
    const wrong = 'Wrong-Password-1!'
    const started = Date.now()
    const result = spawnSync(process.execPath, ['server/database/migrate.ts'], { cwd: WEB_ROOT, env: { ...process.env, DATABASE_PASSWORD: wrong }, encoding: 'utf8', timeout: 120_000 })
    expect(result.status).toBe(1)
    // propagateCreateError (connection.ts): no login retry loop of 30 s.
    expect(Date.now() - started).toBeLessThan(15_000)
    expect(`${result.stdout}${result.stderr}`).not.toContain(wrong)
    expect(result.stdout).toContain('"msg":"migration failed"')
  })
})

// ADR 0025 section 6: the runtime login of the test database (`gchub_test_app`, role tower_app) has DML on schema tower, no DDL, insert only on
// the audit and the export register, and on schema `migration` only SELECT on the table of applied migrations.
import { sql } from 'kysely'
import type { Kysely } from 'kysely'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { Database, TableName } from '../schema'
import { TABLE_COLUMNS, TABLE_PRIVILEGES } from '../schema'
import { LATEST_MIGRATION } from '../migrations'
import { appliedMigration, checkSchemaVersion, DatabaseNotMigratedError } from '../schema-version'
import { appDb, appSettings, migrateToLatest, ownerDb, refusal, resetData, wipeTestDatabase } from './helpers'
import { auditRow, exportRow, findingRow, pointRow, zoneRow } from './rows'

let owner: Kysely<Database>
let app: Kysely<Database>

beforeAll(async () => {
  owner = ownerDb()
  await migrateToLatest(owner)
  app = appDb()
})

beforeEach(async () => {
  await resetData(owner)
})

afterAll(async () => {
  await app?.destroy()
  await owner?.destroy()
})

describe('runtime login gchub_test_app', () => {
  it('is the app login, not a member of db_owner, without the CREATE TABLE permission', async () => {
    const { rows } = await sql<{ login: string, isOwner: number, ddl: number }>`SELECT SUSER_SNAME() AS login, IS_ROLEMEMBER(N'db_owner') AS isOwner, HAS_PERMS_BY_NAME(NULL, N'DATABASE', N'CREATE TABLE') AS ddl`.execute(app)
    expect(rows[0]).toEqual({ login: appSettings().user, isOwner: 0, ddl: 0 })
  })

  it('cannot run DDL', async () => {
    const create = await refusal(sql`CREATE TABLE tower.probe (a int)`.execute(app))
    expect(create.number).toBe(262)
    expect(create.message).toMatch(/CREATE TABLE permission denied in database 'gchub_test'/)

    const alter = await refusal(sql`ALTER TABLE tower.point ADD probe int NULL`.execute(app))
    expect(alter.number).toBe(1088)

    const drop = await refusal(sql`DROP TABLE tower.point`.execute(app))
    expect(drop.number).toBe(3701)

    const schema = await refusal(sql`CREATE SCHEMA probe`.execute(app))
    expect(schema.number).toBe(15247)
    expect(schema.message).toMatch(/User does not have permission to perform this action/)
    const { rows } = await sql<{ n: number }>`SELECT COUNT(*) AS n FROM sys.schemas WHERE name = N'probe'`.execute(owner)
    expect(rows[0]?.n).toBe(0)
  })

  it('has on every table the DML declared in TABLE_PRIVILEGES', async () => {
    const tables = Object.keys(TABLE_COLUMNS) as TableName[]
    expect(Object.keys(TABLE_PRIVILEGES).sort(), 'every table is classified in the matrix').toEqual([...tables].sort())
    const expected = { full: { SELECT: 1, INSERT: 1, UPDATE: 1, DELETE: 1 }, 'insert-only': { SELECT: 1, INSERT: 1, UPDATE: 0, DELETE: 0 } }
    const actual: Record<string, Record<string, number>> = {}
    for (const table of tables) {
      const { rows } = await sql<{ s: number, i: number, u: number, d: number }>`SELECT HAS_PERMS_BY_NAME(${table}, N'OBJECT', N'SELECT') AS s, HAS_PERMS_BY_NAME(${table}, N'OBJECT', N'INSERT') AS i, HAS_PERMS_BY_NAME(${table}, N'OBJECT', N'UPDATE') AS u, HAS_PERMS_BY_NAME(${table}, N'OBJECT', N'DELETE') AS d`.execute(app)
      const row = rows[0]
      actual[table] = { SELECT: row?.s ?? -1, INSERT: row?.i ?? -1, UPDATE: row?.u ?? -1, DELETE: row?.d ?? -1 }
    }
    const declared = Object.fromEntries(tables.map(table => [table, expected[TABLE_PRIVILEGES[table]]]))
    expect(actual).toEqual(declared)
  })

  it('runs normal DML on schema tower', async () => {
    await app.insertInto('tower.point').values(pointRow()).execute()
    await app.updateTable('tower.point').set({ name: 'Punto renombrado' }).where('point_id', '=', 'P-01').execute()
    const row = await app.selectFrom('tower.point').select('name').where('point_id', '=', 'P-01').executeTakeFirstOrThrow()
    expect(row.name).toBe('Punto renombrado')
    await app.deleteFrom('tower.point').where('point_id', '=', 'P-01').execute()
    expect(await app.selectFrom('tower.point').selectAll().execute()).toEqual([])
  })

  it('inserts and reads the audit, but cannot update or delete it', async () => {
    const entry = auditRow()
    await app.insertInto('tower.audit_entry').values(entry).execute()
    const read = await app.selectFrom('tower.audit_entry').select('audit_id').where('audit_id', '=', entry.audit_id).execute()
    expect(read).toHaveLength(1)

    const update = await refusal(app.updateTable('tower.audit_entry').set({ reason: 'cambio' }).where('audit_id', '=', entry.audit_id).execute())
    expect(update.number).toBe(229)
    expect(update.message).toMatch(/The UPDATE permission was denied on the object 'audit_entry', database 'gchub_test', schema 'tower'/)

    const remove = await refusal(app.deleteFrom('tower.audit_entry').where('audit_id', '=', entry.audit_id).execute())
    expect(remove.number).toBe(229)
    expect(remove.message).toMatch(/The DELETE permission was denied on the object 'audit_entry', database 'gchub_test', schema 'tower'/)

    expect(await refusal(sql`TRUNCATE TABLE tower.audit_entry`.execute(app))).toMatchObject({ number: 1088 })
  })

  it('inserts an export record, but cannot update or delete it', async () => {
    await app.insertInto('tower.point').values(pointRow()).execute()
    await app.insertInto('tower.zone').values(zoneRow()).execute()
    const finding = findingRow('H-00001')
    await app.insertInto('tower.finding').values(finding).execute()
    const entry = auditRow()
    await app.insertInto('tower.audit_entry').values(entry).execute()
    const record = exportRow(finding.finding_id, entry.audit_id, 1)
    await app.insertInto('tower.evidence_export').values(record).execute()

    const update = await refusal(app.updateTable('tower.evidence_export').set({ reason: 'cambio' }).where('export_id', '=', record.export_id).execute())
    expect(update.number).toBe(229)
    expect(update.message).toMatch(/The UPDATE permission was denied on the object 'evidence_export', database 'gchub_test', schema 'tower'/)

    const remove = await refusal(app.deleteFrom('tower.evidence_export').where('export_id', '=', record.export_id).execute())
    expect(remove.number).toBe(229)
    expect(remove.message).toMatch(/The DELETE permission was denied on the object 'evidence_export', database 'gchub_test', schema 'tower'/)
  })

  it('reads the applied migrations, but cannot change them or read the lock table', async () => {
    const names = await sql<{ name: string }>`SELECT name FROM migration.kysely_migration`.execute(app)
    expect(names.rows.map(row => row.name)).toContain(LATEST_MIGRATION)

    const insert = await refusal(sql`INSERT INTO migration.kysely_migration (name, timestamp) VALUES (N'9999_probe', N'x')`.execute(app))
    expect(insert.number).toBe(229)
    expect(insert.message).toMatch(/The INSERT permission was denied on the object 'kysely_migration', database 'gchub_test', schema 'migration'/)

    const update = await refusal(sql`UPDATE migration.kysely_migration SET name = N'9999_probe'`.execute(app))
    expect(update.number).toBe(229)

    const remove = await refusal(sql`DELETE FROM migration.kysely_migration`.execute(app))
    expect(remove.number).toBe(229)

    const lock = await refusal(sql`SELECT * FROM migration.kysely_migration_lock`.execute(app))
    expect(lock.number).toBe(229)
    expect(lock.message).toMatch(/The SELECT permission was denied on the object 'kysely_migration_lock', database 'gchub_test', schema 'migration'/)

    const { rows } = await sql<{ n: number }>`SELECT COUNT(*) AS n FROM sys.tables WHERE schema_id = SCHEMA_ID(N'migration')`.execute(app)
    expect(rows[0]?.n).toBe(1)
    // The owner sees both: the count above is a permission, not a missing table.
    const asOwner = await sql<{ n: number }>`SELECT COUNT(*) AS n FROM sys.tables WHERE schema_id = SCHEMA_ID(N'migration')`.execute(owner)
    expect(asOwner.rows[0]?.n).toBe(2)
  })

  it('keeps the grant after a second migrateToLatest', async () => {
    await migrateToLatest(owner)
    expect(await appliedMigration(app)).toBe(LATEST_MIGRATION)
  })
})

describe('appliedMigration with the app login', () => {
  it('returns the newest applied migration after migrating', async () => {
    expect(await appliedMigration(app)).toBe(LATEST_MIGRATION)
  })

  it('passes the schema check of the startup, and fails it for another build', async () => {
    expect(await checkSchemaVersion(app)).toEqual({ ok: true, migration: LATEST_MIGRATION })
    expect(await checkSchemaVersion(app, '0099_future')).toEqual({ ok: false, reason: 'mismatch', expected: '0099_future', applied: LATEST_MIGRATION })
  })

  it('returns null, without throwing, when the table has no rows', async () => {
    const { rows } = await sql<{ name: string, timestamp: string }>`SELECT name, timestamp FROM migration.kysely_migration`.execute(owner)
    await sql`DELETE FROM migration.kysely_migration`.execute(owner)
    try {
      expect(await appliedMigration(app)).toBeNull()
    }
    finally {
      for (const row of rows) await sql`INSERT INTO migration.kysely_migration (name, timestamp) VALUES (${row.name}, ${row.timestamp})`.execute(owner)
    }
  })

  it('rejects with DatabaseNotMigratedError when the table does not exist', async () => {
    await wipeTestDatabase(owner)
    try {
      await expect(appliedMigration(app)).rejects.toBeInstanceOf(DatabaseNotMigratedError)
      await expect(appliedMigration(app)).rejects.toThrow(/not migrated/)
      // The startup keeps the data closed and retries (ADR 0025 section 9).
      expect(await checkSchemaVersion(app)).toEqual({ ok: false, reason: 'not_migrated', expected: LATEST_MIGRATION, applied: null })
    }
    finally {
      await migrateToLatest(owner)
    }
  })
})

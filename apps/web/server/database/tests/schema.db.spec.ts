// The tables in the database match schema.ts (TABLE_COLUMNS), and the general rules of the data model hold
// (docs/dashboards/tower/09_modelo_de_datos.md section 1): collation, no varchar, datetime2(3), JSON checks, source.
import { sql } from 'kysely'
import type { Kysely } from 'kysely'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Database } from '../schema'
import { TABLE_COLUMNS } from '../schema'
import { deleteOrderIsComplete, migrateToLatest, ownerDb } from './helpers'

interface ColumnInfo {
  table: string
  column: string
  type: string
  length: number | null
  precision: number | null
  collation: string | null
}

let owner: Kysely<Database>
let columns: ColumnInfo[]

beforeAll(async () => {
  owner = ownerDb()
  await migrateToLatest(owner)
  const { rows } = await sql<ColumnInfo>`
    SELECT TABLE_NAME AS [table], COLUMN_NAME AS [column], DATA_TYPE AS type, CHARACTER_MAXIMUM_LENGTH AS length,
           DATETIME_PRECISION AS precision, COLLATION_NAME AS collation
    FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = N'tower' ORDER BY TABLE_NAME, ORDINAL_POSITION`.execute(owner)
  columns = rows
})

afterAll(async () => {
  await owner?.destroy()
})

describe('schema tower', () => {
  it('has exactly the tables and columns of schema.ts, in the same order', () => {
    const actual: Record<string, string[]> = {}
    for (const { table, column } of columns) (actual[`tower.${table}`] ??= []).push(column)
    const expected = Object.fromEntries(Object.entries(TABLE_COLUMNS).map(([table, list]) => [table, [...list]]))
    expect(Object.keys(actual).sort()).toEqual(Object.keys(expected).sort())
    expect(actual).toEqual(expected)
  })

  it('uses the UTF-8 collation of the model for the database', async () => {
    const { rows } = await sql<{ collation: string }>`SELECT CONVERT(nvarchar(128), DATABASEPROPERTYEX(DB_NAME(), 'Collation')) AS collation`.execute(owner)
    expect(rows[0]?.collation).toBe('Latin1_General_100_CI_AS_SC_UTF8')
  })

  it('never uses varchar, char, text, datetime or a date-time type other than datetime2(3)', () => {
    const forbidden = columns.filter(c => ['varchar', 'char', 'text', 'ntext', 'datetime', 'smalldatetime', 'datetimeoffset'].includes(c.type))
    expect(forbidden).toEqual([])
    const instants = columns.filter(c => c.type === 'datetime2')
    expect(instants.length).toBeGreaterThan(40)
    expect(instants.filter(c => c.precision !== 3)).toEqual([])
  })

  it('compares identifiers and enumerations exactly (binary collation)', () => {
    const idLike = columns.filter(c => (c.type === 'nvarchar' || c.type === 'nchar') && (/_id$|^sub$|_sub$|^source$|^code$|^kind$|^status$|^shift$|^condition$/.test(c.column)))
    expect(idLike.length).toBeGreaterThan(50)
    // Columns that the data model leaves with the database collation although the name looks like an id or an enum.
    const exceptions = new Set(['audit_entry.target_id', 'finding_trace.actor_id', 'incident.sla_tbd_id', 'report_schedule_version.tbd_id', 'maintenance.kind', 'maintenance.status'])
    const wrong = idLike.filter(c => c.collation !== 'Latin1_General_100_BIN2' && !exceptions.has(`${c.table}.${c.column}`))
    expect(wrong).toEqual([])
  })

  it('checks every JSON column with ISJSON', async () => {
    const { rows } = await sql<{ table: string, definition: string }>`
      SELECT OBJECT_NAME(parent_object_id) AS [table], definition FROM sys.check_constraints
      WHERE SCHEMA_NAME(schema_id) = N'tower' AND definition LIKE N'%isjson%'`.execute(owner)
    const checked = new Set(rows.map(row => `${row.table}.${/isjson\(\[(\w+)\]\)/i.exec(row.definition)?.[1]}`))
    const maxColumns = columns.filter(c => c.type === 'nvarchar' && c.length === -1).map(c => `${c.table}.${c.column}`)
    expect(maxColumns.length).toBe(rows.length)
    expect(maxColumns.filter(name => !checked.has(name))).toEqual([])
  })

  it('checks the values of every source column', async () => {
    const { rows } = await sql<{ table: string }>`
      SELECT OBJECT_NAME(parent_object_id) AS [table] FROM sys.check_constraints
      WHERE SCHEMA_NAME(schema_id) = N'tower' AND name LIKE N'ck[_]%[_]source'`.execute(owner)
    const withSource = columns.filter(c => c.column === 'source').map(c => c.table).sort()
    expect(rows.map(row => row.table).sort()).toEqual(withSource)
  })

  it('has no foreign key from finding.camera_id (contract v2 changes the camera ids)', async () => {
    const { rows } = await sql<{ name: string }>`
      SELECT fk.name FROM sys.foreign_key_columns fkc
      JOIN sys.foreign_keys fk ON fk.object_id = fkc.constraint_object_id
      WHERE fkc.parent_object_id = OBJECT_ID(N'tower.finding') AND COL_NAME(fkc.parent_object_id, fkc.parent_column_id) = N'camera_id'`.execute(owner)
    expect(rows).toEqual([])
  })

  it('lists every table in the cleanup order of the tests', () => {
    expect(deleteOrderIsComplete()).toBe(true)
  })
})

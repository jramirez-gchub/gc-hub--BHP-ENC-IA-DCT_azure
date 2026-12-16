// Database model as DBML and SVG (docs/base-de-datos). The files are generated from the migrations, so they cannot
// drift: this test runs every migration against a driver that only records the SQL, rebuilds the schema `tower` from
// that SQL and compares the result with the files in docs/. The descriptions come from the data model document
// (docs/dashboards/tower/09_modelo_de_datos.md).
//
// After a change to a migration or to the data model document, update the files:
//   pnpm --filter web exec vitest run server/database/tests/db-model.spec.ts -u
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { DummyDriver, Kysely, MssqlAdapter, MssqlIntrospector, MssqlQueryCompiler } from 'kysely'
import { describe, expect, it } from 'vitest'
import { MIGRATIONS } from '../migrations'
import { TABLE_COLUMNS, TABLE_PRIVILEGES } from '../schema'

const REPO = fileURLToPath(new URL('../../../../../', import.meta.url))
const DOCS = `${REPO}docs/base-de-datos/`
const DATA_MODEL_DOC = 'docs/dashboards/tower/09_modelo_de_datos.md'
const SCHEMA = 'tower'

interface Column { name: string, type: string, nullable: boolean, identity: boolean, binary: boolean, note: string }
interface Key { name: string, columns: string[] }
interface ForeignKey extends Key { refTable: string, refColumns: string[] }
interface Index extends Key { unique: boolean, clustered: boolean, where?: string }
interface Table {
  schema: string
  name: string
  columns: Column[]
  primaryKey?: Key & { clustered: boolean }
  uniques: Key[]
  foreignKeys: ForeignKey[]
  checks: { name: string, expression: string }[]
  indexes: Index[]
  group: string
  note: string
}
interface Group { key: string, title: string }
interface Model { tables: Table[], groups: Group[], migrations: string[] }

// ---- 1. SQL of the migrations ----

/** Runs every migration `up`, in order, against a driver that executes nothing. Returns the SQL text it sent. */
async function recordMigrationSql(): Promise<string[]> {
  const statements: string[] = []
  const db = new Kysely<unknown>({
    dialect: {
      createAdapter: () => new MssqlAdapter(),
      createDriver: () => new DummyDriver(),
      createIntrospector: database => new MssqlIntrospector(database),
      createQueryCompiler: () => new MssqlQueryCompiler(),
    },
    log: (event) => {
      if (event.level === 'query') statements.push(event.query.sql)
    },
  })
  for (const name of Object.keys(MIGRATIONS).sort()) await MIGRATIONS[name]!.up(db)
  await db.destroy()
  return statements.map(statement => statement.replace(/\s+/g, ' ').trim())
}

/** Splits a text at the commas outside parentheses and outside N'...' literals. */
function splitTopLevel(text: string): string[] {
  const parts: string[] = []
  let depth = 0
  let quoted = false
  let current = ''
  for (const char of text) {
    if (char === '\'') quoted = !quoted
    if (!quoted && char === '(') depth++
    if (!quoted && char === ')') depth--
    if (!quoted && depth === 0 && char === ',') {
      parts.push(current.trim())
      current = ''
      continue
    }
    current += char
  }
  if (current.trim() !== '') parts.push(current.trim())
  return parts
}

const list = (text: string): string[] => text.split(',').map(part => part.trim())

function parseCreateTable(schema: string, name: string, body: string): Table {
  const table: Table = { schema, name, columns: [], uniques: [], foreignKeys: [], checks: [], indexes: [], group: '', note: '' }
  for (const part of splitTopLevel(body)) {
    let match = /^CONSTRAINT (\w+) PRIMARY KEY(?: (NONCLUSTERED|CLUSTERED))? \(([^)]*)\)$/.exec(part)
    if (match) {
      table.primaryKey = { name: match[1]!, columns: list(match[3]!), clustered: match[2] !== 'NONCLUSTERED' }
      continue
    }
    match = /^CONSTRAINT (\w+) UNIQUE \(([^)]*)\)$/.exec(part)
    if (match) {
      table.uniques.push({ name: match[1]!, columns: list(match[2]!) })
      continue
    }
    match = /^CONSTRAINT (\w+) FOREIGN KEY \(([^)]*)\) REFERENCES (\w+)\.(\w+) \(([^)]*)\)$/.exec(part)
    if (match) {
      table.foreignKeys.push({ name: match[1]!, columns: list(match[2]!), refTable: match[4]!, refColumns: list(match[5]!) })
      continue
    }
    match = /^CONSTRAINT (\w+) CHECK (.*)$/.exec(part)
    if (match) {
      table.checks.push({ name: match[1]!, expression: match[2]! })
      continue
    }
    match = /^(\w+) (\w+(?:\([^)]*\))?)(.*)$/.exec(part)
    if (!match) throw new Error(`unknown part of ${name}: ${part}`)
    const rest = match[3]!
    const check = /CONSTRAINT (\w+) CHECK (.*)$/.exec(rest)
    if (check) table.checks.push({ name: check[1]!, expression: check[2]! })
    table.columns.push({
      name: match[1]!,
      type: match[2]!,
      nullable: !/NOT NULL/.test(rest),
      identity: /IDENTITY\(/.test(rest),
      binary: /COLLATE \w*BIN2/.test(rest),
      note: '',
    })
  }
  return table
}

/** Rebuilds the final tables from the recorded SQL: CREATE TABLE, CREATE INDEX and ALTER SCHEMA ... TRANSFER. */
function buildTables(statements: string[]): Table[] {
  const tables = new Map<string, Table>()
  for (const statement of statements) {
    let match = /^CREATE TABLE (\w+)\.(\w+) \((.*)\)$/.exec(statement)
    if (match) {
      tables.set(match[2]!, parseCreateTable(match[1]!, match[2]!, match[3]!))
      continue
    }
    match = /^CREATE (UNIQUE )?(CLUSTERED )?INDEX (\w+) ON \w+\.(\w+) \(([^)]*)\)(?: WHERE (.*))?$/.exec(statement)
    if (match) {
      tables.get(match[4]!)!.indexes.push({
        name: match[3]!,
        unique: match[1] !== undefined,
        clustered: match[2] !== undefined,
        columns: list(match[5]!),
        ...(match[6] === undefined ? {} : { where: match[6] }),
      })
      continue
    }
    match = /^ALTER SCHEMA (\w+) TRANSFER \w+\.(\w+)$/.exec(statement)
    if (match) {
      tables.get(match[2]!)!.schema = match[1]!
      continue
    }
    // ALTER TABLE ... ADD <columns>: the new columns go after the existing ones, as in the database.
    match = /^ALTER TABLE \w+\.(\w+) ADD (.*)$/.exec(statement)
    if (match) tables.get(match[1]!)!.columns.push(...parseCreateTable(SCHEMA, match[1]!, match[2]!).columns)
  }
  return [...tables.values()].filter(table => table.schema === SCHEMA)
}

// ---- 2. Descriptions from the data model document ----

function slug(text: string): string {
  return text.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '')
}

/** Reads groups (sections 3 to 9), the purpose of each table and the meaning of each column. */
function readDataModelDoc(tables: Table[]): Group[] {
  const byName = new Map(tables.map(table => [table.name, table]))
  const groups: Group[] = []
  let group: Group | undefined
  let current: Table[] = []
  for (const line of readFileSync(`${REPO}${DATA_MODEL_DOC}`, 'utf8').split('\n')) {
    const section = /^## \d+\. (.+)$/.exec(line)
    if (section) {
      group = { key: slug(section[1]!), title: section[1]! }
      current = []
      continue
    }
    const heading = /^### [\d.]+ (.+)$/.exec(line)
    if (heading && group) {
      current = [...heading[1]!.matchAll(/`tower\.(\w+)`/g)].map(m => byName.get(m[1]!)).filter(t => t !== undefined)
      if (current.length > 0 && !groups.includes(group)) groups.push(group)
      for (const table of current) table.group = group.key
      continue
    }
    const subTable = /^`(\w+)`:$/.exec(line)
    if (subTable && byName.has(subTable[1]!)) {
      current = [byName.get(subTable[1]!)!]
      continue
    }
    const purpose = /^Propósito: (.+)$/.exec(line)
    if (purpose) {
      for (const table of current) table.note = purpose[1]!.charAt(0).toUpperCase() + purpose[1]!.slice(1)
      continue
    }
    const row = /^\| (`[^|]+) \|([^|]+)\|([^|]+)\|(.*)\|$/.exec(line)
    if (row && current.length === 1) {
      const meaning = row[4]!.trim()
      for (const name of [...row[1]!.matchAll(/`(\w+)`/g)].map(m => m[1]!)) {
        const column = current[0]!.columns.find(c => c.name === name)
        if (column && column.note === '') column.note = meaning
      }
    }
  }
  const other: Group = { key: 'borde', title: 'Borde' }
  if (tables.some(table => table.group === '')) groups.push(other)
  for (const table of tables) if (table.group === '') table.group = other.key
  return groups
}

async function buildModel(): Promise<Model> {
  const tables = buildTables(await recordMigrationSql())
  const groups = readDataModelDoc(tables)
  const order = new Map(groups.map((group, index) => [group.key, index]))
  tables.sort((a, b) => order.get(a.group)! - order.get(b.group)!)
  return { tables, groups, migrations: Object.keys(MIGRATIONS).sort() }
}

// ---- 3. DBML ----

const quote = (text: string): string => `'${text.replace(/\\/g, '\\\\').replace(/'/g, '\\\'')}'`
const columnsOf = (columns: string[]): string => (columns.length === 1 ? columns[0]! : `(${columns.join(', ')})`)
const BIN2_NOTE = 'Intercalación BIN2.'
/** Column names that are also DBML keywords: they go between double quotes. */
const DBML_KEYWORDS = new Set(['note', 'indexes', 'checks', 'ref', 'enum', 'table', 'project'])

function toDbml(model: Model): string {
  const out: string[] = []
  out.push('// Modelo de la base de datos de GC-HUB: esquema `tower` de SQL Server (ADR 0025).')
  out.push('// Archivo generado por apps/web/server/database/tests/db-model.spec.ts desde las migraciones. No lo edites a mano.')
  out.push('// Para actualizarlo: pnpm --filter web exec vitest run server/database/tests/db-model.spec.ts -u')
  out.push('')
  out.push('Project gchub {')
  out.push('  database_type: \'SQL Server\'')
  out.push(`  Note: ${quote(`Esquema tower de la Torre de Control HSS. Migraciones: ${model.migrations.join(', ')}. Descripciones: ${DATA_MODEL_DOC}. El esquema migration tiene las tablas del migrador de Kysely.`)}`)
  out.push('}')
  for (const group of model.groups) {
    out.push('', `// ---- ${group.title} ----`)
    for (const table of model.tables.filter(t => t.group === group.key)) {
      out.push('', `Table ${table.schema}.${table.name} {`)
      const singlePk = table.primaryKey?.columns.length === 1 ? table.primaryKey.columns[0] : undefined
      const singleUnique = new Set(table.uniques.filter(u => u.columns.length === 1).map(u => u.columns[0]!))
      for (const column of table.columns) {
        const settings: string[] = []
        if (column.name === singlePk) settings.push('pk')
        if (column.identity) settings.push('increment')
        if (singleUnique.has(column.name)) settings.push('unique')
        settings.push(column.nullable ? 'null' : 'not null')
        const note = [column.note, column.binary ? BIN2_NOTE : ''].filter(Boolean).join(' ')
        if (note !== '') settings.push(`note: ${quote(note)}`)
        out.push(`  ${DBML_KEYWORDS.has(column.name) ? `"${column.name}"` : column.name} ${column.type} [${settings.join(', ')}]`)
      }
      const indexes: string[] = []
      if (table.primaryKey && singlePk === undefined) indexes.push(`    ${columnsOf(table.primaryKey.columns)} [pk, name: ${quote(table.primaryKey.name)}]`)
      for (const unique of table.uniques) {
        if (unique.columns.length > 1) indexes.push(`    ${columnsOf(unique.columns)} [unique, name: ${quote(unique.name)}]`)
      }
      for (const index of table.indexes) {
        const settings = [...(index.unique ? ['unique'] : []), `name: ${quote(index.name)}`]
        const notes = [index.clustered ? 'Índice clustered.' : '', index.where ? `Filtrado: WHERE ${index.where}.` : ''].filter(Boolean)
        if (notes.length > 0) settings.push(`note: ${quote(notes.join(' '))}`)
        indexes.push(`    ${columnsOf(index.columns)} [${settings.join(', ')}]`)
      }
      if (indexes.length > 0) out.push('', '  indexes {', ...indexes, '  }')
      const tableNotes = [table.note]
      if (TABLE_PRIVILEGES[`tower.${table.name}` as keyof typeof TABLE_PRIVILEGES] === 'insert-only') {
        tableNotes.push('La aplicación solo inserta: tower_app tiene DENY UPDATE, DELETE (ADR 0025, sección 6).')
      }
      if (table.primaryKey && !table.primaryKey.clustered) tableNotes.push(`Clave primaria ${table.primaryKey.name} no clustered.`)
      if (table.checks.length > 0) tableNotes.push(`Restricciones CHECK: ${table.checks.map(c => `${c.name} ${c.expression}`).join('; ')}.`)
      out.push('', `  Note: ${quote(tableNotes.filter(Boolean).join(' '))}`, '}')
    }
  }
  out.push('', '// ---- Relaciones ----', '')
  for (const table of model.tables) {
    for (const fk of table.foreignKeys) {
      const oneToOne = table.primaryKey !== undefined && table.primaryKey.columns.join() === fk.columns.join()
      out.push(`Ref ${fk.name}: ${table.schema}.${table.name}.${columnsOf(fk.columns)} ${oneToOne ? '-' : '>'} ${table.schema}.${fk.refTable}.${columnsOf(fk.refColumns)}`)
    }
  }
  out.push('', ...model.groups.map(group => `TableGroup ${group.key} {\n${model.tables.filter(t => t.group === group.key).map(t => `  ${t.schema}.${t.name}`).join('\n')}\n}\n`))
  return `${out.join('\n').trimEnd()}\n`
}

// ---- 4. SVG ----

const CHAR = 7.2 // width of one character of 12px monospace
const ROW = 18
const HEAD = 30
const GUTTER = 24
const COL_GAP = 84
const GROUP_LABEL = 22
const TABLE_GAP = 18
const MARGIN = 64
const TOP = 92
const COLORS = {
  bg: '#ffffff', ink: '#1b2430', muted: '#5b6675', line: '#c9d1db', head: '#eef3fa', group: '#1f5fae', pk: '#1f5fae', fk: '#a05a00', link: '#7d8796',
}

interface Row { name: string, type: string, pk: boolean, fk: boolean, target?: string, muted?: boolean }
interface Box { table: Table, rows: Row[], x: number, y: number, width: number, height: number, column: number }

const escapeXml = (text: string): string => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

function rowsOf(table: Table, compact: boolean): Row[] {
  const pk = new Set(table.primaryKey?.columns ?? [])
  const fk = new Set(table.foreignKeys.flatMap(key => key.columns))
  const target = new Map(table.foreignKeys.flatMap(key => key.columns.map(column => [column, key.refTable] as const)))
  const rows: Row[] = table.columns.map(c => ({
    name: c.name, type: c.type, pk: pk.has(c.name), fk: fk.has(c.name), ...(target.has(c.name) ? { target: target.get(c.name)! } : {}),
  }))
  if (!compact) return rows
  const keys = rows.filter(row => row.pk || row.fk)
  const others = rows.length - keys.length
  return others === 0 ? keys : [...keys, { name: `+ ${others} columnas`, type: '', pk: false, fk: false, muted: true }]
}

function layout(model: Model, compact: boolean, columns: number): { boxes: Box[], labels: { x: number, y: number, text: string }[], width: number, height: number } {
  const items = model.tables.map((table) => {
    const rows = rowsOf(table, compact)
    const chars = Math.max(table.name.length + 2, ...rows.map(row => row.name.length + (row.target ? row.target.length + 3 : 0) + row.type.length + 3))
    return { table, rows, chars, height: HEAD + rows.length * ROW + 8 }
  })
  const total = items.reduce((sum, item) => sum + item.height + TABLE_GAP, 0) + model.groups.length * GROUP_LABEL
  const target = total / columns
  const placed: { item: typeof items[number], column: number, y: number, label?: string }[] = []
  let column = 0
  let y = 0
  // Whole groups go to one column. Only a group taller than a column splits, between two of its tables.
  for (const group of model.groups) {
    const members = items.filter(item => item.table.group === group.key)
    const height = members.reduce((sum, item) => sum + item.height + TABLE_GAP, GROUP_LABEL)
    if (y > 0 && y + height > target * 1.12 && column < columns - 1) {
      column++
      y = 0
    }
    members.forEach((item, index) => {
      if (index > 0 && y + item.height > target * 1.12 && column < columns - 1) {
        column++
        y = 0
      }
      const label = index === 0 || y === 0 ? group.title : undefined
      if (label) y += GROUP_LABEL
      placed.push({ item, column, y, ...(label ? { label } : {}) })
      y += item.height + TABLE_GAP
    })
  }
  const widths = Array.from({ length: columns }, (_, c) =>
    Math.max(0, ...placed.filter(p => p.column === c).map(p => p.item.chars)) * CHAR + GUTTER + 24)
  const xs = widths.map((_, c) => MARGIN + widths.slice(0, c).reduce((sum, w) => sum + w + COL_GAP, 0))
  const boxes: Box[] = []
  const labels: { x: number, y: number, text: string }[] = []
  for (const p of placed) {
    if (p.label) labels.push({ x: xs[p.column]!, y: TOP + p.y - 8, text: p.label })
    boxes.push({ table: p.item.table, rows: p.item.rows, x: xs[p.column]!, y: TOP + p.y, width: widths[p.column]!, height: p.item.height, column: p.column })
  }
  const width = xs[columns - 1]! + widths[columns - 1]! + MARGIN
  const height = Math.max(...boxes.map(b => b.y + b.height)) + MARGIN
  return { boxes, labels, width, height }
}

const rowY = (box: Box, name: string): number => {
  const index = box.rows.findIndex(row => row.name === name)
  return box.y + HEAD + (index < 0 ? 0 : index) * ROW + ROW / 2 + 2
}

function toSvg(model: Model, compact: boolean): string {
  const { boxes, labels, width, height } = layout(model, compact, 6)
  const byName = new Map(boxes.map(box => [box.table.name, box]))
  const links: string[] = []
  for (const box of boxes) {
    for (const fk of box.table.foreignKeys) {
      const target = byName.get(fk.refTable)!
      // A line to a far column would pass under the tables in between: the FK row names its table instead.
      if (Math.abs(target.column - box.column) > 1) continue
      const y1 = rowY(box, fk.columns[0]!)
      const y2 = rowY(target, fk.refColumns[0]!)
      let d: string
      if (target.column === box.column) {
        const x = box.x
        const bend = 26 + Math.min(40, Math.abs(y2 - y1) / 12)
        d = `M${x} ${y1}C${x - bend} ${y1} ${x - bend} ${y2} ${x} ${y2}`
      }
      else {
        const leftward = target.column < box.column
        const x1 = leftward ? box.x : box.x + box.width
        const x2 = leftward ? target.x + target.width : target.x
        const mid = (x1 + x2) / 2
        d = `M${x1} ${y1}C${mid} ${y1} ${mid} ${y2} ${x2} ${y2}`
      }
      links.push(`<path class="ln" d="${d}"><title>${escapeXml(`${fk.name}: ${box.table.name}.${fk.columns.join(', ')} → ${fk.refTable}.${fk.refColumns.join(', ')}`)}</title></path>`)
    }
  }
  const parts: string[] = []
  for (const box of boxes) {
    const t = box.table
    parts.push(`<g><title>${escapeXml(`tower.${t.name}: ${t.note}`)}</title>`)
    parts.push(`<rect class="bx" x="${box.x}" y="${box.y}" width="${box.width}" height="${box.height}" rx="6"/>`)
    parts.push(`<path class="hd" d="M${box.x} ${box.y + HEAD}V${box.y + 6}a6 6 0 0 1 6 -6H${box.x + box.width - 6}a6 6 0 0 1 6 6V${box.y + HEAD}Z"/>`)
    parts.push(`<text class="tn" x="${box.x + 10}" y="${box.y + 20}">${t.name}</text>`)
    box.rows.forEach((row, index) => {
      const y = box.y + HEAD + index * ROW + 14
      if (row.pk) parts.push(`<text class="pk" x="${box.x + 6}" y="${y}">PK</text>`)
      else if (row.fk) parts.push(`<text class="fk" x="${box.x + 6}" y="${y}">FK</text>`)
      parts.push(`<text class="${row.muted ? 'mt' : 'cn'}" x="${box.x + GUTTER + 6}" y="${y}">${escapeXml(row.name)}${row.target ? `<tspan class="to"> → ${row.target}</tspan>` : ''}</text>`)
      if (row.type) parts.push(`<text class="ty" x="${box.x + box.width - 8}" y="${y}">${escapeXml(row.type)}</text>`)
    })
    parts.push('</g>')
  }
  const title = compact ? 'Modelo de datos: esquema tower (claves y relaciones)' : 'Modelo de datos: esquema tower (todas las columnas)'
  const subtitle = `${model.tables.length} tablas de SQL Server · generado desde las migraciones ${model.migrations[0]} a ${model.migrations.at(-1)} · PK clave primaria · FK clave foránea (→ tabla destino)`
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${Math.ceil(width)} ${Math.ceil(height)}" width="${Math.ceil(width)}" height="${Math.ceil(height)}" role="img" aria-label="${escapeXml(title)}">
<style>
text{font-family:ui-monospace,Menlo,Consolas,'DejaVu Sans Mono',monospace;font-size:12px;fill:${COLORS.ink}}
.tt{font-family:system-ui,'Segoe UI',sans-serif;font-size:20px;font-weight:600}
.st{font-family:system-ui,'Segoe UI',sans-serif;font-size:13px;fill:${COLORS.muted}}
.gl{font-family:system-ui,'Segoe UI',sans-serif;font-size:12px;font-weight:600;fill:${COLORS.group};letter-spacing:.06em;text-transform:uppercase}
.bx{fill:${COLORS.bg};stroke:${COLORS.line};stroke-width:1.2}
.hd{fill:${COLORS.head}}
.tn{font-weight:700;font-size:13px}
.ty{fill:${COLORS.muted};text-anchor:end}
.mt{fill:${COLORS.muted};font-style:italic}
.pk{fill:${COLORS.pk};font-size:10px;font-weight:700}
.fk{fill:${COLORS.fk};font-size:10px;font-weight:700}
.to{fill:${COLORS.fk}}
.ln{fill:none;stroke:${COLORS.link};stroke-width:1.3;opacity:.85}
</style>
<rect width="100%" height="100%" fill="${COLORS.bg}"/>
<text class="tt" x="${MARGIN}" y="38">${escapeXml(title)}</text>
<text class="st" x="${MARGIN}" y="60">${escapeXml(subtitle)}</text>
${links.join('\n')}
${labels.map(label => `<text class="gl" x="${label.x}" y="${label.y}">${escapeXml(label.text)}</text>`).join('\n')}
${parts.join('\n')}
</svg>
`
}

// ---- 5. Tests ----

describe('database model files (docs/base-de-datos)', async () => {
  const model = await buildModel()

  it('rebuilds every table of schema.ts with the same columns', () => {
    const fromMigrations = Object.fromEntries(model.tables.map(t => [`tower.${t.name}`, t.columns.map(c => c.name)]))
    expect(fromMigrations).toEqual(TABLE_COLUMNS)
  })

  it('finds a purpose for every table and a group in the data model document', () => {
    expect(model.tables.filter(t => t.group === 'borde' ? false : t.note === '').map(t => t.name)).toEqual([])
  })

  it('tower.dbml matches the migrations', async () => {
    await expect(toDbml(model)).toMatchFileSnapshot(`${DOCS}tower.dbml`)
  })

  it('tower.svg matches the migrations', async () => {
    await expect(toSvg(model, false)).toMatchFileSnapshot(`${DOCS}tower.svg`)
  })

  it('tower-resumen.svg matches the migrations', async () => {
    await expect(toSvg(model, true)).toMatchFileSnapshot(`${DOCS}tower-resumen.svg`)
  })
})

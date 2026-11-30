// Guards the lint rules against raw SQL and against imports of the migrations (AGENTS.md 5.4, ADR 0025).
// It runs ESLint through its Node API with the real config of apps/web: a rule that stops matching fails here.
import { fileURLToPath } from 'node:url'
import { ESLint } from 'eslint'
import { beforeAll, describe, expect, it } from 'vitest'

const cwd = fileURLToPath(new URL('../..', import.meta.url))
const UTILS = 'server/utils/probe.ts'
const SYNTAX = 'no-restricted-syntax'
const IMPORTS = 'no-restricted-imports'

let eslint: ESLint

async function rules(code: string, filePath: string): Promise<string[]> {
  const [result] = await eslint.lintText(code, { filePath: `${cwd}${filePath}` })
  const fatal = result?.messages.filter(message => message.fatal) ?? []
  expect(fatal, 'the probe must parse').toEqual([])
  return (result?.messages ?? []).map(message => message.ruleId ?? 'parse')
}

beforeAll(() => {
  eslint = new ESLint({ cwd })
}, 60_000)

describe('raw SQL lint rule', () => {
  const bad: [string, string][] = [
    ['sql.raw', `import { sql } from 'kysely'\nsql.raw('x')\n`],
    ['sql.lit', `import { sql } from 'kysely'\nsql.lit('x')\n`],
    ['sql.id', `import { sql } from 'kysely'\nsql.id('x')\n`],
    ['sql.ref', `import { sql } from 'kysely'\nsql.ref('x')\n`],
    ['sql.table', `import { sql } from 'kysely'\nsql.table('x')\n`],
    ['computed sql["raw"]', `import { sql } from 'kysely'\nsql["raw"]('x')\n`],
    ['computed sql[name]', `import { sql } from 'kysely'\nconst name = 'raw'\nsql[name]('x')\n`],
    ['computed template sql[`raw`]', 'import { sql } from \'kysely\'\nsql[`raw`](\'x\')\n'],
    ['computed on an alias', `const helper: any = {}\nhelper['lit']('x')\n`],
    ['destructuring const { raw } = sql', `import { sql } from 'kysely'\nconst { raw } = sql\nraw('x')\n`],
    ['alias const s = sql', `import { sql } from 'kysely'\nconst s = sql\ns.raw('x')\n`],
    ['reassignment x = sql', `import { sql } from 'kysely'\nlet x: unknown\nx = sql\n`],
    ['renamed import', `import { sql as s } from 'kysely'\ns.raw('x')\n`],
    ['namespace import', `import * as k from 'kysely'\nk.sql.raw('x')\n`],
    ['CompiledQuery.raw', `import { CompiledQuery } from 'kysely'\nCompiledQuery.raw('x')\n`],
    ['renamed CompiledQuery', `import { CompiledQuery as C } from 'kysely'\nC.raw('x')\n`],
    ['eb.fn with a variable name', `declare const eb: any\ndeclare const name: string\neb.fn(name, [])\n`],
    ['eb.fn with a template name', 'declare const eb: any\ndeclare const name: string\neb.fn(`f_${name}`, [])\n'],
    ['eb.fn.agg with a variable name', `declare const eb: any\ndeclare const name: string\neb.fn.agg(name, [])\n`],
    ['destructured fn', `declare const eb: any\nconst { fn } = eb\nfn('lower', [])\n`],
    ['db.dynamic', `declare const db: any\ndb.dynamic.ref('x')\n`],
    ['computed db["dynamic"]', `declare const db: any\ndb['dynamic'].ref('x')\n`],
  ]

  it.each(bad)('reports %s outside the migrations', async (_name, code) => {
    expect(await rules(code, UTILS)).toContain(SYNTAX)
  })

  const good: [string, string][] = [
    ['the sql template tag with an interpolated value', `import { sql } from 'kysely'\ndeclare const id: string\nsql\`SELECT * FROM tower.point WHERE point_id = \${id}\`\n`],
    ['eb.fn.count', `declare const eb: any\neb.fn.count('x')\n`],
    ['eb.fn with a literal name', `declare const eb: any\neb.fn('lower', ['x'])\n`],
    ['eb.fn.agg with a literal name', `declare const eb: any\neb.fn.agg('count', ['x'])\n`],
    ['a local function parameter named fn', `export function run(fn: () => void) {\n  fn()\n}\n`],
    ['vi.fn in a test helper', `declare const vi: any\nvi.fn()\n`],
  ]

  it.each(good)('accepts %s', async (_name, code) => {
    expect(await rules(code, UTILS)).not.toContain(SYNTAX)
  })

  it('accepts sql.raw in a migration', async () => {
    const code = `import { sql } from 'kysely'\nsql.raw('x')\nsql['id']('y')\n`
    expect(await rules(code, 'server/database/migrations/0099_probe.ts')).not.toContain(SYNTAX)
  })
})

describe('import of the migrations', () => {
  const code = `import { LATEST_MIGRATION } from '../database/migrations'\nexport const x = LATEST_MIGRATION\n`

  it('is reported in server code and in a handler test', async () => {
    expect(await rules(code, UTILS)).toContain(IMPORTS)
    expect(await rules(code, 'server/tests/probe.spec.ts')).toContain(IMPORTS)
    expect(await rules(`import m from '~~/server/database/migrations/index'\nexport default m\n`, 'server/api/probe.get.ts')).toContain(IMPORTS)
  })

  it.each([
    'server/database/migrate.ts',
    'server/database/schema-version.ts',
    'server/database/migrations/0099_probe.ts',
    'server/database/tests/probe.db.spec.ts',
  ])('is accepted in %s', async (filePath) => {
    expect(await rules(code, filePath)).not.toContain(IMPORTS)
  })

  it('keeps the rule that production code does not import test helpers', async () => {
    expect(await rules(`import { x } from '../tests/helpers'\nexport { x }\n`, UTILS)).toContain(IMPORTS)
    expect(await rules(`import { x } from './tests/helpers'\nexport { x }\n`, 'server/database/migrate.ts')).toContain(IMPORTS)
  })
})

// @ts-check
import boundaries from 'eslint-plugin-boundaries'
import withNuxt from './.nuxt/eslint.config.mjs'

const SOURCE_FILES = ['**/*.ts', '**/*.mts', '**/*.js', '**/*.mjs', '**/*.vue']
const TESTS_PATTERN = {
  group: ['**/tests', '**/tests/**'],
  message: 'Only *.spec.ts files and files of a tests folder import test helpers (ADR 0014).',
}
const MIGRATIONS_PATTERN = {
  group: ['**/migrations', '**/migrations/**'],
  message: 'Only migrate.ts, schema-version.ts, the migrations and the database tests import the migrations (ADR 0025).',
}
const MIGRATION_IMPORTERS = [
  'server/database/migrate.ts',
  'server/database/schema-version.ts',
  'server/database/migrations/**',
]
const RAW_NAMES = '/^(raw|lit|id|ref|table|dynamic)$/'
const RAW_SQL_SELECTORS = [
  {
    selector: 'MemberExpression[object.name="sql"][property.name=/^(raw|lit|id|ref|table)$/]',
    message: 'sql.raw, sql.lit, sql.id, sql.ref and sql.table are forbidden outside the migrations (AGENTS.md 5.4, ADR 0025). Pass values as parameters.',
  },
  {
    selector: `MemberExpression[object.property.name="sql"][property.name=/^(raw|lit|id|ref|table)$/]`,
    message: 'sql.raw, sql.lit, sql.id, sql.ref and sql.table are forbidden outside the migrations, also through a namespace import (AGENTS.md 5.4, ADR 0025).',
  },
  {
    selector: 'MemberExpression[computed=true][object.name="sql"]',
    message: 'Computed access to `sql` is forbidden outside the migrations (AGENTS.md 5.4, ADR 0025): it hides sql.raw.',
  },
  {
    selector: `MemberExpression[computed=true][property.value=${RAW_NAMES}]`,
    message: 'Computed access to raw SQL helpers is forbidden outside the migrations (AGENTS.md 5.4, ADR 0025).',
  },
  {
    selector: 'ImportSpecifier[imported.name="sql"][local.name!="sql"]',
    message: 'Do not rename the `sql` import of Kysely: the lint rules against raw SQL follow the name `sql` (AGENTS.md 5.4, ADR 0025).',
  },
  {
    selector: 'VariableDeclarator[init.name="sql"]',
    message: 'Do not alias or destructure `sql`: it hides sql.raw (AGENTS.md 5.4, ADR 0025). Use the `sql` template tag.',
  },
  {
    selector: 'AssignmentExpression[right.name="sql"]',
    message: 'Do not alias or destructure `sql`: it hides sql.raw (AGENTS.md 5.4, ADR 0025). Use the `sql` template tag.',
  },
  {
    selector: 'MemberExpression[object.name="CompiledQuery"]',
    message: 'CompiledQuery.raw is forbidden outside the migrations (AGENTS.md 5.4, ADR 0025).',
  },
  {
    selector: 'ImportSpecifier[imported.name="CompiledQuery"]',
    message: 'CompiledQuery is forbidden outside the migrations (AGENTS.md 5.4, ADR 0025).',
  },
  {
    // Kysely writes the function name into the SQL as is. A literal name is reviewable: a variable is not.
    // eb.fn.count(...) and eb.fn('lower', [...]) stay allowed.
    selector: 'CallExpression[callee.property.name="fn"][callee.object.name!="vi"]:not([arguments.0.type="Literal"])',
    message: 'The function name of eb.fn(...) must be a string literal outside the migrations (AGENTS.md 5.4, ADR 0025).',
  },
  {
    selector: 'CallExpression[callee.object.property.name="fn"][callee.property.name="agg"]:not([arguments.0.type="Literal"])',
    message: 'The function name of eb.fn.agg(...) must be a string literal outside the migrations (AGENTS.md 5.4, ADR 0025).',
  },
  {
    // A detached `fn` would escape the selectors above. Call eb.fn(...) instead.
    selector: 'ObjectPattern > Property[key.name="fn"]',
    message: 'Do not destructure `fn` from the expression builder: call eb.fn(...) with a string literal name (AGENTS.md 5.4, ADR 0025).',
  },
  {
    selector: 'MemberExpression[property.name="dynamic"]',
    message: 'The dynamic module of Kysely (db.dynamic) is forbidden outside the migrations (AGENTS.md 5.4, ADR 0025). Use fixed column names.',
  },
]

export default withNuxt(
  { ignores: ['app/components/ui/**'] },
  {
    // AGENTS.md: a layer never imports another layer.
    plugins: { boundaries },
    settings: {
      'boundaries/elements': [
        { type: 'layer', pattern: 'layers/*', capture: ['name'] },
      ],
      'import/resolver': { node: { extensions: ['.js', '.mjs', '.ts', '.vue'] } },
    },
    rules: {
      'boundaries/dependencies': ['error', {
        default: 'allow',
        policies: [{
          from: { element: { type: 'layer' } },
          disallow: { to: { element: { type: 'layer', captured: { name: '!{{ from.element.captured.name }}' } } } },
          message: 'A layer must not import another layer (AGENTS.md). Move shared code to app/, server/ or shared/.',
        }],
      }],
      'vue/no-v-html': 'error',
      'no-eval': 'error',
      'no-implied-eval': 'error',
      'no-new-func': 'error',
    },
  },
  {
    // ADR 0014: the test harness builds a session without login. Production code never imports it.
    // ADR 0025: the migrations are code of the owner login. Only the CLI, the schema version check and the database
    // tests import them. Flat config replaces a rule per file, so each block below lists every pattern it needs.
    files: SOURCE_FILES,
    ignores: ['**/tests/**', '**/*.spec.ts', ...MIGRATION_IMPORTERS],
    rules: { 'no-restricted-imports': ['error', { patterns: [TESTS_PATTERN, MIGRATIONS_PATTERN] }] },
  },
  {
    files: MIGRATION_IMPORTERS,
    ignores: ['**/tests/**', '**/*.spec.ts'],
    rules: { 'no-restricted-imports': ['error', { patterns: [TESTS_PATTERN] }] },
  },
  {
    files: ['**/tests/**', '**/*.spec.ts'],
    ignores: ['server/database/tests/**'],
    rules: { 'no-restricted-imports': ['error', { patterns: [MIGRATIONS_PATTERN] }] },
  },
  {
    // AGENTS.md 5.4 / ADR 0025 section 5.3: values travel as parameters. These Kysely helpers put text into the SQL
    // string, so they are forbidden everywhere except in the migrations, which use fixed identifiers only.
    // `sql` templates with interpolated values stay allowed: Kysely sends the values as parameters.
    // The selectors close the known ways around `sql.raw(...)`: computed access, renamed or destructured `sql`,
    // `CompiledQuery.raw` and function names that are not literals (Kysely writes `fn(name)` into the SQL as is).
    // Test: server/tests/eslint-sql-rules.spec.ts.
    files: SOURCE_FILES,
    ignores: ['server/database/migrations/**'],
    rules: { 'no-restricted-syntax': ['error', ...RAW_SQL_SELECTORS] },
  },
)

// @ts-check
import boundaries from 'eslint-plugin-boundaries'
import withNuxt from './.nuxt/eslint.config.mjs'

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
    files: ['**/*.ts', '**/*.mts', '**/*.js', '**/*.mjs', '**/*.vue'],
    ignores: ['**/tests/**', '**/*.spec.ts'],
    rules: {
      'no-restricted-imports': ['error', {
        patterns: [{
          group: ['**/tests', '**/tests/**'],
          message: 'Only *.spec.ts files and files of a tests folder import test helpers (ADR 0014).',
        }],
      }],
    },
  },
  {
    // AGENTS.md 5.4 / ADR 0025 section 5.3: values travel as parameters. These Kysely helpers put text into the SQL
    // string, so they are forbidden everywhere except in the migrations, which use fixed identifiers only.
    // `sql` templates with interpolated values stay allowed: Kysely sends the values as parameters.
    files: ['**/*.ts', '**/*.mts', '**/*.js', '**/*.mjs', '**/*.vue'],
    ignores: ['server/database/migrations/**'],
    rules: {
      'no-restricted-syntax': ['error',
        {
          selector: 'MemberExpression[object.name="sql"][property.name=/^(raw|lit|id|ref|table)$/]',
          message: 'sql.raw, sql.lit, sql.id, sql.ref and sql.table are forbidden outside the migrations (AGENTS.md 5.4, ADR 0025). Pass values as parameters.',
        },
        {
          selector: 'MemberExpression[property.name="dynamic"]',
          message: 'The dynamic module of Kysely (db.dynamic) is forbidden outside the migrations (AGENTS.md 5.4, ADR 0025). Use fixed column names.',
        },
      ],
    },
  },
)

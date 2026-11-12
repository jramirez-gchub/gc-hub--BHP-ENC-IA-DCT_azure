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
)

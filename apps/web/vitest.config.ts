import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { configDefaults, defineConfig } from 'vitest/config'

const root = fileURLToPath(new URL('.', import.meta.url))

// The handler tests use the h3 copy of Nitro (nuxt -> @nuxt/nitro-server -> nitropack -> h3), so they
// always run the h3 version of production. apps/web has no h3 dependency of its own (ADR 0014).
const fromNuxt = createRequire(createRequire(import.meta.url).resolve('nuxt/package.json'))
const fromNitroServer = createRequire(fromNuxt.resolve('@nuxt/nitro-server/package.json'))
const fromNitro = createRequire(fromNitroServer.resolve('nitropack/package.json'))
const nitroH3 = join(dirname(fromNitro.resolve('h3/package.json')), 'dist/index.mjs')

export default defineConfig({
  resolve: {
    alias: [
      { find: '#shared', replacement: fileURLToPath(new URL('./shared', import.meta.url)) },
      // Same meaning as in Nuxt: `~~` is the root of apps/web.
      { find: /^~~\//, replacement: root },
      { find: /^h3$/, replacement: nitroH3 },
    ],
  },
  test: {
    include: [
      'shared/**/*.spec.ts',
      'server/**/*.spec.ts',
      'layers/**/shared/**/*.spec.ts',
      'layers/**/server/**/*.spec.ts',
    ],
    // Integration tests need SQL Server: vitest.db.config.ts runs them (`make test-db`).
    exclude: [...configDefaults.exclude, '**/*.db.spec.ts'],
    // Nitro auto-imports as globals for the handler tests (ADR 0014).
    setupFiles: ['./server/tests/setup.ts'],
    // A busy developer machine needs more than the default 5 s for the heavy tests (seed
    // bundles, report files). A hung test still fails. Tests with their own timeout keep it.
    testTimeout: 30_000,
  },
})

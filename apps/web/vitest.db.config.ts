import { configDefaults, defineConfig } from 'vitest/config'
import unit from './vitest.config'

// Integration tests against a real SQL Server (ADR 0025 section 11): `pnpm --filter web test:db`, run by `make test-db`
// in the `db-test` service. Only `*.db.spec.ts`. The normal suite (vitest.config.ts) excludes them.
// The files share one database (`gchub_test`) and wipe it: they run one at a time.
// Same aliases (`~~`, `#shared`, the h3 of Nitro) and the same Nitro globals as the unit suite: the persistence tests
// of the tower layer run the real store, state and handlers against the database.
// Not `mergeConfig`: it would join the `include` and `exclude` lists, and the unit suite excludes `*.db.spec.ts`.
export default defineConfig({
  resolve: unit.resolve,
  test: {
    setupFiles: unit.test?.setupFiles,
    include: ['**/*.db.spec.ts'],
    exclude: [...configDefaults.exclude, '.nuxt/**', '.output/**'],
    environment: 'node',
    fileParallelism: false,
    sequence: { concurrent: false },
    testTimeout: 120_000,
    hookTimeout: 180_000,
  },
})

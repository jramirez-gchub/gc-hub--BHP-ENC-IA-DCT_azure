import { configDefaults, defineConfig } from 'vitest/config'

// Integration tests against a real SQL Server (ADR 0025 section 11): `pnpm --filter web test:db`, run by `make test-db`
// in the `db-test` service. Only `*.db.spec.ts`. The normal suite (vitest.config.ts) excludes them.
// The files share one database (`gchub_test`) and wipe it: they run one at a time.
export default defineConfig({
  test: {
    include: ['**/*.db.spec.ts'],
    exclude: [...configDefaults.exclude, '.nuxt/**', '.output/**'],
    environment: 'node',
    fileParallelism: false,
    sequence: { concurrent: false },
    testTimeout: 120_000,
    hookTimeout: 180_000,
  },
})

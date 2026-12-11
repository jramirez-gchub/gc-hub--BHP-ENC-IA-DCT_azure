import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: ['src/**/*.spec.ts'],
    // A busy developer machine needs more than the default 5 s for the heavy tests (openssl, rendering, 1-month
    // bundles). A hung test still fails. Tests with their own timeout keep it.
    testTimeout: 30_000,
  },
})

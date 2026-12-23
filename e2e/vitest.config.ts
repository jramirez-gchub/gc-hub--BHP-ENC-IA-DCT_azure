import { defineConfig } from 'vitest/config'

// Unit checks of the e2e package (impact map, area selection, versions). The browser tests run with `playwright test`.
export default defineConfig({
  test: { include: ['checks/**/*.spec.ts'] },
})

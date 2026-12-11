import { defineConfig, devices } from '@playwright/test'

// Browser tests of the Torre de Control HSS (ADR 0031). They need the stack: `make up E2E=1 OBSERVATION_PERIOD=60
// HEARTBEAT=15`. `make e2e` runs them in the Playwright image; `make e2e AREAS=p2,p5` runs some areas only.
const CI = !!process.env.CI

export default defineConfig({
  testDir: './tests',
  testMatch: '**/*.e2e.ts',
  globalSetup: './global-setup.ts',
  fullyParallel: true,
  forbidOnly: CI,
  retries: CI ? 1 : 0,
  // CI: a GitHub runner of a private repository has 2 CPUs for the stack and the browsers. With 4 workers there, the
  // development server (`nuxt dev`) does not render a page within the 10 s of `expect`; with 1 worker each test takes
  // about 4 s (e2e/README.md has the measurements). E2E_WORKERS overrides both values.
  workers: Number(process.env.E2E_WORKERS || (CI ? 1 : 4)),
  // CI: a broken stack fails almost every test. Stop after 15 failed tests, not after the 45 min of the job.
  maxFailures: CI ? 15 : 0,
  timeout: 45_000,
  expect: { timeout: 10_000 },
  reporter: [['list'], ['html', { open: 'never' }]],
  use: {
    baseURL: process.env.APP_URL ?? 'http://localhost:3100',
    locale: 'es-CL',
    timezoneId: 'America/Santiago',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'off',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } } }],
})

import { existsSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { chromium, expect, request, type FullConfig } from '@playwright/test'
import { loginAs } from './fixtures/login.ts'
import { PERSONA_NAMES, PERSONAS, storageOf } from './fixtures/personas.ts'

/**
 * The development server compiles a page at its first visit. On the 2 CPUs of a CI runner the first page of the app
 * needs more than the 5 s that `expect` waits outside a test (the `expect.timeout` of the config does not apply here).
 */
const COLD_SERVER_TIMEOUT = 90_000

/**
 * Logs in once per persona and saves the session for every test (`storageState`). A saved session that the app still
 * accepts is reused: a second run in the same minute stays under the /auth limit of 20 requests per minute.
 */
export default async function globalSetup(config: FullConfig): Promise<void> {
  const baseURL = config.projects[0]!.use.baseURL!
  const browser = await chromium.launch()
  try {
    for (const persona of PERSONA_NAMES) {
      const file = storageOf(persona)
      if (existsSync(file)) {
        const api = await request.newContext({ baseURL, storageState: file })
        const me = await api.get('/api/me')
        const valid = me.ok() && (await me.json() as { user?: { name?: string } }).user?.name === PERSONAS[persona].name
        await api.dispose()
        if (valid) continue
      }
      mkdirSync(dirname(file), { recursive: true })
      const context = await browser.newContext({ baseURL })
      const page = await context.newPage()
      await loginAs(page, persona, '/app/tower', COLD_SERVER_TIMEOUT)
      await context.storageState({ path: file })
      await context.close()
    }
    // Warm-up: with saved sessions no login runs above, and the first tests of every worker would meet a cold server
    // at the same time (10 s of `expect` are not enough).
    const context = await browser.newContext({ baseURL, storageState: storageOf('admin') })
    const page = await context.newPage()
    await page.goto('/app/tower', { timeout: COLD_SERVER_TIMEOUT })
    await expect(page.getByTestId('user-menu')).toBeVisible({ timeout: COLD_SERVER_TIMEOUT })
    await context.close()
  }
  finally {
    await browser.close()
  }
}

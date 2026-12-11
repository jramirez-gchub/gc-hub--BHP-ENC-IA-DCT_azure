import { existsSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { chromium, expect, request, type FullConfig } from '@playwright/test'
import { loginAs } from './fixtures/login.ts'
import { PERSONA_NAMES, PERSONAS, storageOf } from './fixtures/personas.ts'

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
      await loginAs(page, persona)
      await context.storageState({ path: file })
      await context.close()
    }
    // Warm-up: the development server compiles a page at its first visit. With saved sessions no login runs above, and
    // the first tests of every worker would meet a cold server at the same time (10 s of `expect` are not enough).
    const context = await browser.newContext({ baseURL, storageState: storageOf('admin') })
    const page = await context.newPage()
    await page.goto('/app/tower')
    await expect(page.getByTestId('user-menu')).toBeVisible({ timeout: 90_000 })
    await context.close()
  }
  finally {
    await browser.close()
  }
}

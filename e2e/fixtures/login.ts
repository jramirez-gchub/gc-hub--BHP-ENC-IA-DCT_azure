import { expect, type Page } from '@playwright/test'
import { PERSONAS, type Persona } from './personas.ts'

/**
 * Logs in through the user interface: login page, button of the persona on the IdP page, back to the app.
 * Each login costs 2 requests of the /auth limit (20 per minute and IP): reuse the saved sessions when possible.
 */
export async function loginAs(page: Page, persona: Persona, returnTo = '/app/tower'): Promise<void> {
  await page.goto(`/login?returnTo=${encodeURIComponent(returnTo)}`)
  await page.getByTestId('login-button').click()
  await page.getByRole('button', { name: PERSONAS[persona].button }).click()
  await page.waitForURL(url => url.pathname.startsWith(returnTo.split('?')[0]!))
  await expect(page.getByTestId('user-menu')).toContainText(PERSONAS[persona].name)
}

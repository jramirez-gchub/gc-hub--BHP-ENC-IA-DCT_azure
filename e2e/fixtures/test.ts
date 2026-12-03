import { test as base, expect } from '@playwright/test'
import { storageOf, type Persona } from './personas.ts'

export interface TowerOptions {
  /** Persona whose saved session the test uses (global-setup.ts). `null`: no session. */
  persona: Persona | null
  /**
   * Live feed (SSE). Off by default: the app allows 5 streams per user, and parallel workers share the personas. A test
   * of the live feed sets `live: true` and runs in a serial describe.
   */
  live: boolean
}

export const test = base.extend<TowerOptions>({
  persona: ['admin', { option: true }],
  live: [false, { option: true }],
  storageState: async ({ persona }, use) => {
    await use(persona ? storageOf(persona) : { cookies: [], origins: [] })
  },
  page: async ({ page, live }, use) => {
    // 204 closes the EventSource: the app retries after 5 s and shows the data of its last load.
    if (!live) await page.route('**/api/tower/stream', route => route.fulfill({ status: 204 }))
    await use(page)
  },
})

export { expect }

/** Requirement IDs that a test covers (docs/requerimientos/ola1/matriz_trazabilidad.csv), for the coverage report. */
export const req = (...ids: string[]) => ids.map(description => ({ type: 'req', description }))

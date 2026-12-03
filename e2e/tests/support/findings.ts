import { request, type APIRequestContext, type Page } from '@playwright/test'
import { storageOf, type Persona } from '../../fixtures/personas.ts'
import { runScenario } from '../../fixtures/sim.ts'
import { expect } from '../../fixtures/test.ts'

/** Fields of GET /api/tower/findings that the tests read. */
export interface FindingItem {
  id: string
  code: string
  pointId: string
  severity: 'critical' | 'non_critical'
  reviewStatus: string
  capturedAt: string
}

interface FindingsPage {
  items: FindingItem[]
  total: number
}

/** Fields of GET /api/tower/findings/:id that the tests read. */
export interface FindingDetail extends FindingItem {
  preserved: boolean
  review: { status: string }
}

/**
 * Number of disjoint groups of findings. A test that decides on a finding uses its own group (code number modulo
 * SLOTS), so 2 tests that run in parallel never pick the same finding.
 */
const SLOTS = 8
export const SLOT = { confirm: 0, dismiss: 1, escalate: 2, note: 3, preserve: 4, conflict: 5, liveUpdate: 6, readOnly: 7 } as const

const codeNumber = (code: string) => Number(code.replace(/\D/g, ''))

export async function listFindings(api: APIRequestContext, query: Record<string, string | number>): Promise<FindingsPage> {
  const res = await api.get('/api/tower/findings', { params: { pageSize: 100, ...query } })
  expect(res.ok(), `GET /api/tower/findings: ${res.status()}`).toBe(true)
  return await res.json() as FindingsPage
}

export async function findingDetail(api: APIRequestContext, id: string): Promise<FindingDetail> {
  const res = await api.get(`/api/tower/findings/${id}`)
  expect(res.ok(), `GET /api/tower/findings/${id}: ${res.status()}`).toBe(true)
  return await res.json() as FindingDetail
}

/**
 * A pending finding of the last 30 days in the group `slot`. With `unpreserved`, also one whose evidence is not
 * preserved yet. Each run of the suite decides on some findings: the next run takes other ones.
 */
export async function pendingFinding(page: Page, slot: number, opts: { unpreserved?: boolean } = {}): Promise<FindingItem> {
  for (let p = 1; p <= 5; p++) {
    const { items } = await listFindings(page.request, { period: '30d', review: 'pending', sort: 'captured_desc', page: p })
    for (const item of items.filter(i => codeNumber(i.code) % SLOTS === slot)) {
      if (!opts.unpreserved || !(await findingDetail(page.request, item.id)).preserved) return item
    }
    if (items.length < 100) break
  }
  throw new Error(`no pending finding in group ${slot}: run make reset or the scenario p01-e2e-rapido`)
}

async function hasImage(api: APIRequestContext, id: string): Promise<boolean> {
  const res = await api.get(`/api/tower/findings/${id}/evidence/image/status`)
  return res.ok() && (await res.json() as { state?: string }).state === 'ready'
}

/** The newest finding of the last 2 hours whose anonymized image is on the platform, or null. */
async function newestWithImage(api: APIRequestContext): Promise<FindingItem | null> {
  const since = Date.now() - 2 * 3_600_000
  const { items } = await listFindings(api, { period: '7d', sort: 'captured_desc', pageSize: 10 })
  for (const item of items.filter(i => Date.parse(i.capturedAt) > since)) {
    if (await hasImage(api, item.id)) return item
  }
  return null
}

/**
 * A finding with its evidence image. Old findings have no file on the edge (the simulator keeps the evidence of its
 * current run only): if no recent finding has one, the scenario p01-e2e-rapido makes new ones in about 15 s.
 */
export async function findingWithEvidence(page: Page): Promise<FindingItem> {
  let found = await newestWithImage(page.request)
  if (found) return found
  await runScenario('p01-e2e-rapido')
  await expect.poll(async () => (found = await newestWithImage(page.request)) !== null, { timeout: 40_000, intervals: [2_000] }).toBe(true)
  return found!
}

/** API context with the saved session of another persona (for example, a second user who decides first). */
export async function apiAs(persona: Persona, baseURL: string): Promise<APIRequestContext> {
  // The origin check (server/middleware/02.origin.ts) accepts state-changing requests from the app origin only.
  return request.newContext({ baseURL, storageState: storageOf(persona), extraHTTPHeaders: { Origin: new URL(baseURL).origin } })
}

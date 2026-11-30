// Point scope (05_roles_permisos.md §3, finding 1 and 7 of the security review of Fase 10):
// - the aggregates of a user with a partial scope are EXACTLY the aggregates of the data of its points: the test builds
//   a second store with only the records of P-01 and P-02 of the frozen seed, and compares every aggregate endpoint;
// - the initial scopes of the seed (`scopes.ndjson`) stay inside the default policy, an administrator wins and survives a
//   seed reload, and a reload closes the open SSE streams.
import { fileURLToPath } from 'node:url'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createHandlerApp, request } from '~~/server/tests/harness'
import type { TestFetch, TestUser } from '~~/server/tests/harness'
import { testRuntimeConfig } from '~~/server/tests/runtime-config'
import type { SeedBundle } from '../store/seed'
import { applySeedBundle } from '../store/seed'
import type { TowerStore } from '../store/store'
import { TowerStore as Store, replaceTowerStore, swapTowerStore } from '../store/store'
import { towerState, publish } from '../utils/tower-data'
import { REPORT, SCOPED_POINTS, USERS } from './handlers.cases'
import { seedMonths } from './seed-data'
import { frozenBundle, resetTowerState, resetTowerStore, writableTowerState } from './state'

const API_DIR = fileURLToPath(new URL('../api', import.meta.url))

let fetch: TestFetch
let full: TowerStore
let scopedOnly: TowerStore

const OUT = ['P-03', 'P-04']

/**
 * The frozen bundle with only the records of the active points of the scope (the inventory of P-03 and P-04 removed
 * too). The points that are not activated (P-05 to P-10) stay: they place the points on the fleet map.
 */
function onlyScopedPoints(bundle: SeedBundle): SeedBundle {
  const keep = (r: { pointId: string }) => !OUT.includes(r.pointId)
  const records = Object.fromEntries(Object.entries(bundle.records).map(([key, list]) => [
    key,
    (list as unknown[]).filter(r => typeof r !== 'object' || r === null || !('pointId' in r) || keep(r as { pointId: string })),
  ])) as unknown as SeedBundle['records']
  const counts = Object.fromEntries(Object.entries(records).map(([key, list]) => [key, { loaded: (list as unknown[]).length, invalid: 0, refusedFile: null }]))
  return { manifest: bundle.manifest, records, counts }
}

/** The response without the fields that depend on the other points by construction (finding codes) or on the time of the call. */
function comparable(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(comparable)
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).filter(([k]) => k !== 'generatedAt' && k !== 'code').map(([k, v]) => [k, comparable(v)]))
  }
  return value
}

async function get(as: TestUser, path: string, query?: Record<string, string | number>) {
  const res = await request(fetch, { as, path, query })
  return { status: res.status, json: res.json }
}

/** A list without the rows of the points that are not activated: a partial scope does not list them (§3 of 05). */
function withoutInactive(value: unknown): unknown {
  if (Array.isArray(value)) return value.filter(v => !(v && typeof v === 'object' && (v as { status?: unknown }).status === 'not_activated')).map(withoutInactive)
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, withoutInactive(v)]))
  return value
}

/**
 * The same request: as the scoped admin on the full store, and as the admin (every point) on the store of P-01 and P-02
 * plus the points that are not activated. The rows of those points leave the expected answer.
 */
async function both(path: string, query?: Record<string, string | number>) {
  replaceTowerStore(full)
  const scoped = await get(USERS.scopedAdmin, path, query)
  replaceTowerStore(scopedOnly)
  const expected = await get(USERS.admin, path, query)
  replaceTowerStore(full)
  return { scoped, expected: { ...expected, json: withoutInactive(expected.json) } }
}

beforeAll(async () => {
  vi.spyOn(console, 'info').mockImplementation(() => undefined)
  fetch = (await createHandlerApp(API_DIR)).fetch
})

beforeEach(async () => {
  full = await resetTowerStore()
  scopedOnly = new Store()
  await applySeedBundle(scopedOnly, onlyScopedPoints(await frozenBundle()))
  resetTowerState()
  writableTowerState().scopes.set(USERS.scopedAdmin.sub, [...SCOPED_POINTS])
})

afterEach(() => {
  testRuntimeConfig.tower.defaultScope = 'all'
})

describe('the aggregates of a partial scope are computed from the data of its points only', () => {
  const cases: [string, string, Record<string, string | number> | undefined][] = [
    ['P1 summary (7 days)', '/api/tower/summary', { period: '7d' }],
    ['P1 summary (30 days)', '/api/tower/summary', { period: '30d' }],
    ['P2 findings: counts, facets and the first page', '/api/tower/findings', { period: '30d', pageSize: 100 }],
    ['P2 findings: pending ones', '/api/tower/findings', { period: '30d', review: 'pending', pageSize: 100 }],
    ['P3 plan of P-01', '/api/tower/spatial', { pointId: 'P-01' }],
    ['P3 plan of P-02', '/api/tower/spatial', { pointId: 'P-02' }],
    ['P4 list of points and tiles', '/api/tower/points', undefined],
    ['P4 tile of P-01', '/api/tower/points/P-01', undefined],
    ['P4 telemetry of P-02', '/api/tower/points/P-02/telemetry', { hours: 24 }],
    ['P5 incidents', '/api/tower/incidents', undefined],
    ['P5 maintenance', '/api/tower/maintenance', undefined],
    ['P6 compliance (7 days): totals, series and heat map', '/api/tower/analytics/compliance', { period: '7d' }],
    ['P6 compliance (30 days)', '/api/tower/analytics/compliance', { period: '30d' }],
    ['models of the scope', '/api/tower/models', undefined],
  ]

  it.each(cases)('%s', async (_name, path, query) => {
    const { scoped, expected } = await both(path, query)
    expect(scoped.status).toBe(200)
    expect(expected.status).toBe(200)
    expect(comparable(scoped.json)).toEqual(comparable(expected.json))
  })

  it('has data in the compared aggregates (the comparison is not between two empty answers)', async () => {
    const { scoped } = await both('/api/tower/analytics/compliance', { period: '30d' })
    expect(JSON.stringify(scoped.json)).toMatch(/"observations":[1-9]/)
    const findings = await both('/api/tower/findings', { period: '30d', pageSize: 5 })
    expect((findings.scoped.json as { total: number }).total).toBeGreaterThan(0)
    // And the full store has more: the other points have data that the scope does not count.
    const all = await get(USERS.admin, '/api/tower/findings', { period: '30d', pageSize: 5 })
    expect((all.json as { total: number }).total).toBeGreaterThan((findings.scoped.json as { total: number }).total)
  })

  it('answers 403 or 404 to the aggregates of every point (KPI, reports, users, audit)', async () => {
    expect((await get(USERS.scopedAdmin, '/api/tower/kpis', { month: seedMonths().previous })).status).toBe(404)
    expect((await get(USERS.scopedAdmin, `/api/tower/reports/${REPORT}`)).status).toBe(404)
    expect((await get(USERS.scopedAdmin, '/api/tower/users')).status).toBe(403)
    expect((await get(USERS.scopedAdmin, '/api/tower/audit')).status).toBe(403)
    expect((await request(fetch, { as: USERS.scopedAdmin, method: 'POST', path: '/api/tower/audit/export' })).status).toBe(403)
  })

  it('sends through SSE only the events of the points of the scope', async () => {
    const user = USERS.scopedAnalyst
    const pending = request(fetch, { as: user, path: '/api/tower/stream' })
    await vi.waitFor(() => expect(towerState().streamClosers.get(user.sub)?.size).toBe(1))
    for (const id of ['P-01', 'P-03', 'P-04']) publish({ event: 'point.status', data: { id, status: 'offline', statusReason: `estado de ${id}`, lastSignalAt: null } })
    for (const pointId of ['P-02', 'P-04']) {
      const f = full.findings.find(x => x.pointId === pointId)!
      publish({ event: 'finding.created', data: { id: f.id, pointId, marker: `creado en ${pointId}` } as never })
    }
    for (const close of towerState().streamClosers.get(user.sub) ?? []) close()
    const res = await pending
    expect(res.text).toContain('estado de P-01')
    expect(res.text).toContain('creado en P-02')
    expect(res.text).not.toMatch(/P-0[34]/)
  })
})

describe('initial scopes of the seed', () => {
  const scopeOf = async (sub: string) => ((await get(USERS.admin, '/api/tower/users')).json as { items: { sub: string, pointScope: unknown }[] }).items.find(u => u.sub === sub)?.pointScope

  it('applies scopes.ndjson (Especialista HSS 01: P-01 and P-02) with the default scope "all"', async () => {
    expect(full.seedScopes.get(USERS.scopedAnalyst.sub)).toEqual(['P-01', 'P-02'])
    expect((await get(USERS.scopedAnalyst, '/api/tower/points/P-03')).status).toBe(404)
    expect((await get(USERS.scopedAnalyst, '/api/tower/points/P-01')).status).toBe(200)
    expect(await scopeOf(USERS.scopedAnalyst.sub)).toEqual(['P-01', 'P-02'])
  })

  it('never widens the default policy: with the default "no point", a seed scope gives nothing', async () => {
    testRuntimeConfig.tower.defaultScope = ''
    full.setSeedScope('u-test-seed-all', 'all')
    const seedAll: TestUser = { sub: 'u-test-seed-all', name: 'Usuario de prueba con alcance de semilla', roles: ['analyst'] }
    for (const user of [USERS.scopedAnalyst, seedAll]) {
      expect((await get(user, '/api/tower/points/P-01')).status).toBe(404)
      expect((await get(user, '/api/tower/findings', { period: '30d' })).json).toMatchObject({ total: 0 })
    }
  })

  it('lets an administrator change the scope, and the change survives a seed reload', async () => {
    const path = `/api/tower/users/${USERS.scopedAnalyst.sub}/scope`
    expect((await request(fetch, { as: USERS.admin, method: 'PUT', path, body: { pointScope: ['P-03'] } })).status).toBe(200)
    expect((await get(USERS.scopedAnalyst, '/api/tower/points/P-01')).status).toBe(404)
    expect((await get(USERS.scopedAnalyst, '/api/tower/points/P-03')).status).toBe(200)
    // The simulator writes the bundle again: a new store with the seed scope of the specialist (P-01, P-02).
    const next = new Store()
    await applySeedBundle(next, await frozenBundle())
    swapTowerStore(next)
    expect(next.seedScopes.get(USERS.scopedAnalyst.sub)).toEqual(['P-01', 'P-02'])
    expect((await get(USERS.scopedAnalyst, '/api/tower/points/P-01')).status).toBe(404)
    expect((await get(USERS.scopedAnalyst, '/api/tower/points/P-03')).status).toBe(200)
    expect(await scopeOf(USERS.scopedAnalyst.sub)).toEqual(['P-03'])
  })

  it('closes every open SSE stream when a seed reload swaps the store', async () => {
    const users = [USERS.scopedAnalyst, USERS.viewer]
    const pending = users.map(as => request(fetch, { as, path: '/api/tower/stream' }))
    await vi.waitFor(() => expect(users.map(u => towerState().streamClosers.get(u.sub)?.size)).toEqual([1, 1]))
    const next = new Store()
    await applySeedBundle(next, await frozenBundle())
    swapTowerStore(next)
    const responses = await Promise.all(pending)
    expect(responses.map(r => r.status)).toEqual([200, 200])
    expect(towerState().streamClosers.size).toBe(0)
    expect(towerState().streams.size).toBe(0)
  })
})

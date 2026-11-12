// Tests of every handler of the Ola 1 API (ADR 0014): no session (401), no permission (403),
// object out of the point scope (404), invalid input (400) and the correct case.
// The cases are the rows of `handlers.cases.ts`. To add a handler, add a row there.
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { permissionsFor } from '#shared/auth/permissions'
import type { Permission } from '#shared/auth/permissions'
import { createHandlerApp, fill, handlerFiles, request, routeOf } from '~~/server/tests/harness'
import { isMachineRequest } from '~~/server/utils/machine-routes'
import type { TestFetch, TestResponse, TestUser } from '~~/server/tests/harness'
import { testRuntimeConfig } from '~~/server/tests/runtime-config'
import { findPersonFields } from '../../shared/ola1-compute'
import type { Ola1Dataset } from '../utils/ola1-mock'
import { cameraVideoName, ola1Dataset, ola1State } from '../utils/ola1-mock'
import type { CaseRequest, HandlerCase } from './handlers.cases'
import { FINDING_P01_PENDING, FINDING_P03, HANDLER_CASES, MACHINE_HANDLER_CASES, SCOPED_POINTS, USERS } from './handlers.cases'
import { resetOla1State } from './state'

const API_DIR = fileURLToPath(new URL('../api', import.meta.url))
/**
 * The active points that are not in the scope of the scoped test users (P-03 and P-04).
 * The points without activation (P-05 to P-10) are empty places of the fleet map: every user with
 * `ola1:read` sees their id and activation status. They have no name, telemetry or findings.
 */
const OUT_OF_SCOPE_POINT = /\bP-0[34]\b/

let fetch: TestFetch
let ds: Ola1Dataset
let originalScopes: Map<string, 'all' | string[]>

beforeAll(async () => {
  // The handlers write security and audit log lines with console.info. Keep the test output clean.
  vi.spyOn(console, 'info').mockImplementation(() => undefined)
  fetch = (await createHandlerApp(API_DIR)).fetch
  ds = await ola1Dataset()
  ds.users.push({ sub: USERS.scopedAdmin.sub, name: USERS.scopedAdmin.name, initials: 'AP', roles: [...USERS.scopedAdmin.roles], pointScope: [...SCOPED_POINTS] })
  originalScopes = new Map(ds.users.map(u => [u.sub, u.pointScope]))
})

beforeEach(() => {
  resetOla1State()
  // The scope of a user is part of the dataset: a test that changes it must not affect the next test.
  for (const user of ds.users) user.pointScope = originalScopes.get(user.sub) ?? user.pointScope
})

afterEach(() => {
  testRuntimeConfig.ola1.mock = true
  testRuntimeConfig.ola1.syntheticMediaDir = ''
})

const has = (user: TestUser, permission: Permission) => permissionsFor(user.roles).includes(permission)
/** The role with the fewest permissions that has `permission`, with every point in scope. */
function userWith(permission: Permission): TestUser {
  return [USERS.viewer, USERS.analyst, USERS.admin].find(user => has(user, permission))!
}
/** The role with the most permissions that does not have `permission`. */
function userWithout(permission: Permission): TestUser {
  return [USERS.analyst, USERS.viewer, USERS.noRoles].find(user => !has(user, permission))!
}
/** A user with `permission` and a partial point scope (P-01 and P-02). */
function scopedUserWith(permission: Permission): TestUser {
  return has(USERS.scopedAnalyst, permission) ? USERS.scopedAnalyst : USERS.scopedAdmin
}

function send(row: HandlerCase, part: CaseRequest, as: TestUser | null): Promise<TestResponse> {
  const route = routeOf(row.file)
  return request(fetch, { method: route.method.toUpperCase(), path: fill(route.path, part.params), query: part.query, body: part.body, as })
}

/** Runs the `setup` of the row and then the correct request. */
async function sendOk(row: HandlerCase, as: TestUser): Promise<TestResponse> {
  const call = (user: TestUser, method: string, path: string, body?: unknown) => request(fetch, { as: user, method, path, body })
  const changes = await row.ok.setup?.({ fetch, call, user: as })
  const part = { ...row.ok, ...changes }
  if (!row.ok.stream) return send(row, part, as)
  // An SSE response ends only when the stream closes: wait for the stream, then close it.
  const pending = send(row, part, as)
  await vi.waitFor(() => expect(ola1State().streamClosers.get(as.sub)?.size).toBe(1))
  for (const close of ola1State().streamClosers.get(as.sub) ?? []) close()
  return pending
}

describe('coverage of the Ola 1 handlers', () => {
  const files = handlerFiles(API_DIR)

  it('has exactly one row of cases per handler file', () => {
    expect([...HANDLER_CASES, ...MACHINE_HANDLER_CASES].map(row => row.file).sort()).toEqual(files)
  })

  it.each(MACHINE_HANDLER_CASES)('$file: a machine handler authenticates first and has its own spec', async (row) => {
    const source = await readFile(join(API_DIR, row.file), 'utf8')
    const first = /defineEventHandler\(async \(event\)(?::[^=]+)? => \{\s+(\w+)\(event\)/.exec(source)
    expect(first?.[1], 'the token check must be the first instruction').toBe(row.auth)
    expect(source).not.toMatch(/requirePermission|pointScope\(/)
    expect(existsSync(fileURLToPath(new URL(row.spec, import.meta.url)))).toBe(true)
    // The session middleware skips exactly this route (server/utils/machine-routes.ts).
    const route = routeOf(row.file)
    expect(isMachineRequest(route.method.toUpperCase(), fill(route.path, { findingId: '3f2b8c1e-5a7d-4e9b-8c3a-1d2e3f4a5b6c', requestId: '3f2b8c1e-5a7d-4e9b-8c3a-1d2e3f4a5b6c', kind: 'clip' }))).toBe(true)
  })

  it('has no session handler on a machine route', () => {
    for (const row of HANDLER_CASES) {
      const route = routeOf(row.file)
      expect(route.path.startsWith('/api/edge/'), row.file).toBe(false)
    }
  })

  it.each(HANDLER_CASES)('$file: the row matches the handler source', async (row) => {
    const source = await readFile(join(API_DIR, row.file), 'utf8')
    // apps/web/AGENTS.md section 3: the permission check is the first instruction of the handler.
    const first = /defineEventHandler\(async \(event\)(?::[^=]+)? => \{\s+(?:const auth = )?requirePermission\(event, '([\w:-]+)'\)/.exec(source)
    expect(first?.[1], 'requirePermission must be the first instruction').toBe(row.permission)
    if (/readValidatedBody|getValidatedQuery|getValidatedRouterParams/.test(source)) {
      expect(row.invalid, 'the handler validates input: the row needs an `invalid` request').toBeDefined()
    }
    if (/\baudit\(event/.test(source)) {
      expect(row.audit, 'the handler writes audit: the row needs the `audit` action').toBeDefined()
    }
    const usesScope = /pointScope\(|InScope\(|requireFullScope\(|hasFullScope\(/.test(source)
    expect(usesScope, 'scope "none" is only for handlers that do not use the point scope').toBe(row.scope !== 'none')
    if (row.scope === 'object') expect(row.outOfScope, 'scope "object" needs an `outOfScope` request').toBeDefined()
    if (row.scope === 'full') expect(row.partialStatus, 'scope "full" needs `partialStatus`').toBeDefined()
    if (row.scope === 'none') expect(row.scopeNote, 'scope "none" needs a `scopeNote`').toBeTruthy()
  })
})

describe.each(HANDLER_CASES)('$file', (row) => {
  const okStatus = row.ok.status ?? 200

  it('answers 401 without a session', async () => {
    expect((await send(row, row.ok, null)).status).toBe(401)
  })

  it(`answers 403 without the permission ${row.permission}`, async () => {
    expect((await send(row, row.ok, userWithout(row.permission))).status).toBe(403)
  })

  it(`answers ${okStatus} in the correct case`, async () => {
    const user = userWith(row.permission)
    const res = await sendOk(row, user)
    expect(res.status).toBe(okStatus)
    row.ok.check?.(res)
    // PR-1: no response has data of a person.
    if (res.json !== undefined) expect([...findPersonFields(res.json)]).toEqual([])
    if (row.audit) {
      const entry = ola1State().audit.find(e => e.action === row.audit)
      expect(entry, `audit entry "${row.audit}"`).toBeDefined()
      expect(entry?.user.sub).toBe(user.sub)
    }
  })

  if (row.invalid) {
    it('answers 400 with invalid input', async () => {
      expect((await send(row, row.invalid!, userWith(row.permission))).status).toBe(400)
    })
  }

  if (row.scope === 'object') {
    it('answers 404 for an object out of the point scope, and works inside the scope', async () => {
      const user = scopedUserWith(row.permission)
      expect((await send(row, row.outOfScope!, user)).status).toBe(404)
      expect((await sendOk(row, user)).status).toBe(okStatus)
    })
  }
  else if (row.scope === 'full') {
    it(`answers ${row.partialStatus} to a user with a partial point scope`, async () => {
      expect((await sendOk(row, scopedUserWith(row.permission))).status).toBe(row.partialStatus)
    })
  }
  else if (row.scope === 'filtered') {
    it('gives a user with a partial point scope no data of other points', async () => {
      const res = await sendOk(row, scopedUserWith(row.permission))
      expect(res.status).toBe(okStatus)
      expect(res.text).not.toMatch(OUT_OF_SCOPE_POINT)
    })
  }
})

describe('more cases of the Ola 1 handlers', () => {
  it('denies by default: a user that is not in the user list gets no points', async () => {
    const unknown: TestUser = { sub: 'u-test-unknown', name: 'Usuario de prueba desconocido', roles: ['analyst'] }
    const points = await request(fetch, { as: unknown, path: '/api/ola1/points' })
    expect(points.status).toBe(200)
    // Only the places without activation, which have no data.
    expect((points.json as { items: { status: string, name: string | null }[] }).items.filter(p => p.status !== 'not_activated' || p.name !== null)).toEqual([])
    expect((await request(fetch, { as: unknown, path: '/api/ola1/findings', query: { period: '30d' } })).json).toMatchObject({ total: 0 })
    expect((await request(fetch, { as: unknown, path: '/api/ola1/points/P-01' })).status).toBe(404)
  })

  it('answers 503 when the mock data source is off', async () => {
    testRuntimeConfig.ola1.mock = false
    expect((await request(fetch, { as: USERS.viewer, path: '/api/ola1/points' })).status).toBe(503)
  })

  it('answers 404 for an unknown object, the same as for an object out of scope', async () => {
    expect((await request(fetch, { as: USERS.admin, path: '/api/ola1/findings/00000000-0000-4000-8000-000000000000' })).status).toBe(404)
    expect((await request(fetch, { as: USERS.admin, path: '/api/ola1/points/P-10' })).status).toBe(404)
  })

  it('answers 409 to a second decision on the same finding (RH-1)', async () => {
    const path = `/api/ola1/findings/${HANDLER_CASES.find(row => row.file.endsWith('decision.post.ts'))!.ok.params!.id}/decision`
    expect((await request(fetch, { as: USERS.analyst, method: 'POST', path, body: { decision: 'confirm' } })).status).toBe(200)
    expect((await request(fetch, { as: USERS.analyst, method: 'POST', path, body: { decision: 'dismiss', reason: 'duplicate' } })).status).toBe(409)
  })

  it('answers 423 when another user has the PTZ control, and 409 to a command without control', async () => {
    const lock = '/api/ola1/cameras/P-01-TOP/ptz/lock'
    const command = { method: 'POST', path: '/api/ola1/cameras/P-01-TOP/ptz/command', body: { action: 'home' } }
    expect((await request(fetch, { as: USERS.analyst, ...command })).status).toBe(409)
    expect((await request(fetch, { as: USERS.analyst, method: 'POST', path: lock })).status).toBe(200)
    expect((await request(fetch, { as: USERS.admin, method: 'POST', path: lock })).status).toBe(423)
    expect((await request(fetch, { as: USERS.admin, ...command })).status).toBe(423)
    expect((await request(fetch, { as: USERS.admin, method: 'DELETE', path: lock })).status).toBe(423)
    // The refused attempt is in the audit log (PR-4).
    expect(ola1State().audit.find(e => e.action === 'ptz_lock' && e.result === 'denied')?.user.sub).toBe(USERS.admin.sub)
  })

  it('gives a partial point scope the report list without report content', async () => {
    const full = await request(fetch, { as: USERS.viewer, path: '/api/ola1/reports', query: { type: 'daily' } })
    const partial = await request(fetch, { as: USERS.scopedAnalyst, path: '/api/ola1/reports', query: { type: 'daily' } })
    const summaries = (res: TestResponse) => (res.json as { items: { summary?: unknown }[] }).items.filter(item => item.summary).length
    expect(summaries(full)).toBeGreaterThan(0)
    expect(summaries(partial)).toBe(0)
  })

  it('writes a "denied" audit entry when the point scope refuses a report download', async () => {
    const res = await request(fetch, { as: USERS.scopedAnalyst, path: '/api/ola1/reports/RPT-D-2027-02-10/download', query: { format: 'pdf' } })
    expect(res.status).toBe(404)
    expect(ola1State().audit.find(e => e.action === 'report_download')?.result).toBe('denied')
  })

  it('does not give the zone draft to a user without ola1-config:write', async () => {
    const zone = HANDLER_CASES.find(row => row.file === 'ola1/zones/[id].put.ts')!.ok
    expect((await request(fetch, { as: USERS.admin, method: 'PUT', path: `/api/ola1/zones/${zone.params!.id}`, body: zone.body })).status).toBe(200)
    const admin = await request(fetch, { as: USERS.admin, path: '/api/ola1/zones', query: { pointId: 'P-02' } })
    const viewer = await request(fetch, { as: USERS.viewer, path: '/api/ola1/zones', query: { pointId: 'P-02' } })
    expect((admin.json as { draft: unknown }).draft).toBeTruthy()
    expect((viewer.json as { draft: unknown }).draft).toBeFalsy()
  })

  it('limits a scope change to active points and applies it to the next request', async () => {
    const path = '/api/ola1/users/u-analyst-02/scope'
    expect((await request(fetch, { as: USERS.admin, method: 'PUT', path, body: { pointScope: ['P-09'] } })).status).toBe(400)
    expect((await request(fetch, { as: USERS.admin, method: 'PUT', path, body: { pointScope: ['P-01'] } })).status).toBe(200)
    const analyst02: TestUser = { sub: 'u-analyst-02', name: 'Analista Torre 02', roles: ['analyst'] }
    expect((await request(fetch, { as: analyst02, path: '/api/ola1/points/P-02' })).status).toBe(404)
    expect(ola1State().audit.find(e => e.action === 'user_scope_update')?.reason).toBe('todos -> P-01')
  })

  it('sends the events of the scope only through the live stream (SSE)', async () => {
    const user = USERS.scopedAnalyst
    const pending = request(fetch, { as: user, path: '/api/ola1/stream' })
    await vi.waitFor(() => expect(ola1State().streamClosers.get(user.sub)?.size).toBe(1))
    for (const id of [FINDING_P03, FINDING_P01_PENDING]) {
      expect((await request(fetch, { as: USERS.admin, method: 'POST', path: `/api/ola1/findings/${id}/decision`, body: { decision: 'confirm' } })).status).toBe(200)
    }
    for (const close of ola1State().streamClosers.get(user.sub) ?? []) close()
    const res = await pending
    expect(res.status).toBe(200)
    expect(res.text).toContain('event: finding.updated')
    expect(res.text).toContain(FINDING_P01_PENDING)
    expect(res.text).not.toContain(FINDING_P03)
    // The stream is closed: the count of open streams of the user is zero again.
    expect(ola1State().streams.get(user.sub)).toBeUndefined()
  })

  it('stops the live video when the camera leaves the point scope of the user', async () => {
    const analyst02: TestUser = { sub: 'u-analyst-02', name: 'Analista Torre 02', roles: ['analyst'] }
    const camera = ds.api.pointDetails.get('P-01')!.cameras.find(c => c.id === 'P-01-PTZ-1')!
    const dir = await mkdtemp(join(tmpdir(), 'ola1-media-'))
    try {
      await writeFile(join(dir, cameraVideoName(camera)!), 'not a real video')
      testRuntimeConfig.ola1.syntheticMediaDir = dir
      const session = await request(fetch, { as: analyst02, method: 'POST', path: '/api/ola1/cameras/P-01-PTZ-1/live-session' })
      const live = { as: analyst02, path: '/api/ola1/cameras/P-01-PTZ-1/live', query: { session: (session.json as { sessionId: string }).sessionId } }
      expect((await request(fetch, live)).status).toBe(200)
      expect((await request(fetch, { as: USERS.admin, method: 'PUT', path: '/api/ola1/users/u-analyst-02/scope', body: { pointScope: ['P-02'] } })).status).toBe(200)
      // The live session is still open, but the point is out of scope now.
      expect((await request(fetch, live)).status).toBe(404)
    }
    finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('sends the live video of a camera only with a live session of the same user', async () => {
    const camera = ds.api.pointDetails.get('P-01')!.cameras.find(c => c.id === 'P-01-PTZ-1')!
    const dir = await mkdtemp(join(tmpdir(), 'ola1-media-'))
    try {
      await writeFile(join(dir, cameraVideoName(camera)!), 'not a real video')
      testRuntimeConfig.ola1.syntheticMediaDir = dir
      const session = await request(fetch, { as: USERS.analyst, method: 'POST', path: '/api/ola1/cameras/P-01-PTZ-1/live-session' })
      const query = { session: (session.json as { sessionId: string }).sessionId }
      const own = await request(fetch, { as: USERS.analyst, path: '/api/ola1/cameras/P-01-PTZ-1/live', query })
      expect(own.status).toBe(200)
      expect(own.headers.get('content-type')).toBe('video/mp4')
      expect(own.headers.get('cache-control')).toBe('private, no-store')
      const other = await request(fetch, { as: USERS.admin, path: '/api/ola1/cameras/P-01-PTZ-1/live', query })
      expect(other.status).toBe(404)
    }
    finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})

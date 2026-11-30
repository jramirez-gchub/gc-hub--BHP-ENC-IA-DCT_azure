// Tests of every handler of the control tower API (ADR 0014): no session (401), no permission (403),
// object out of the point scope (404), invalid input (400) and the correct case.
// The cases are the rows of `handlers.cases.ts`. To add a handler, add a row there.
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { permissionsFor } from '#shared/auth/permissions'
import type { Permission } from '#shared/auth/permissions'
import { createHandlerApp, fill, handlerFiles, request, routeOf } from '~~/server/tests/harness'
import { isMachineRequest } from '~~/server/utils/machine-routes'
import type { TestFetch, TestResponse, TestUser } from '~~/server/tests/harness'
import { testRuntimeConfig } from '~~/server/tests/runtime-config'
import { evidenceExportResponseSchema } from '../../shared/tower'
import { findPersonFields } from '../../shared/tower-compute'
import type { AuditEntry } from '../utils/tower-data'
import { AUDIT_MAX, towerState } from '../utils/tower-data'
import { setTowerClock } from '../store/store'
import { exportCodeKey, verifyExportCode } from '../utils/tower-export-code'
import { DOWNLOAD_LIMIT_REASON, DOWNLOADS_PER_MINUTE } from '../utils/tower-reports'
import type { CaseRequest, HandlerCase } from './handlers.cases'
import { FINDING_P01_PENDING, FINDING_P03, HANDLER_CASES, MACHINE_HANDLER_CASES, REPORT, SCOPED_POINTS, storeTestFile, USERS } from './handlers.cases'
import { SEED_NOW } from './seed-data'
import { resetTowerState, resetTowerStore, writableTowerState } from './state'

const API_DIR = fileURLToPath(new URL('../api', import.meta.url))
/**
 * The points that are not in the scope of the scoped test users (P-03 to P-10). The points without activation
 * (P-05 to P-10) are outside a partial scope too: a user sees only the points of the scope (05_roles_permisos.md §3).
 */
const OUT_OF_SCOPE_POINT = /\bP-(?:0[3-9]|10)\b/

let fetch: TestFetch

beforeAll(async () => {
  // The handlers write security and audit log lines with console.info. Keep the test output clean.
  vi.spyOn(console, 'info').mockImplementation(() => undefined)
  fetch = (await createHandlerApp(API_DIR)).fetch
})

beforeEach(async () => {
  await resetTowerStore()
  resetTowerState()
  writableTowerState().scopes.set(USERS.scopedAdmin.sub, [...SCOPED_POINTS])
})

afterEach(() => {
  testRuntimeConfig.tower.defaultScope = 'all'
  testRuntimeConfig.tower.seedDir = SEED_DIR_DEFAULT
})

const SEED_DIR_DEFAULT = testRuntimeConfig.tower.seedDir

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
  await vi.waitFor(() => expect(towerState().streamClosers.get(as.sub)?.size).toBe(1))
  for (const close of towerState().streamClosers.get(as.sub) ?? []) close()
  return pending
}

describe('coverage of the control tower handlers', () => {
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
    expect(isMachineRequest(route.method.toUpperCase(), fill(route.path, { findingId: '3f2b8c1e-5a7d-4e9b-8c3a-1d2e3f4a5b6c', requestId: '3f2b8c1e-5a7d-4e9b-8c3a-1d2e3f4a5b6c', releaseId: '3f2b8c1e-5a7d-4e9b-8c3a-1d2e3f4a5b6c', kind: 'clip', name: 'sim-edge-0.2.0.tar' }))).toBe(true)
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
    // `audit(event, …)` alone, or `auditChange(event, …)` committed with the action (persist then apply).
    if (/\baudit(?:Change)?\(event/.test(source)) {
      expect(row.audit, 'the handler writes audit: the row needs the `audit` action').toBeDefined()
    }
    const usesScope = /pointScope\(|InScope\(|requireFullScope\(|hasFullScope\(/.test(source)
    expect(usesScope, 'scope "none" is only for handlers that do not use the point scope').toBe(row.scope !== 'none')
    if (row.scope === 'object') expect(row.outOfScope, 'scope "object" needs an `outOfScope` request').toBeDefined()
    if (row.scope === 'full') expect(row.partialStatus, 'scope "full" needs `partialStatus`').toBeDefined()
    if (row.scope === 'none') expect(row.scopeNote, 'scope "none" needs a `scopeNote`').toBeTruthy()
    if (row.auditInOk === false) expect(row.auditNote, '`auditInOk: false` needs an `auditNote`').toBeTruthy()
  })

  // AGENTS.md 5.3: every handler validates its query, also a handler without query parameters (`noQuerySchema`).
  it.each([...HANDLER_CASES, ...MACHINE_HANDLER_CASES])('$file: validates the query', async (row) => {
    const source = await readFile(join(API_DIR, row.file), 'utf8')
    expect(source).toMatch(/getValidatedQuery\(event, \w+\.parse\)/)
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
    if (row.audit && row.auditInOk !== false) {
      const entry = towerState().audit.find(e => e.action === row.audit)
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

describe('more cases of the control tower handlers', () => {
  it('denies by default: a user without a scope gets no points when the default scope is empty', async () => {
    testRuntimeConfig.tower.defaultScope = ''
    const unknown: TestUser = { sub: 'u-test-unknown', name: 'Usuario de prueba desconocido', roles: ['analyst'] }
    const points = await request(fetch, { as: unknown, path: '/api/tower/points' })
    expect(points.status).toBe(200)
    // Only the places without activation, which have no data.
    expect((points.json as { items: { status: string }[] }).items.filter(p => p.status !== 'not_activated')).toEqual([])
    expect((await request(fetch, { as: unknown, path: '/api/tower/findings', query: { period: '30d' } })).json).toMatchObject({ total: 0 })
    expect((await request(fetch, { as: unknown, path: '/api/tower/points/P-01' })).status).toBe(404)
  })

  it('answers 503 when no data source is configured (no seed, no live ingestion)', async () => {
    testRuntimeConfig.tower.seedDir = ''
    expect((await request(fetch, { as: USERS.viewer, path: '/api/tower/points' })).status).toBe(503)
  })

  it('answers 404 for an unknown object, the same as for an object out of scope', async () => {
    expect((await request(fetch, { as: USERS.admin, path: '/api/tower/findings/00000000-0000-4000-8000-000000000000' })).status).toBe(404)
    // P-10 exists in the inventory but is not activated: it has no data.
    expect((await request(fetch, { as: USERS.admin, path: '/api/tower/points/P-10' })).status).toBe(404)
    expect((await request(fetch, { as: USERS.admin, path: '/api/tower/points/P-11' })).status).toBe(404)
  })

  it('answers 409 to a second decision on the same finding (RH-1)', async () => {
    const path = `/api/tower/findings/${FINDING_P01_PENDING}/decision`
    expect((await request(fetch, { as: USERS.analyst, method: 'POST', path, body: { decision: 'confirm' } })).status).toBe(200)
    expect((await request(fetch, { as: USERS.analyst, method: 'POST', path, body: { decision: 'dismiss', reason: 'duplicate' } })).status).toBe(409)
  })

  it('numbers each evidence export and writes the id, the reason and the user in the audit (ADR 0021)', async () => {
    const path = `/api/tower/findings/${FINDING_P01_PENDING}/export`
    const first = await request(fetch, { as: USERS.analyst, method: 'POST', path, body: { reason: 'Investigación del incidente.' } })
    const second = await request(fetch, { as: USERS.admin, method: 'POST', path, body: { reason: 'Requerimiento legal.' } })
    expect([first.status, second.status]).toEqual([200, 200])
    const a = evidenceExportResponseSchema.parse(first.json)
    const b = evidenceExportResponseSchema.parse(second.json)
    expect(a.exportId).toMatch(/^EXP-\d{4}-000001$/)
    expect(b.exportId).toMatch(/^EXP-\d{4}-000002$/)
    expect(a.exporterRole).toBe('Analista')
    expect(b.exporterRole).toBe('Administrador')
    expect(a.fileName).toBe(`GC-HUB_${a.findingCode}_${a.exportId}.jpg`)
    // The file shows the role, never the name of the person (PR-1).
    expect(JSON.stringify(first.json)).not.toContain(USERS.analyst.name)
    const entry = towerState().audit.find(e => e.action === 'evidence_export' && e.target?.exportId === a.exportId)
    expect(entry).toMatchObject({ reason: 'Investigación del incidente.', result: 'ok', at: a.exportedAt, target: { kind: 'finding', id: FINDING_P01_PENDING, code: a.findingCode, verificationCode: a.verificationCode } })
    expect(entry?.user.sub).toBe(USERS.analyst.sub)
    // The code of the answer is the HMAC of the server over the audit entry. The code of another export does not match.
    const key = exportCodeKey(testRuntimeConfig.appSecret)
    expect(verifyExportCode(key, entry!, a.verificationCode)).toBe(true)
    expect(verifyExportCode(key, entry!, b.verificationCode)).toBe(false)
    expect(a.verificationCode).not.toBe(b.verificationCode)
  })

  it('keeps the export id and the code out of the trace that every user in scope reads (ADR 0021)', async () => {
    const res = await request(fetch, { as: USERS.analyst, method: 'POST', path: `/api/tower/findings/${FINDING_P01_PENDING}/export`, body: { reason: 'Investigación del incidente.' } })
    const record = evidenceExportResponseSchema.parse(res.json)
    const trace = towerState().extraTrace.get(FINDING_P01_PENDING) ?? []
    expect(trace.find(t => t.step === 'exported')).toMatchObject({ label: 'Evidencia exportada', actor: { kind: 'user', sub: USERS.analyst.sub } })
    // A viewer reads the finding detail with its trace: no id and no code of the export.
    const detail = await request(fetch, { as: USERS.viewer, path: `/api/tower/findings/${FINDING_P01_PENDING}` })
    expect(detail.status).toBe(200)
    expect(JSON.stringify(detail.json)).toContain('Evidencia exportada')
    expect(JSON.stringify(detail.json)).not.toContain(record.exportId)
    expect(JSON.stringify(detail.json)).not.toContain(record.verificationCode)
  })

  it('writes no export record without the app secret (generic 500)', async () => {
    const secret = testRuntimeConfig.appSecret
    testRuntimeConfig.appSecret = ''
    try {
      const res = await request(fetch, { as: USERS.analyst, method: 'POST', path: `/api/tower/findings/${FINDING_P01_PENDING}/export`, body: { reason: 'Investigación del incidente.' } })
      expect(res.status).toBe(500)
    }
    finally {
      testRuntimeConfig.appSecret = secret
    }
    expect(towerState().audit.some(e => e.action === 'evidence_export')).toBe(false)
    expect(towerState().exportSequence).toBeNull()
    expect(towerState().extraTrace.get(FINDING_P01_PENDING) ?? []).toEqual([])
  })

  it('writes no export record without a valid reason (PR-5)', async () => {
    const path = `/api/tower/findings/${FINDING_P01_PENDING}/export`
    for (const body of [{ reason: 'abc' }, { reason: 'x'.repeat(501) }, { reason: 'Motivo válido.', exportId: 'EXP-2026-999999' }]) {
      expect((await request(fetch, { as: USERS.analyst, method: 'POST', path, body })).status).toBe(400)
    }
    expect(towerState().audit.some(e => e.action === 'evidence_export')).toBe(false)
    expect(towerState().exportSequence).toBeNull()
  })

  it('answers 423 when another user has the PTZ control, and 409 to a command without control', async () => {
    const lock = '/api/tower/cameras/P-01-PTZ-1/ptz/lock'
    const command = { method: 'POST', path: '/api/tower/cameras/P-01-PTZ-1/ptz/command', body: { action: 'home' } }
    expect((await request(fetch, { as: USERS.analyst, ...command })).status).toBe(409)
    expect((await request(fetch, { as: USERS.analyst, method: 'POST', path: lock })).status).toBe(200)
    expect((await request(fetch, { as: USERS.admin, method: 'POST', path: lock })).status).toBe(423)
    expect((await request(fetch, { as: USERS.admin, ...command })).status).toBe(423)
    expect((await request(fetch, { as: USERS.admin, method: 'DELETE', path: lock })).status).toBe(423)
    // The refused attempt is in the audit log (PR-4).
    expect(towerState().audit.find(e => e.action === 'ptz_lock' && e.result === 'denied')?.user.sub).toBe(USERS.admin.sub)
  })

  it('refuses the camera ids of the old layout (TOP) with 400 and a PTZ lock on a panoramic camera with 409', async () => {
    for (const path of ['/api/tower/cameras/P-01-TOP/ptz/lock', '/api/tower/cameras/P-01-TOP/live-session', '/api/tower/cameras/P-01-PTZ-9/ptz/lock']) {
      expect((await request(fetch, { as: USERS.analyst, method: 'POST', path })).status, path).toBe(400)
    }
    expect((await request(fetch, { as: USERS.analyst, method: 'POST', path: '/api/tower/cameras/P-01-PAN-1/ptz/lock' })).status).toBe(409)
    expect((await request(fetch, { as: USERS.analyst, method: 'POST', path: '/api/tower/cameras/P-01-PAN-1/ptz/command', body: { action: 'home' } })).status).toBe(409)
    // The refused attempts are in the audit log (AGENTS.md 5.6).
    const denied = towerState().audit.filter(e => e.target?.id === 'P-01-PAN-1' && e.result === 'denied').map(e => e.action)
    expect(denied).toEqual(expect.arrayContaining(['ptz_lock', 'ptz_home']))
  })

  it('answers 404, not 409, to a PTZ request on a panoramic camera outside the point scope', async () => {
    // The scope check runs before the role check: a 409 would reveal that the camera exists.
    expect((await request(fetch, { as: USERS.scopedAnalyst, method: 'POST', path: '/api/tower/cameras/P-03-PAN-1/ptz/lock' })).status).toBe(404)
    expect((await request(fetch, { as: USERS.scopedAnalyst, method: 'POST', path: '/api/tower/cameras/P-03-PAN-1/ptz/command', body: { action: 'home' } })).status).toBe(404)
  })

  it('gives a partial point scope the report list without report content', async () => {
    const full = await request(fetch, { as: USERS.viewer, path: '/api/tower/reports', query: { type: 'daily' } })
    const partial = await request(fetch, { as: USERS.scopedAnalyst, path: '/api/tower/reports', query: { type: 'daily' } })
    const summaries = (res: TestResponse) => (res.json as { items: { summary?: unknown }[] }).items.filter(item => item.summary).length
    expect(summaries(full)).toBeGreaterThan(0)
    expect(summaries(partial)).toBe(0)
  })

  it('writes a "denied" audit entry when the point scope refuses a report download', async () => {
    const res = await request(fetch, { as: USERS.scopedAnalyst, path: `/api/tower/reports/${REPORT}/download`, query: { format: 'pdf' } })
    expect(res.status).toBe(404)
    expect(towerState().audit.find(e => e.action === 'report_download')?.result).toBe('denied')
  })

  it('writes a "denied" audit entry and a security event when the point scope refuses a report preview, like a download', async () => {
    const log = vi.mocked(console.info)
    log.mockClear()
    const res = await request(fetch, { as: USERS.scopedAnalyst, path: `/api/tower/reports/${REPORT}` })
    expect(res.status).toBe(404)
    expect(towerState().audit.find(e => e.action === 'report_view')).toMatchObject({ result: 'denied', target: { kind: 'report', id: REPORT }, user: { sub: USERS.scopedAnalyst.sub } })
    expect(log.mock.calls.some(c => String(c[0]).includes('"action":"scope_denied"') && String(c[0]).includes('"target":"full_scope"'))).toBe(true)
  })

  it('limits the report downloads per user and minute (429 with Retry-After), without a file or an audit entry', async () => {
    const download = (as: TestUser) => request(fetch, { as, path: `/api/tower/reports/${REPORT}/download`, query: { format: 'xlsx' } })
    for (let i = 0; i < DOWNLOADS_PER_MINUTE; i++) expect((await download(USERS.viewer)).status).toBe(200)
    const limited = await download(USERS.viewer)
    expect(limited.status).toBe(429)
    expect(Number(limited.headers.get('retry-after'))).toBeGreaterThanOrEqual(1)
    expect(Number(limited.headers.get('retry-after'))).toBeLessThanOrEqual(60)
    expect(limited.json).toMatchObject({ statusCode: 429, statusMessage: 'Too many downloads', data: { reason: DOWNLOAD_LIMIT_REASON } })
    expect(towerState().audit.filter(e => e.action === 'report_download')).toHaveLength(DOWNLOADS_PER_MINUTE)
    // Another user has its own budget, and the budget comes back after one minute.
    expect((await download(USERS.admin)).status).toBe(200)
    setTowerClock(() => SEED_NOW + 60_001)
    expect((await download(USERS.viewer)).status).toBe(200)
  })

  it('keeps one "denied" entry per user, action and minute in the audit ring, and logs every refused request', async () => {
    const log = vi.mocked(console.info)
    log.mockClear()
    for (let i = 0; i < 12; i++) {
      // Any report id of the right shape: the client chooses it.
      const res = await request(fetch, { as: USERS.scopedAnalyst, path: `/api/tower/reports/RPT-FLOOD-${i}` })
      expect(res.status).toBe(404)
    }
    const auditLines = () => log.mock.calls.map(c => String(c[0])).filter(line => line.includes('"type":"audit"') && line.includes('"action":"report_view"'))
    expect(auditLines()).toHaveLength(12)
    expect(log.mock.calls.filter(c => String(c[0]).includes('"action":"scope_denied"'))).toHaveLength(12)
    expect(towerState().audit.filter(e => e.action === 'report_view' && e.result === 'denied')).toHaveLength(1)
    // Another user, another action and the next minute each get their own entry.
    await request(fetch, { as: USERS.scopedAdmin, path: '/api/tower/reports/RPT-FLOOD-0' })
    await request(fetch, { as: USERS.scopedAnalyst, path: '/api/tower/reports/RPT-FLOOD-0/download', query: { format: 'pdf' } })
    setTowerClock(() => SEED_NOW + 60_000)
    await request(fetch, { as: USERS.scopedAnalyst, path: '/api/tower/reports/RPT-FLOOD-0' })
    expect(towerState().audit.filter(e => e.result === 'denied').map(e => [e.user.sub, e.action])).toEqual([
      [USERS.scopedAnalyst.sub, 'report_view'],
      [USERS.scopedAnalyst.sub, 'report_download'],
      [USERS.scopedAdmin.sub, 'report_view'],
      [USERS.scopedAnalyst.sub, 'report_view'],
    ])
  })

  it('drops evidence views first, then "denied" entries, before a configuration change when the audit ring is full', async () => {
    const at = new Date(SEED_NOW - 3_600_000).toISOString()
    const entry = (i: number, action: string, result: AuditEntry['result']): AuditEntry => ({ id: `e-${i}`, at, action, user: { sub: 'u', name: 'U', initials: 'U' }, role: 'admin', target: null, reason: null, result })
    // Newest first: views, then denied entries, then the oldest configuration changes.
    const state = writableTowerState()
    state.audit = [
      ...Array.from({ length: 2 }, (_, i) => entry(i, 'evidence_view_image', 'ok')),
      ...Array.from({ length: AUDIT_MAX - 12 }, (_, i) => entry(100 + i, 'report_view', 'denied')),
      ...Array.from({ length: 10 }, (_, i) => entry(10_000 + i, 'zone_publish', 'ok')),
    ]
    const view = async () => expect((await request(fetch, { as: USERS.admin, path: `/api/tower/reports/${REPORT}` })).status).toBe(200)
    for (let i = 0; i < 4; i++) await view()
    expect(state.audit).toHaveLength(AUDIT_MAX)
    // 2 views left first, then the 2 oldest denied entries. No configuration change left.
    expect(state.audit.filter(e => e.action === 'evidence_view_image')).toHaveLength(0)
    expect(state.audit.filter(e => e.action === 'report_view' && e.result === 'denied')).toHaveLength(AUDIT_MAX - 14)
    expect(state.audit.filter(e => e.action === 'zone_publish')).toHaveLength(10)
    expect(state.audit.some(e => e.id === `e-${100 + AUDIT_MAX - 13}`)).toBe(false)
  })

  it('keeps a new "denied" entry or a new view when the audit ring is full of other entries', async () => {
    const at = new Date(SEED_NOW - 3_600_000).toISOString()
    const state = writableTowerState()
    state.audit = Array.from({ length: AUDIT_MAX }, (_, i): AuditEntry => ({ id: `e-${i}`, at, action: 'zone_publish', user: { sub: 'u', name: 'U', initials: 'U' }, role: 'admin', target: null, reason: null, result: 'ok' }))
    expect((await request(fetch, { as: USERS.scopedAnalyst, path: '/api/tower/reports/RPT-FLOOD-1' })).status).toBe(404)
    expect(state.audit).toHaveLength(AUDIT_MAX)
    expect(state.audit[0]).toMatchObject({ action: 'report_view', result: 'denied' })
    // The oldest other entry left instead.
    expect(state.audit.some(e => e.id === `e-${AUDIT_MAX - 1}`)).toBe(false)
    // The next "ok" entry drops that "denied" entry: the only one of its class, and no longer the new entry.
    expect((await request(fetch, { as: USERS.admin, path: `/api/tower/reports/${REPORT}` })).status).toBe(200)
    expect(state.audit.filter(e => e.result === 'denied')).toHaveLength(0)
    expect(state.audit.filter(e => e.action === 'zone_publish')).toHaveLength(AUDIT_MAX - 1)
  })

  it('applies a schedule change from the next cycle: delivered reports stay as they were', async () => {
    const list = async () => (await request(fetch, { as: USERS.admin, path: '/api/tower/reports', query: { type: 'monthly' } })).json as { items: unknown[], kpi: unknown }
    const before = await list()
    expect(before.items.length).toBeGreaterThan(0)
    const body = { type: 'monthly', time: 'día 5 10:00', language: 'en', recipients: ['role:hss_bhp'], publishToSharePoint: false, active: false }
    expect((await request(fetch, { as: USERS.admin, method: 'PUT', path: '/api/tower/report-schedules', body })).status).toBe(200)
    const after = await list()
    expect(after.items).toEqual(before.items)
    expect(after.kpi).toEqual(before.kpi)
    // A weekday is not part of a daily schedule time.
    const daily = { ...body, type: 'daily', time: 'lunes 06:30', active: true }
    expect((await request(fetch, { as: USERS.admin, method: 'PUT', path: '/api/tower/report-schedules', body: daily })).status).toBe(400)
  })

  it('sends every CSV export with the UTF-8 byte order mark as the first bytes of the HTTP body', async () => {
    for (const path of ['/api/tower/points/export', '/api/tower/analytics/compliance/export', '/api/tower/audit/export']) {
      const res = await request(fetch, { as: USERS.admin, method: 'POST', path })
      expect(res.status, path).toBe(200)
      expect(res.headers.get('content-type'), path).toBe('text/csv; charset=utf-8')
      expect([...res.bytes.subarray(0, 3)], path).toEqual([0xEF, 0xBB, 0xBF])
      expect(res.text.includes('\r\n'), path).toBe(true)
    }
  })

  it('serves the XLSX of a report as a real spreadsheet and audits it', async () => {
    const res = await request(fetch, { as: USERS.viewer, path: `/api/tower/reports/${REPORT}/download`, query: { format: 'xlsx' } })
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    expect(res.headers.get('content-disposition')).toBe(`attachment; filename="${REPORT}.xlsx"`)
    expect(res.text.startsWith('PK')).toBe(true)
    expect(towerState().audit.find(e => e.action === 'report_download')).toMatchObject({ reason: 'xlsx', result: 'ok', target: { kind: 'report', id: REPORT } })
  })

  it('does not give the zone draft to a user without tower-config:write', async () => {
    const zone = HANDLER_CASES.find(row => row.file === 'tower/zones/[id].put.ts')!.ok
    expect((await request(fetch, { as: USERS.admin, method: 'PUT', path: `/api/tower/zones/${zone.params!.id}`, body: zone.body })).status).toBe(200)
    const admin = await request(fetch, { as: USERS.admin, path: '/api/tower/zones', query: { pointId: 'P-02' } })
    const viewer = await request(fetch, { as: USERS.viewer, path: '/api/tower/zones', query: { pointId: 'P-02' } })
    expect((admin.json as { draft: unknown }).draft).toBeTruthy()
    expect((viewer.json as { draft: unknown }).draft).toBeFalsy()
  })

  it('limits a scope change to known users and active points, and applies it to the next request', async () => {
    expect((await request(fetch, { as: USERS.admin, method: 'PUT', path: '/api/tower/users/u-test-nobody/scope', body: { pointScope: ['P-01'] } })).status).toBe(404)
    const path = '/api/tower/users/analista/scope'
    expect((await request(fetch, { as: USERS.admin, method: 'PUT', path, body: { pointScope: ['P-09'] } })).status).toBe(400)
    expect((await request(fetch, { as: USERS.admin, method: 'PUT', path, body: { pointScope: ['P-01'] } })).status).toBe(200)
    expect((await request(fetch, { as: USERS.analyst, path: '/api/tower/points/P-02' })).status).toBe(404)
    expect(towerState().audit.find(e => e.action === 'user_scope_update')?.reason).toBe('todos -> P-01')
  })

  it('takes the initial scope of a user from scopes.ndjson of the seed', async () => {
    const users = await request(fetch, { as: USERS.admin, path: '/api/tower/users' })
    const scoped = (users.json as { items: { sub: string, pointScope: unknown }[] }).items.find(u => u.sub === USERS.scopedAnalyst.sub)
    expect(scoped?.pointScope).toEqual(['P-01', 'P-02'])
  })

  it('sends the events of the scope only through the live stream (SSE)', async () => {
    const user = USERS.scopedAnalyst
    const pending = request(fetch, { as: user, path: '/api/tower/stream' })
    await vi.waitFor(() => expect(towerState().streamClosers.get(user.sub)?.size).toBe(1))
    for (const id of [FINDING_P03, FINDING_P01_PENDING]) {
      expect((await request(fetch, { as: USERS.admin, method: 'POST', path: `/api/tower/findings/${id}/decision`, body: { decision: 'confirm' } })).status).toBe(200)
    }
    for (const close of towerState().streamClosers.get(user.sub) ?? []) close()
    const res = await pending
    expect(res.status).toBe(200)
    expect(res.text).toContain('event: finding.updated')
    expect(res.text).toContain(FINDING_P01_PENDING)
    expect(res.text).not.toContain(FINDING_P03)
    // The stream is closed: the count of open streams of the user is zero again.
    expect(towerState().streams.get(user.sub)).toBeUndefined()
  })

  it('answers 503 with a reason for evidence on demand without the live ingestion, and writes no view entry', async () => {
    for (const path of [`/api/tower/findings/${FINDING_P01_PENDING}/evidence/image/status`, `/api/tower/findings/${FINDING_P01_PENDING}/evidence/clip`]) {
      const res = await request(fetch, { as: USERS.viewer, path })
      expect(res.status).toBe(503)
      expect(res.json).toMatchObject({ state: 'unavailable', reason: expect.stringContaining('Sin conexión con el borde') })
    }
    expect(towerState().audit.filter(e => e.action.startsWith('evidence_'))).toEqual([])
  })

  it('answers 503 to a live session and a PTZ move without the live ingestion, and keeps no session', async () => {
    expect((await request(fetch, { as: USERS.analyst, method: 'POST', path: '/api/tower/cameras/P-01-PTZ-1/live-session' })).status).toBe(503)
    expect(towerState().liveSessions.size).toBe(0)
  })

  it('accepts every zone of the inventory unchanged (the geometry of the site fits the zone schema)', async () => {
    for (const pointId of ['P-01', 'P-02', 'P-03', 'P-04']) {
      const zones = (await request(fetch, { as: USERS.admin, path: '/api/tower/zones', query: { pointId } })).json as { items: { id: string, name: string, kind: string, polygon: number[][], activeEventTypeIds: string[], schedule: string }[] }
      for (const z of zones.items) {
        const res = await request(fetch, { as: USERS.admin, method: 'PUT', path: `/api/tower/zones/${z.id}`, body: { name: z.name, kind: z.kind, polygon: z.polygon, activeEventTypeIds: z.activeEventTypeIds, schedule: z.schedule } })
        expect(res.status, z.id).toBe(200)
        expect((res.json as { draft: unknown }).draft, z.id).toBeNull()
      }
    }
  })

  it('answers 404 for a snapshot that the cloud does not have (the UI shows "Sin imagen")', async () => {
    expect((await request(fetch, { as: USERS.viewer, path: '/api/tower/cameras/P-01-PTZ-2/snapshot' })).status).toBe(404)
  })

  it('accepts only the numeric cache buster `t` in the snapshot query', async () => {
    storeTestFile({ cameraId: 'P-01-PAN-1' })
    const path = '/api/tower/cameras/P-01-PAN-1/snapshot'
    expect((await request(fetch, { as: USERS.viewer, path, query: { t: 1731500000000 } })).status).toBe(200)
    for (const query of [{ t: 'abc' }, { t: '1'.repeat(17) }, { t: 1, x: 1 }] as Record<string, string | number>[]) expect((await request(fetch, { as: USERS.viewer, path, query })).status).toBe(400)
  })

  it('pages the incidents with at most 100 per page (D-TB-02)', async () => {
    const all = (await request(fetch, { as: USERS.viewer, path: '/api/tower/incidents' })).json as { items: unknown[], total: number }
    expect(all.items).toHaveLength(Math.min(all.total, 100))
    const second = (await request(fetch, { as: USERS.viewer, path: '/api/tower/incidents', query: { page: 2, pageSize: 1 } })).json as { items: unknown[], page: number, pageSize: number }
    expect(second).toMatchObject({ page: 2, pageSize: 1 })
    expect(second.items).toEqual(all.items.slice(1, 2))
    for (const query of [{ pageSize: 0 }, { pageSize: 101 }, { page: 0 }, { x: 1 }] as Record<string, number>[]) expect((await request(fetch, { as: USERS.viewer, path: '/api/tower/incidents', query })).status).toBe(400)
  })

  it('writes no live_session_end entry when the user has no session to close (D-TC-01)', async () => {
    expect((await request(fetch, { as: USERS.analyst, method: 'DELETE', path: '/api/tower/cameras/P-01-PTZ-1/live-session' })).status).toBe(204)
    expect(towerState().audit.some(e => e.action === 'live_session_end')).toBe(false)
  })

  it('answers 409 to a restore of the published version, like the history marks it (D-TD-03)', async () => {
    const versions = (await request(fetch, { as: USERS.admin, path: '/api/tower/zones/versions', query: { pointId: 'P-02' } })).json as { items: { version: number, restorable: boolean }[] }
    const published = versions.items[0]!
    expect(published.restorable).toBe(false)
    expect((await request(fetch, { as: USERS.admin, method: 'POST', path: '/api/tower/zones/restore', body: { pointId: 'P-02', version: published.version } })).status).toBe(409)
    expect(towerState().audit.some(e => e.action === 'zone_restore')).toBe(false)
  })

  it('names the user who saved the draft in the draft row of the history (D-TD-04)', async () => {
    const zone = HANDLER_CASES.find(row => row.file === 'tower/zones/[id].put.ts')!.ok
    expect((await request(fetch, { as: USERS.admin, method: 'PUT', path: `/api/tower/zones/${zone.params!.id}`, body: zone.body })).status).toBe(200)
    const versions = (await request(fetch, { as: USERS.admin, path: '/api/tower/zones/versions', query: { pointId: 'P-02' } })).json as { items: { status: string, by: { sub: string, name: string } }[] }
    expect(versions.items[0]).toMatchObject({ status: 'draft', by: { sub: USERS.admin.sub, name: USERS.admin.name } })
  })

  it('writes a security event for every access that the point scope refuses, without changing the answer', async () => {
    const log = vi.mocked(console.info)
    const denied = () => log.mock.calls.map(c => String(c[0])).filter(line => line.includes('"action":"scope_denied"')).map(line => JSON.parse(line) as Record<string, unknown>)
    log.mockClear()
    const user = USERS.scopedAdmin
    const cases: [string, string, unknown, number, string][] = [
      ['GET', `/api/tower/findings/${FINDING_P03}/evidence/image`, undefined, 404, `finding:${FINDING_P03}`],
      ['POST', `/api/tower/findings/${FINDING_P03}/export`, { reason: 'Motivo de prueba.' }, 404, `finding:${FINDING_P03}`],
      ['POST', '/api/tower/cameras/P-03-PTZ-1/live-session', undefined, 404, 'camera:P-03-PTZ-1'],
      ['POST', '/api/tower/cameras/P-03-PTZ-1/ptz/lock', undefined, 404, 'camera:P-03-PTZ-1'],
      ['PUT', '/api/tower/zones/Z-P03-ACO', HANDLER_CASES.find(row => row.file === 'tower/zones/[id].put.ts')!.ok.body, 404, 'point:P-03'],
      ['PUT', '/api/tower/event-rules', { id: 'no_helmet', severity: 'critical', minConfidence: 0.85, active: true }, 403, 'full_scope'],
      ['POST', '/api/tower/audit/export', undefined, 403, 'full_scope'],
      ['POST', '/api/tower/kpis/export', undefined, 404, 'full_scope'],
    ]
    for (const [method, path, body, status, target] of cases) {
      log.mockClear()
      expect((await request(fetch, { as: user, method, path, body })).status, path).toBe(status)
      expect(denied(), path).toEqual([expect.objectContaining({ type: 'security', sub: user.sub, target })])
    }
    // An unknown object is a plain 404: no event (it does not exist, nothing was refused).
    log.mockClear()
    expect((await request(fetch, { as: user, path: '/api/tower/findings/00000000-0000-4000-8000-000000000000' })).status).toBe(404)
    expect(denied()).toEqual([])
  })

  it('answers 400 to a zone with a vertex outside the site plan of the point, and keeps no draft', async () => {
    const body = { name: 'Z-Lejos', kind: 'monitoring', polygon: [[900, 900], [950, 900], [950, 950]], activeEventTypeIds: [], schedule: 'always' }
    expect((await request(fetch, { as: USERS.admin, method: 'POST', path: '/api/tower/zones', body: { ...body, pointId: 'P-04' } })).status).toBe(400)
    expect((await request(fetch, { as: USERS.admin, method: 'PUT', path: '/api/tower/zones/Z-P02-BER', body })).status).toBe(400)
    for (const pointId of ['P-02', 'P-04']) {
      expect(((await request(fetch, { as: USERS.admin, path: '/api/tower/zones', query: { pointId } })).json as { draft: unknown }).draft).toBeNull()
    }
    expect(towerState().audit.some(e => e.action === 'zone_draft_save')).toBe(false)
  })
})

describe('no example files (ADR 0020)', () => {
  const SERVER = fileURLToPath(new URL('..', import.meta.url))
  const sources = (dir: string): string[] => readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter(e => e.isFile() && /\.ts$/.test(e.name) && !e.parentPath.split(/[\\/]/).includes('tests') && !/\.spec\.ts$/.test(e.name))
    .map(e => join(e.parentPath, e.name))

  it('has no server code that reads the old example files or the synthetic media', () => {
    const offenders = sources(SERVER).filter(file => /fixtures\/tower|fixturesDir|syntheticSource|syntheticMediaDir|tower-media|mockNow|datasetTime/.test(readFileSync(file, 'utf8')))
    expect(offenders).toEqual([])
  })
})

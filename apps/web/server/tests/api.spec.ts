// Tests of the base API (`/api/me`, `/api/health`) behind the real auth middleware (ADR 0014).
// The session cookie (nuxt-auth-utils) and the server session (Valkey) are simulated.
import { fileURLToPath } from 'node:url'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { permissionsFor } from '#shared/auth/permissions'
import { setDbFault } from '../database/health'
import authMiddleware from '../middleware/01.auth'
import { ensureFreshSession } from '../utils/session-refresh'
import { getServerSession } from '../utils/session-store'
import type { ServerSession } from '../utils/session-store'
import type { TestFetch } from './harness'
import { createHandlerApp, handlerFiles, request } from './harness'

const ping = vi.fn()
vi.mock('../utils/valkey', () => ({ valkey: () => ({ ping }) }))
const dbPing = vi.fn()
vi.mock('../utils/db', () => ({ dbPing: () => dbPing() }))
vi.mock('../utils/session-store', () => ({ getServerSession: vi.fn() }))
vi.mock('../utils/session-refresh', () => ({ ensureFreshSession: vi.fn() }))
// Every request of this spec carries a session cookie: the session middleware reads the (simulated) session.
// session-cookie.spec.ts tests a request without the cookie.
vi.mock('../utils/session-cookie', () => ({ hasSessionCookie: () => true }))

const API_DIR = fileURLToPath(new URL('../api', import.meta.url))
const getUserSession = vi.fn()
const clearUserSession = vi.fn()
const cookieUser = { sub: 'u-test-01', name: 'Usuario de prueba', email: 'u-test-01@test.invalid', roles: ['admin'] }
const serverSession = (patch: Partial<ServerSession> = {}): ServerSession => ({
  sub: cookieUser.sub, roles: ['viewer'], accessToken: 'test-access-token', accessExpiresAt: Date.now() + 60_000, createdAt: Date.now(), ...patch,
})

let fetch: TestFetch

beforeAll(async () => {
  vi.spyOn(console, 'info').mockImplementation(() => undefined)
  // Auto-imports of nuxt-auth-utils: the session cookie.
  vi.stubGlobal('getUserSession', getUserSession)
  vi.stubGlobal('clearUserSession', clearUserSession)
  fetch = (await createHandlerApp(API_DIR, [authMiddleware])).fetch
})

beforeEach(() => {
  vi.clearAllMocks()
  getUserSession.mockResolvedValue({ user: cookieUser, secure: { sid: 'sid-1' } })
  vi.mocked(getServerSession).mockResolvedValue(serverSession())
  vi.mocked(ensureFreshSession).mockImplementation(async (_sid, session) => session)
  ping.mockResolvedValue('PONG')
  dbPing.mockResolvedValue(undefined)
})

describe('base API handlers', () => {
  it('has a test for every handler file', () => {
    expect(handlerFiles(API_DIR)).toEqual(['health.get.ts', 'me.get.ts'])
  })

  it.each(['/api/me', '/api/health'])('%s answers 401 without a session cookie', async (path) => {
    getUserSession.mockResolvedValue({})
    expect((await request(fetch, { path })).status).toBe(401)
    expect(getServerSession).not.toHaveBeenCalled()
  })

  it.each(['/api/me', '/api/health'])('%s answers 401 when the server session is revoked or expired', async (path) => {
    vi.mocked(getServerSession).mockResolvedValue(null)
    expect((await request(fetch, { path })).status).toBe(401)
    expect(clearUserSession).toHaveBeenCalledOnce()
  })

  it('answers 401 when the server session belongs to another user', async () => {
    vi.mocked(getServerSession).mockResolvedValue(serverSession({ sub: 'u-test-02' }))
    expect((await request(fetch, { path: '/api/me' })).status).toBe(401)
    expect(ensureFreshSession).not.toHaveBeenCalled()
  })

  it('answers 401 when the token refresh fails', async () => {
    vi.mocked(ensureFreshSession).mockResolvedValue(null)
    expect((await request(fetch, { path: '/api/me' })).status).toBe(401)
    expect(clearUserSession).toHaveBeenCalledOnce()
  })

  it('/api/me gives the roles of the server session, not the roles of the cookie', async () => {
    const res = await request(fetch, { path: '/api/me' })
    expect(res.status).toBe(200)
    expect(res.json).toEqual({
      user: { sub: cookieUser.sub, name: cookieUser.name, email: cookieUser.email, roles: ['viewer'] },
      permissions: permissionsFor(['viewer']),
    })
    // No token and no session id in the response.
    expect(res.text).not.toContain('test-access-token')
    expect(res.text).not.toContain('sid-1')
  })

  it('/api/me gives no permissions to a user with an unknown role', async () => {
    vi.mocked(getServerSession).mockResolvedValue(serverSession({ roles: ['superuser'] }))
    expect((await request(fetch, { path: '/api/me' })).json).toMatchObject({ permissions: [] })
  })

  it('/api/health gives the status of each dependency without internal details', async () => {
    expect((await request(fetch, { path: '/api/health' })).json).toEqual({ web: 'ok', cache: 'ok', db: 'ok' })
    ping.mockRejectedValue(new Error('connect ECONNREFUSED 10.0.0.5:6379'))
    const down = await request(fetch, { path: '/api/health' })
    expect(down.status).toBe(200)
    expect(down.json).toEqual({ web: 'ok', cache: 'error', db: 'ok' })
    expect(down.text).not.toContain('ECONNREFUSED')
    ping.mockResolvedValue('PONG')
    dbPing.mockRejectedValue(new Error('Login failed for user gchub_app (10.0.0.6:1433)'))
    const dbDown = await request(fetch, { path: '/api/health' })
    expect(dbDown.status).toBe(200)
    expect(dbDown.json).toEqual({ web: 'ok', cache: 'ok', db: 'error' })
    expect(dbDown.text).not.toContain('gchub_app')
  })

  it.each(['ingest_commit_failed', 'schema_mismatch', 'startup_failed'] as const)('/api/health gives db error during the fault %s (ingestion stopped, startup waiting), even when the ping answers', async (fault) => {
    setDbFault(fault)
    try {
      const stopped = await request(fetch, { path: '/api/health' })
      expect(stopped.json).toEqual({ web: 'ok', cache: 'ok', db: 'error' })
      // Only the closed value: no reason code of the fault.
      expect(stopped.text).not.toContain(fault)
      expect(dbPing).not.toHaveBeenCalled()
    }
    finally {
      setDbFault(null)
    }
    expect((await request(fetch, { path: '/api/health' })).json).toEqual({ web: 'ok', cache: 'ok', db: 'ok' })
  })

  it('does not ask for a session on the public session route or outside /api', async () => {
    getUserSession.mockResolvedValue({})
    // A cookie without a user: the session route answers an empty session and expires the cookie.
    const session = await request(fetch, { path: '/api/_auth/session' })
    expect([session.status, session.json]).toEqual([200, {}])
    expect(clearUserSession).toHaveBeenCalledOnce()
    // No handler in this test app: 404 means that the middleware let the request pass.
    expect((await request(fetch, { path: '/login' })).status).toBe(404)
    expect((await request(fetch, { path: '/api/_auth/session/extra' })).status).toBe(401)
    // Only GET and HEAD of the session route are public: the DELETE of nuxt-auth-utils needs a session.
    expect((await request(fetch, { method: 'DELETE', path: '/api/_auth/session' })).status).toBe(401)
  })

  it.each(['/api/me', '/api/health'])('%s answers 400 to an unknown query parameter (AGENTS.md 5.3)', async (path) => {
    expect((await request(fetch, { path, query: { x: 1 } })).status).toBe(400)
  })
})

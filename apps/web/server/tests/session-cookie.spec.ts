// No session cookie for a request without a login (AGENTS.md 5.1). `getUserSession` (the session of `nuxt/server`)
// creates and seals a new session when the request has no valid cookie: the auth middleware must not call it for a
// request without the cookie, and must expire (never replace) a cookie without a user. The production build check
// (curl, see 04_contrato_api.md §7) covers the cookie of the real module.
import { createApp, createRouter, defineEventHandler, toWebHandler } from 'h3'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import authMiddleware from '../middleware/01.auth'
import { getServerSession } from '../utils/session-store'
import { testRuntimeConfig } from './runtime-config'

vi.mock('../utils/session-store', () => ({ getServerSession: vi.fn() }))
vi.mock('../utils/session-refresh', () => ({ ensureFreshSession: vi.fn(async (_sid: string, session: unknown) => session) }))

const getUserSession = vi.fn()
const clearUserSession = vi.fn()
const user = { sub: 'u-test-01', name: 'Usuario de prueba', roles: ['viewer'] }

const router = createRouter()
router.get('/api/_auth/session', defineEventHandler(() => ({ user })))
router.get('/api/tower/points', defineEventHandler(() => ({ ok: true })))
const h3 = createApp()
h3.use(authMiddleware)
h3.use(router)
const handler = toWebHandler(h3)
const send = (path: string, init: RequestInit = {}) => handler(new Request(new URL(path, testRuntimeConfig.public.appOrigin), init))

beforeAll(() => {
  vi.spyOn(console, 'info').mockImplementation(() => undefined)
  vi.stubGlobal('getUserSession', getUserSession)
  vi.stubGlobal('clearUserSession', clearUserSession)
})
beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(getServerSession).mockResolvedValue({ sub: user.sub, roles: ['viewer'], accessToken: 'test-access-token', accessExpiresAt: Date.now() + 60_000, createdAt: Date.now() })
})

describe('session cookie of a request without a login', () => {
  it.each([
    ['OPTIONS', '/api/tower/points', 401],
    ['GET', '/api/tower/points', 401],
    ['DELETE', '/api/_auth/session', 401],
  ])('%s %s answers %i without reading the session', async (method, path, status) => {
    const res = await send(path, { method })
    expect(res.status).toBe(status)
    expect(getUserSession).not.toHaveBeenCalled()
    expect(clearUserSession).not.toHaveBeenCalled()
  })

  it('answers the session route of an anonymous client with an empty session, without reading it', async () => {
    const res = await send('/api/_auth/session')
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({})
    expect(getUserSession).not.toHaveBeenCalled()
  })

  it('treats an empty cookie as no cookie', async () => {
    expect((await send('/api/tower/points', { headers: { cookie: 'gchub-session=' } })).status).toBe(401)
    expect(getUserSession).not.toHaveBeenCalled()
  })

  it('expires a cookie without a user (bad seal, old secret) on the API and on the session route', async () => {
    getUserSession.mockResolvedValue({ id: 'new-empty-session' })
    const headers = { cookie: 'gchub-session=Fe26.2**not-a-valid-seal' }
    expect((await send('/api/tower/points', { headers })).status).toBe(401)
    const session = await send('/api/_auth/session', { headers })
    expect(session.status).toBe(200)
    expect(await session.json()).toEqual({})
    expect(clearUserSession).toHaveBeenCalledTimes(2)
  })

  it('lets a valid session through, on the API and on the session route', async () => {
    getUserSession.mockResolvedValue({ user, secure: { sid: 'sid-1' } })
    const headers = { cookie: 'gchub-session=Fe26.2**valid' }
    expect((await send('/api/tower/points', { headers })).status).toBe(200)
    expect(await (await send('/api/_auth/session', { headers })).json()).toEqual({ user })
    expect(clearUserSession).not.toHaveBeenCalled()
  })

  it('shows no identity on the session route when the server session is revoked or expired', async () => {
    getUserSession.mockResolvedValue({ user, secure: { sid: 'sid-1' } })
    vi.mocked(getServerSession).mockResolvedValue(null)
    const res = await send('/api/_auth/session', { headers: { cookie: 'gchub-session=Fe26.2**valid' } })
    expect(await res.json()).toEqual({})
    expect(clearUserSession).toHaveBeenCalledOnce()
  })
})

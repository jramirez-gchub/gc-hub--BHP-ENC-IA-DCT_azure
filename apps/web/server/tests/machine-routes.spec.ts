// The only machine endpoint (the evidence upload of the edge, ADR 0018) skips the session middleware
// and the origin middleware. These tests check that the exception is exact: every other route and
// method still needs a session and the origin check.
import { existsSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import type { EventHandler } from 'h3'
import { createApp, eventHandler, toWebHandler } from 'h3'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import authMiddleware from '../middleware/01.auth'
import originMiddleware from '../middleware/02.origin'
import { isEdgeUploadRequest } from '../utils/machine-routes'
import { fill, handlerFiles, routeOf } from './harness'
import { testRuntimeConfig } from './runtime-config'

vi.mock('../utils/session-store', () => ({ getServerSession: vi.fn() }))
vi.mock('../utils/session-refresh', () => ({ ensureFreshSession: vi.fn() }))

const ORIGIN = testRuntimeConfig.public.appOrigin
const UUID = '3f2b8c1e-5a7d-4e9b-8c3a-1d2e3f4a5b6c'
const UPLOAD = `/api/edge/v1/evidence/${UUID}/clip`
const getUserSession = vi.fn()

function appWith(middleware: EventHandler) {
  const app = createApp()
  app.use(middleware)
  app.use(eventHandler(() => 'passed'))
  return toWebHandler(app)
}

let auth: ReturnType<typeof toWebHandler>
let origin: ReturnType<typeof toWebHandler>

beforeAll(() => {
  vi.spyOn(console, 'info').mockImplementation(() => undefined)
  vi.stubGlobal('getUserSession', getUserSession)
  vi.stubGlobal('clearUserSession', vi.fn())
  auth = appWith(authMiddleware)
  origin = appWith(originMiddleware)
})

beforeEach(() => {
  // No session cookie in every case.
  getUserSession.mockResolvedValue({})
})

const status = async (handler: ReturnType<typeof toWebHandler>, method: string, path: string, headers: Record<string, string> = {}) =>
  (await handler(new Request(new URL(path, ORIGIN), { method, headers }))).status

describe('machine route exception', () => {
  it('matches only PUT on the exact upload path', () => {
    expect(isEdgeUploadRequest('PUT', UPLOAD)).toBe(true)
    expect(isEdgeUploadRequest('PUT', `/api/edge/v1/evidence/${UUID}/thumbnail`)).toBe(true)
    for (const [method, path] of [
      ['POST', UPLOAD],
      ['GET', UPLOAD],
      ['DELETE', UPLOAD],
      ['PUT', `${UPLOAD}/`],
      ['PUT', `${UPLOAD}/x`],
      ['PUT', `/api/edge/v1/evidence/${UUID}/image`],
      ['PUT', `/api/edge/v1/evidence/${UUID.toUpperCase()}/clip`],
      ['PUT', `/api/edge/v1/evidence/${UUID}`],
      ['PUT', `/api/edge/v2/evidence/${UUID}/clip`],
      ['PUT', `/x/api/edge/v1/evidence/${UUID}/clip`],
      ['PUT', '/api/ola1/zones/Z-P01-ACC'],
    ] as const) {
      expect(isEdgeUploadRequest(method, path), `${method} ${path}`).toBe(false)
    }
  })

  it('lets the upload pass the session middleware without a session (the handler checks the token)', async () => {
    expect(await status(auth, 'PUT', UPLOAD)).toBe(200)
    expect(getUserSession).not.toHaveBeenCalled()
  })

  it('still needs a session for every other method and path, also after dot segments', async () => {
    expect(await status(auth, 'GET', UPLOAD)).toBe(401)
    expect(await status(auth, 'POST', UPLOAD)).toBe(401)
    expect(await status(auth, 'PUT', `${UPLOAD}/`)).toBe(401)
    expect(await status(auth, 'PUT', `/api/edge/v1/evidence/${UUID}/image`)).toBe(401)
    expect(await status(auth, 'PUT', `${UPLOAD}/../../../../../ola1/zones/Z-P01-ACC`)).toBe(401)
    expect(await status(auth, 'PUT', `/api/edge/v1/evidence/${UUID}/%2e%2e/%2e%2e/%2e%2e/%2e%2e/ola1/points`)).toBe(401)
    expect(await status(auth, 'PUT', '/api/ola1/zones/Z-P01-ACC')).toBe(401)
    expect(await status(auth, 'GET', '/api/ola1/points')).toBe(401)
  })

  it('lets the upload pass the origin check without Origin, and only the upload', async () => {
    expect(await status(origin, 'PUT', UPLOAD)).toBe(200)
    expect(await status(origin, 'POST', UPLOAD)).toBe(403)
    expect(await status(origin, 'PUT', `/api/edge/v1/evidence/${UUID}/image`)).toBe(403)
    expect(await status(origin, 'PUT', '/api/ola1/zones/Z-P01-ACC')).toBe(403)
    expect(await status(origin, 'PUT', `${UPLOAD}/../../../../../ola1/zones/Z-P01-ACC`)).toBe(403)
  })

  it('covers no other handler of the application', () => {
    const roots = [fileURLToPath(new URL('../api', import.meta.url))]
    const layers = fileURLToPath(new URL('../../layers', import.meta.url))
    for (const layer of readdirSync(layers)) roots.push(`${layers}/${layer}/server/api`)
    const matched: string[] = []
    for (const root of roots) {
      if (!existsSync(root)) continue
      for (const file of handlerFiles(root)) {
        const route = routeOf(file)
        const params = Object.fromEntries([...route.path.matchAll(/:(\w+)/g)].map(([, name]) => [name!, name === 'kind' ? 'clip' : UUID]))
        for (const method of ['GET', 'POST', 'PUT', 'PATCH', 'DELETE']) {
          if (isEdgeUploadRequest(method, fill(route.path, params))) matched.push(`${method} ${file}`)
        }
      }
    }
    expect(matched).toEqual(['PUT edge/v1/evidence/[findingId]/[kind].put.ts'])
  })
})

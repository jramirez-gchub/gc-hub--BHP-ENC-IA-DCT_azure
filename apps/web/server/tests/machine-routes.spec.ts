// The machine endpoints (evidence and snapshot upload of the edge, relay hook; ADR 0018 and ADR 0019) skip the
// session middleware and the origin middleware, only in the sim mode. These tests check that the exception is exact:
// every other route, method and raw request target still needs a session and the origin check.
// The `Request`-based tests below get a URL that the WHATWG parser already normalized. The tests of the raw request
// target send the request line over a real socket to a real h3 listener, as Nitro receives it.
import { existsSync, readdirSync } from 'node:fs'
import type { Server } from 'node:http'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { connect } from 'node:net'
import { fileURLToPath } from 'node:url'
import type { EventHandler } from 'h3'
import { createApp, createRouter, eventHandler, toNodeListener, toWebHandler } from 'h3'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import authMiddleware from '../middleware/01.auth'
import originMiddleware from '../middleware/02.origin'
import { isEdgeUploadRequest, isMachineRequest, machineRoute } from '../utils/machine-routes'
import { fill, handlerFiles, routeOf } from './harness'
import { testRuntimeConfig } from './runtime-config'

/** Test values only: a complete sim mode configuration, so `edgeModeActive()` is true. */
const SIM_ON = {
  enabled: true,
  mqttUrl: 'mqtts://mqtt.test.invalid:8883',
  caFile: '/pki/test/ca.crt',
  certFile: '/pki/test/client.crt',
  keyFile: '/pki/test/client.key',
  evidenceDir: '/tmp/gchub-test-evidence-not-used',
  uploadToken: 'test-upload-token-0123456789abcdef-not-a-secret',
}
const SIM_OFF = { ...testRuntimeConfig.tower.edge }
const simMode = (on: boolean) => Object.assign(testRuntimeConfig.tower.edge, on ? SIM_ON : SIM_OFF)

vi.mock('../utils/session-store', () => ({ getServerSession: vi.fn() }))
vi.mock('../utils/session-refresh', () => ({ ensureFreshSession: vi.fn() }))
// Every request of this spec carries a session cookie: the session middleware reads the (simulated) session.
// session-cookie.spec.ts tests a request without the cookie.
vi.mock('../utils/session-cookie', () => ({ hasSessionCookie: () => true }))

const ORIGIN = testRuntimeConfig.public.appOrigin
const UUID = '3f2b8c1e-5a7d-4e9b-8c3a-1d2e3f4a5b6c'
const UPLOAD = `/api/edge/v1/evidence/${UUID}/clip`
const SNAPSHOT = `/api/edge/v1/snapshots/${UUID}`
const RELAY = '/api/edge/v1/relay/auth'
const ARTIFACT = `/api/edge/v1/releases/${UUID}/artifacts/sim-edge-0.2.0.tar`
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
  // No session cookie in every case. The sim mode is on, unless a test turns it off.
  getUserSession.mockReset()
  getUserSession.mockResolvedValue({})
  simMode(true)
})

afterAll(() => {
  simMode(false)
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
      ['PUT', '/api/tower/zones/Z-P01-ACC'],
    ] as const) {
      expect(isEdgeUploadRequest(method, path), `${method} ${path}`).toBe(false)
    }
  })

  it('matches only PUT on the snapshot path and only POST on the relay hook path', () => {
    expect(machineRoute('PUT', SNAPSHOT)).toBe('snapshot')
    expect(machineRoute('POST', RELAY)).toBe('relay_auth')
    expect(machineRoute('PUT', UPLOAD)).toBe('evidence')
    for (const [method, path] of [
      ['POST', SNAPSHOT],
      ['GET', SNAPSHOT],
      ['PUT', `${SNAPSHOT}/`],
      ['PUT', `${SNAPSHOT}/x`],
      ['PUT', `/api/edge/v1/snapshots/${UUID.toUpperCase()}`],
      ['PUT', '/api/edge/v1/snapshots/P-01-PAN-1'],
      ['GET', RELAY],
      ['PUT', RELAY],
      ['POST', `${RELAY}/`],
      ['POST', `${RELAY}/x`],
      ['POST', '/api/edge/v1/relay'],
      ['POST', '/api/edge/v2/relay/auth'],
      ['POST', `/x${RELAY}`],
      ['POST', '/api/tower/cameras/P-01-PAN-1/live/whep'],
    ] as const) {
      expect(isMachineRequest(method, path), `${method} ${path}`).toBe(false)
    }
  })

  it('matches only GET on the exact release artifact path (ADR 0028)', () => {
    expect(machineRoute('GET', ARTIFACT)).toBe('release_artifact')
    expect(machineRoute('GET', `/api/edge/v1/releases/${UUID}/artifacts/epp-v1.4.onnx`)).toBe('release_artifact')
    expect(machineRoute('GET', `/api/edge/v1/releases/${UUID}/artifacts/a_b-c.d`)).toBe('release_artifact')
    for (const [method, path] of [
      ['POST', ARTIFACT],
      ['PUT', ARTIFACT],
      ['DELETE', ARTIFACT],
      ['HEAD', ARTIFACT],
      ['GET', `${ARTIFACT}/`],
      ['GET', `${ARTIFACT}?x=1`],
      ['GET', `/api/edge/v1/releases/${UUID.toUpperCase()}/artifacts/sim-edge-0.2.0.tar`],
      ['GET', `/api/edge/v1/releases/${UUID}/artifacts/Sim-edge-0.2.0.tar`],
      ['GET', `/api/edge/v1/releases/${UUID}/artifacts/..`],
      ['GET', `/api/edge/v1/releases/${UUID}/artifacts/.`],
      ['GET', `/api/edge/v1/releases/${UUID}/artifacts/.hidden`],
      ['GET', `/api/edge/v1/releases/${UUID}/artifacts/%2e%2e`],
      ['GET', `/api/edge/v1/releases/${UUID}/artifacts/a%2fb`],
      ['GET', `/api/edge/v1/releases/${UUID}/artifacts/a/b`],
      ['GET', `/api/edge/v1/releases/${UUID}/artifacts/`],
      ['GET', `/api/edge/v1/releases/${UUID}/artifacts/${'a'.repeat(65)}`],
      ['GET', `/api/edge/v1/releases/${UUID}/artifacts/../../../tower/points`],
      ['GET', `/api/edge/v1/releases/${UUID}`],
      ['GET', `/api/edge/v1/releases/not-a-uuid/artifacts/x.tar`],
      ['GET', `/api/edge/v2/releases/${UUID}/artifacts/x.tar`],
      ['GET', `/x/api/edge/v1/releases/${UUID}/artifacts/x.tar`],
    ] as const) {
      expect(isMachineRequest(method, path), `${method} ${path}`).toBe(false)
    }
  })

  it('lets the release artifact download pass without a session, and only it', async () => {
    expect(await status(auth, 'GET', ARTIFACT)).toBe(200)
    expect(getUserSession).not.toHaveBeenCalled()
    expect(await status(auth, 'POST', ARTIFACT)).toBe(401)
    expect(await status(auth, 'GET', `${ARTIFACT}/`)).toBe(401)
    expect(await status(auth, 'GET', `${ARTIFACT}/../../../../../../tower/points`)).toBe(401)
    expect(await status(auth, 'GET', `/api/edge/v1/releases/${UUID}/artifacts/%2e%2e/%2e%2e/%2e%2e/%2e%2e/tower/points`)).toBe(401)
    expect(await status(auth, 'GET', `/api/edge/v1/releases/${UUID.toUpperCase()}/artifacts/sim-edge-0.2.0.tar`)).toBe(401)
    simMode(false)
    expect(await status(auth, 'GET', ARTIFACT)).toBe(401)
  })

  it('lets the upload pass the session middleware without a session (the handler checks the token)', async () => {
    expect(await status(auth, 'PUT', UPLOAD)).toBe(200)
    expect(getUserSession).not.toHaveBeenCalled()
  })

  it('lets the snapshot upload and the relay hook pass without a session, and only them', async () => {
    expect(await status(auth, 'PUT', SNAPSHOT)).toBe(200)
    expect(await status(auth, 'POST', RELAY)).toBe(200)
    expect(getUserSession).not.toHaveBeenCalled()
    expect(await status(auth, 'GET', RELAY)).toBe(401)
    expect(await status(auth, 'POST', SNAPSHOT)).toBe(401)
    expect(await status(auth, 'POST', `${RELAY}/../../../../tower/zones/publish`)).toBe(401)
    expect(await status(auth, 'POST', `/api/edge/v1/relay/%2e%2e/%2e%2e/%2e%2e/tower/zones/publish`)).toBe(401)
    expect(await status(auth, 'PUT', `${SNAPSHOT}/../../../tower/zones/Z-P01-ACC`)).toBe(401)
    expect(await status(origin, 'POST', RELAY)).toBe(200)
    expect(await status(origin, 'PUT', SNAPSHOT)).toBe(200)
    expect(await status(origin, 'POST', '/api/tower/cameras/P-01-PAN-1/live/whep')).toBe(403)
  })

  it('still needs a session for every other method and path, also after dot segments', async () => {
    expect(await status(auth, 'GET', UPLOAD)).toBe(401)
    expect(await status(auth, 'POST', UPLOAD)).toBe(401)
    expect(await status(auth, 'PUT', `${UPLOAD}/`)).toBe(401)
    expect(await status(auth, 'PUT', `/api/edge/v1/evidence/${UUID}/image`)).toBe(401)
    expect(await status(auth, 'PUT', `${UPLOAD}/../../../../../tower/zones/Z-P01-ACC`)).toBe(401)
    expect(await status(auth, 'PUT', `/api/edge/v1/evidence/${UUID}/%2e%2e/%2e%2e/%2e%2e/%2e%2e/tower/points`)).toBe(401)
    expect(await status(auth, 'PUT', '/api/tower/zones/Z-P01-ACC')).toBe(401)
    expect(await status(auth, 'GET', '/api/tower/points')).toBe(401)
  })

  it('grants no exception when the sim mode is off: a machine path is like any other /api path', async () => {
    simMode(false)
    expect(await status(auth, 'PUT', UPLOAD)).toBe(401)
    expect(await status(auth, 'PUT', SNAPSHOT)).toBe(401)
    expect(await status(auth, 'POST', RELAY)).toBe(401)
    expect(getUserSession).toHaveBeenCalledTimes(3)
    expect(await status(origin, 'PUT', UPLOAD)).toBe(403)
    expect(await status(origin, 'POST', RELAY)).toBe(403)
  })

  it('lets the upload pass the origin check without Origin, and only the upload', async () => {
    expect(await status(origin, 'PUT', UPLOAD)).toBe(200)
    expect(await status(origin, 'POST', UPLOAD)).toBe(403)
    expect(await status(origin, 'PUT', `/api/edge/v1/evidence/${UUID}/image`)).toBe(403)
    expect(await status(origin, 'PUT', '/api/tower/zones/Z-P01-ACC')).toBe(403)
    expect(await status(origin, 'PUT', `${UPLOAD}/../../../../../tower/zones/Z-P01-ACC`)).toBe(403)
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
          if (isMachineRequest(method, fill(route.path, params))) matched.push(`${method} ${file}`)
        }
      }
    }
    expect(matched.sort()).toEqual([
      'GET edge/v1/releases/[releaseId]/artifacts/[name].get.ts',
      'POST edge/v1/relay/auth.post.ts',
      'PUT edge/v1/evidence/[findingId]/[kind].put.ts',
      'PUT edge/v1/snapshots/[requestId].put.ts',
    ])
  })
})

// ---------------------------------------------------------------- raw request target over a real socket
/** Handlers reached through the raw servers. */
const reachedHandlers: string[] = []

/** Stand-ins of the routes that Nitro registers: the same h3 router, the same middlewares before it. */
function rawServer(middleware: EventHandler): Promise<Server> {
  const app = createApp()
  app.use(middleware)
  const router = createRouter()
  const reached = (name: string) => eventHandler((event) => {
    reachedHandlers.push(name)
    return { handler: name, routed: event.path }
  })
  router.put('/api/tower/zones/:id', reached('zones'))
  router.post('/api/tower/zones/publish', reached('zones-publish'))
  router.put('/api/edge/v1/evidence/:findingId/:kind', reached('evidence'))
  router.put('/api/edge/v1/snapshots/:requestId', reached('snapshot'))
  router.post('/api/edge/v1/relay/auth', reached('relay'))
  router.get('/api/edge/v1/releases/:releaseId/artifacts/:name', reached('release'))
  router.get('/api/tower/points', reached('points'))
  app.use(router)
  const server = createServer(toNodeListener(app))
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server)))
}

/** Sends one request line as is (no URL parsing on the client) and returns the status code. */
function rawStatus(server: Server, method: string, target: string, headers: Record<string, string> = {}): Promise<number> {
  const { port } = server.address() as AddressInfo
  const lines = [`${method} ${target} HTTP/1.1`, 'Host: localhost', 'Content-Length: 0', 'Connection: close', ...Object.entries(headers).map(([k, v]) => `${k}: ${v}`)]
  return new Promise((resolve, reject) => {
    const socket = connect(port, '127.0.0.1', () => socket.write(`${lines.join('\r\n')}\r\n\r\n`))
    let out = ''
    socket.on('data', (d) => {
      out += d.toString('latin1')
    })
    socket.on('error', reject)
    socket.on('end', () => resolve(Number(/^HTTP\/1\.1 (\d{3})/.exec(out)?.[1] ?? 0)))
  })
}

describe('machine route exception on the raw request target', () => {
  let authServer: Server
  let originServer: Server

  beforeAll(async () => {
    authServer = await rawServer(authMiddleware)
    originServer = await rawServer(originMiddleware)
  })

  afterAll(() => {
    authServer.close()
    originServer.close()
  })

  beforeEach(() => {
    reachedHandlers.length = 0
  })

  it('skips the session check only for the exact raw paths and methods, also with a query', async () => {
    expect(await rawStatus(authServer, 'PUT', UPLOAD)).toBe(200)
    expect(await rawStatus(authServer, 'PUT', SNAPSHOT)).toBe(200)
    expect(await rawStatus(authServer, 'POST', RELAY)).toBe(200)
    expect(await rawStatus(authServer, 'POST', `${RELAY}?x=1`)).toBe(200)
    expect(await rawStatus(authServer, 'GET', ARTIFACT)).toBe(200)
    expect(getUserSession).not.toHaveBeenCalled()
  })

  // Every target is routed to a handler (or to no handler) by the raw path; none may skip the session middleware.
  const BYPASS_ATTEMPTS: [string, string][] = [
    // Backslashes: the WHATWG parser turns them into slashes, the router does not.
    ['PUT', `/api/tower/zones/..\\..\\edge\\v1\\snapshots\\${UUID}`],
    ['PUT', `/api/tower/zones/..\\..\\edge\\v1\\evidence\\${UUID}\\clip`],
    ['POST', '/api/tower/zones/..\\..\\edge\\v1\\relay\\auth'],
    ['PUT', `/api/edge\\v1\\snapshots\\${UUID}`],
    ['PUT', `${SNAPSHOT}\\..\\..\\..\\tower\\zones\\Z-P01-ACC`],
    // Normalized out of /api (`/x`), but routed to a handler under /api.
    ['PUT', '/api/tower/zones/..\\..\\..\\..\\x'],
    // Encoded slashes, dots and letters: h3 decodes some of them before the router.
    ['PUT', `/api/edge/v1/snapshots%2f${UUID}`],
    ['PUT', `/api/edge/v1/snapshots%2F${UUID}`],
    ['PUT', `/api/edge/v1/%73napshots/${UUID}`],
    ['POST', '/api/edge/v1/relay/%61uth'],
    ['POST', '/api/edge/v1/relay/auth%2e'],
    ['POST', '/api/edge/v1/relay/%2e%2e/relay/auth'],
    ['POST', '/api/tower/zones/%2e%2e%2f%2e%2e%2fedge/v1/relay/auth'],
    // Dot segments.
    ['POST', '/api/edge/v1/relay/./auth'],
    ['POST', '/api/edge/v1/x/../relay/auth'],
    ['PUT', `${SNAPSHOT}/../../../tower/zones/Z-P01-ACC`],
    ['POST', `${RELAY}/../../../../tower/zones/publish`],
    // Double slashes, upper case, trailing slash.
    ['POST', `/${RELAY}`],
    ['POST', '/api//edge/v1/relay/auth'],
    ['POST', '/api/edge/v1/relay//auth'],
    ['POST', '/API/edge/v1/relay/auth'],
    ['PUT', `/api/edge/v1/snapshots/${UUID.toUpperCase()}`],
    ['PUT', `${UPLOAD.replace('clip', 'CLIP')}`],
    ['POST', `${RELAY}/`],
    ['PUT', `${SNAPSHOT}/`],
    // Absolute form of the request target.
    ['POST', `http://localhost${RELAY}`],
    // The release artifact download (ADR 0028): dot segments, encodings, upper case, trailing slash.
    ['GET', `${ARTIFACT}/../../../../../../tower/points`],
    ['GET', `/api/edge/v1/releases/${UUID}/artifacts/%2e%2e/%2e%2e/%2e%2e/%2e%2e/tower/points`],
    ['GET', `/api/edge/v1/releases/${UUID}/artifacts/%2e%2e`],
    ['GET', `/api/edge/v1/releases/${UUID}/artifacts/%73im-edge-0.2.0.tar`],
    ['GET', `/api/edge/v1/releases/${UUID}/artifacts/..\\..\\..\\..\\..\\..\\tower\\points`],
    ['GET', `/api/edge/v1/releases/${UUID.toUpperCase()}/artifacts/sim-edge-0.2.0.tar`],
    ['GET', `${ARTIFACT}/`],
    ['GET', `/api/edge/v1/releases/${UUID}/artifacts/./sim-edge-0.2.0.tar`],
    ['GET', `/api/edge/v1/releases/${UUID}//artifacts/sim-edge-0.2.0.tar`],
    // Wrong method on an exact path.
    ['GET', RELAY],
    ['PUT', RELAY],
    ['POST', SNAPSHOT],
    ['DELETE', SNAPSHOT],
    ['POST', UPLOAD],
    ['PATCH', UPLOAD],
    ['POST', ARTIFACT],
    ['PUT', ARTIFACT],
  ]

  // `/API/…` is under no /api prefix and matches no route (the router is case-sensitive): 404, no handler.
  const NO_ROUTE = new Set(['/API/edge/v1/relay/auth'])

  it.each(BYPASS_ATTEMPTS)('runs the session middleware for %s %s', async (method, target) => {
    const code = await rawStatus(authServer, method, target)
    expect(reachedHandlers, 'no handler without the session middleware').toEqual([])
    if (NO_ROUTE.has(target)) {
      expect(code).toBe(404)
      return
    }
    expect(getUserSession, 'the session middleware must run').toHaveBeenCalledTimes(1)
    expect(code).toBe(401)
  })

  it.each(BYPASS_ATTEMPTS.filter(([method]) => method !== 'GET'))('runs the origin check for %s %s', async (method, target) => {
    expect(await rawStatus(originServer, method, target)).toBe(NO_ROUTE.has(target) ? 404 : 403)
    expect(reachedHandlers).toEqual([])
  })

  it('runs the session middleware for the exact paths when the sim mode is off', async () => {
    simMode(false)
    expect(await rawStatus(authServer, 'PUT', UPLOAD)).toBe(401)
    expect(await rawStatus(authServer, 'PUT', SNAPSHOT)).toBe(401)
    expect(await rawStatus(authServer, 'POST', RELAY)).toBe(401)
    expect(getUserSession).toHaveBeenCalledTimes(3)
    expect(await rawStatus(originServer, 'POST', RELAY)).toBe(403)
  })
})

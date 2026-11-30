// Tests of the body limit (`server/middleware/00.body-limit.ts`): a chunked body or a Content-Length over the route
// limit is refused before anything reads the body, also on the machine routes that skip the session check.
// The requests go over a real socket to a real h3 listener: the framing (Transfer-Encoding, Content-Length) and the
// bytes that the server reads from the socket are the ones of production.
import type { IncomingMessage, Server } from 'node:http'
import { createServer } from 'node:http'
import type { AddressInfo, Socket } from 'node:net'
import { connect } from 'node:net'
import { createApp, createRouter, eventHandler, readRawBody, toNodeListener } from 'h3'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import bodyLimitMiddleware from '../middleware/00.body-limit'
import authMiddleware from '../middleware/01.auth'
import { DEFAULT_BODY_LIMIT, MACHINE_BODY_LIMITS, refusalsToLog, WHEP_BODY_LIMIT } from '../utils/body-limit'
import { testRuntimeConfig } from './runtime-config'

vi.mock('../utils/session-store', () => ({ getServerSession: vi.fn() }))
vi.mock('../utils/session-refresh', () => ({ ensureFreshSession: vi.fn() }))
// Every request of this spec carries a session cookie: the session middleware reads the (simulated) session.
// session-cookie.spec.ts tests a request without the cookie.
vi.mock('../utils/session-cookie', () => ({ hasSessionCookie: () => true }))

const UUID = '3f2b8c1e-5a7d-4e9b-8c3a-1d2e3f4a5b6c'
const UPLOAD = `/api/edge/v1/evidence/${UUID}/clip`
const SNAPSHOT = `/api/edge/v1/snapshots/${UUID}`
const RELAY = '/api/edge/v1/relay/auth'
const WHEP = '/api/tower/cameras/P-01-PTZ-1/live/whep'
const INCIDENTS = '/api/tower/incidents'
const MIB = 1024 * 1024

/** Test values only: a complete sim mode configuration, so the machine routes exist. */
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

const getUserSession = vi.fn()
/** Bytes that a handler read from a body. A refused request never reaches a handler. */
const handlerBytes: number[] = []
/** Bytes that the server read from each socket, when the socket closed. */
const socketBytes = new Map<Socket, number>()
let server: Server

beforeAll(async () => {
  vi.spyOn(console, 'info').mockImplementation(() => undefined)
  vi.stubGlobal('getUserSession', getUserSession)
  vi.stubGlobal('clearUserSession', vi.fn())
  const app = createApp()
  // The real order of the global middlewares: body limit first, then the session check.
  app.use(bodyLimitMiddleware)
  app.use(authMiddleware)
  const router = createRouter()
  // Each stand-in reads the whole body without a limit, like `readBody` of h3 or the xssValidator of nuxt-security.
  const reader = eventHandler(async (event) => {
    const body = await readRawBody(event, false)
    handlerBytes.push(body?.byteLength ?? 0)
    return { ok: true }
  })
  for (const path of [UPLOAD, SNAPSHOT]) router.put(path, reader)
  for (const path of [RELAY, WHEP, INCIDENTS]) router.post(path, reader)
  app.use(router)
  const listener = toNodeListener(app)
  server = createServer((req: IncomingMessage, res) => {
    const socket = req.socket
    if (!socketBytes.has(socket)) {
      socketBytes.set(socket, 0)
      socket.on('close', () => socketBytes.set(socket, socket.bytesRead))
    }
    void listener(req, res)
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
})

afterAll(() => {
  server.close()
  simMode(false)
})

beforeEach(() => {
  getUserSession.mockReset()
  getUserSession.mockResolvedValue({})
  handlerBytes.length = 0
  socketBytes.clear()
  simMode(true)
})

interface RawResult { status: number, closedEarly: boolean, sentBytes: number, serverBytes: number }

/**
 * Sends a request over a raw socket. `chunkedBytes`: a chunked body of that size, written in 64 KiB chunks while the
 * server accepts them. Else `contentLength` with `body` (only the headers when `body` is undefined).
 */
async function rawRequest(method: string, path: string, opts: { chunkedBytes?: number, contentLength?: number, body?: string }): Promise<RawResult> {
  const { port } = server.address() as AddressInfo
  const headers = [`${method} ${path} HTTP/1.1`, 'Host: localhost', 'Content-Type: application/octet-stream']
  if (opts.chunkedBytes !== undefined) headers.push('Transfer-Encoding: chunked')
  if (opts.contentLength !== undefined) headers.push(`Content-Length: ${opts.contentLength}`)
  const socket = connect(port, '127.0.0.1')
  let out = ''
  let closed = false
  let sentBytes = 0
  socket.on('data', (d) => {
    out += d.toString('latin1')
  })
  socket.on('error', () => undefined)
  const done = new Promise<void>(resolve => socket.on('close', () => {
    closed = true
    resolve()
  }))
  await new Promise<void>(resolve => socket.once('connect', resolve))
  socket.write(`${headers.join('\r\n')}\r\n\r\n`)
  if (opts.chunkedBytes !== undefined) {
    const chunk = Buffer.alloc(64 * 1024, 0x61)
    const frame = Buffer.concat([Buffer.from(`${chunk.byteLength.toString(16)}\r\n`), chunk, Buffer.from('\r\n')])
    while (sentBytes < opts.chunkedBytes && !closed && !socket.destroyed) {
      if (!socket.write(frame)) await Promise.race([new Promise(resolve => socket.once('drain', resolve)), done])
      sentBytes += chunk.byteLength
    }
    if (!closed && !socket.destroyed) socket.write('0\r\n\r\n')
  }
  else if (opts.body !== undefined) {
    socket.write(opts.body)
  }
  // The refusal closes the connection; a normal answer is followed by an idle socket that the test closes.
  await Promise.race([done, new Promise(resolve => setTimeout(resolve, 2000))])
  const closedEarly = closed && sentBytes < (opts.chunkedBytes ?? 0)
  socket.destroy()
  await done
  const status = Number(/^HTTP\/1\.1 (\d{3})/.exec(out)?.[1] ?? 0)
  const serverBytes = [...socketBytes.values()].reduce((a, b) => a + b, 0)
  return { status, closedEarly, sentBytes, serverBytes }
}

describe('body limit before any body read', () => {
  it.each([
    ['PUT', UPLOAD],
    ['PUT', SNAPSHOT],
    ['POST', RELAY],
    ['POST', WHEP],
    ['POST', INCIDENTS],
  ])('refuses a chunked 5 MiB body to %s %s with 411, without reading it', async (method, path) => {
    const res = await rawRequest(method, path, { chunkedBytes: 5 * MIB })
    expect(res.status).toBe(411)
    expect(handlerBytes, 'no handler read the body').toEqual([])
    expect(getUserSession, 'refused before the session check').not.toHaveBeenCalled()
    // Bounded memory: the server read at most a few socket buffers, never the 5 MiB.
    expect(res.serverBytes).toBeLessThan(1 * MIB)
    expect(res.closedEarly || res.sentBytes < 5 * MIB, 'the server closed the connection before the end of the body').toBe(true)
  })

  it.each([
    ['PUT', UPLOAD, MACHINE_BODY_LIMITS.evidence],
    ['PUT', SNAPSHOT, MACHINE_BODY_LIMITS.snapshot],
    ['POST', RELAY, MACHINE_BODY_LIMITS.relay_auth],
    ['POST', WHEP, WHEP_BODY_LIMIT],
    ['POST', INCIDENTS, DEFAULT_BODY_LIMIT],
  ])('refuses %s %s with 413 when Content-Length is over %i bytes, before the body arrives', async (method, path, limit) => {
    const res = await rawRequest(method, path, { contentLength: limit + 1 })
    expect(res.status).toBe(413)
    expect(handlerBytes).toEqual([])
    expect(getUserSession).not.toHaveBeenCalled()
  })

  it('gives the large limits of the machine routes only in the sim mode', async () => {
    simMode(false)
    expect((await rawRequest('PUT', UPLOAD, { contentLength: DEFAULT_BODY_LIMIT + 1 })).status).toBe(413)
    expect((await rawRequest('PUT', SNAPSHOT, { contentLength: DEFAULT_BODY_LIMIT + 1 })).status).toBe(413)
    // A non-exact path never gets the machine limit.
    simMode(true)
    expect((await rawRequest('PUT', `/api/tower/zones/..\\..\\edge\\v1\\evidence\\${UUID}\\clip`, { contentLength: DEFAULT_BODY_LIMIT + 1 })).status).toBe(413)
    expect((await rawRequest('PUT', `${UPLOAD}/`, { contentLength: DEFAULT_BODY_LIMIT + 1 })).status).toBe(413)
  })

  it('refuses a Content-Length that is not a plain number', async () => {
    // Node rejects most invalid values itself (400); the middleware refuses the rest (411).
    const res = await rawRequest('POST', INCIDENTS, { contentLength: '1e3' as unknown as number })
    expect([400, 411]).toContain(res.status)
    expect(handlerBytes).toEqual([])
  })

  it('lets a body with a Content-Length under the limit reach the next middleware', async () => {
    // The session check answers 401 for a normal route; the machine route reaches its handler.
    expect((await rawRequest('POST', INCIDENTS, { contentLength: 2, body: '{}' })).status).toBe(401)
    expect(getUserSession).toHaveBeenCalledTimes(1)
    expect((await rawRequest('POST', RELAY, { contentLength: 2, body: '{}' })).status).toBe(200)
    expect(handlerBytes).toEqual([2])
  })

  it('accepts a request without Content-Length and without Transfer-Encoding: an empty body (RFC 9112 §6.3)', async () => {
    expect((await rawRequest('POST', INCIDENTS, {})).status).toBe(401)
    expect((await rawRequest('POST', RELAY, {})).status).toBe(200)
    expect(handlerBytes).toEqual([0])
  })
})

describe('log lines of refused bodies', () => {
  it('writes at most one line per minute and reason, with the count of the interval', () => {
    const t0 = 5_000_000_000_000
    expect(refusalsToLog('test_reason', t0)).toBe(1)
    for (let i = 1; i < 100; i++) expect(refusalsToLog('test_reason', t0 + i)).toBe(0)
    expect(refusalsToLog('other_test_reason', t0)).toBe(1)
    expect(refusalsToLog('test_reason', t0 + 60_000)).toBe(100)
  })
})

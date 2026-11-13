/**
 * Control API and web console of the simulator (development only). `node:http`, no framework.
 * This server can change the simulation, so a hostile page in the same browser must not drive it:
 * Host allow-list, token or session cookie, SameSite=Strict, Origin and Sec-Fetch-Site checks, JSON only.
 */
import { createServer } from 'node:http'
import type { IncomingMessage, Server, ServerResponse } from 'node:http'
import type { AddressInfo, Socket } from 'node:net'
import type { SimConfig } from '../config.ts'
import type { Finding, Logger, SimContext, SiteView } from '../runtime/context.ts'
import { checkCredentials, clearedCookie, FailureLimiter, safeEqual, SessionStore, sessionCookie, sessionIdOf } from './auth.ts'
import { HttpError, parseWith, readJsonBody, sendError, sendJson } from './http.ts'
import { buildRoutes, stateOf, toHttpError } from './routes.ts'
import type { Route } from './routes.ts'
import { findingIdParam, loginBody, pointQuery } from './schemas.ts'
import { readStatic } from './static.ts'

export interface ControlServer {
  close(): Promise<void>
  port: number
}

const MAX_SSE_CLIENTS = 8
const STATE_PUSH_MS = 200
const HEARTBEAT_MS = 15_000
const LOGIN_MAX_FAILURES = 5
const AUTH_MAX_FAILURES = 30
const FAILURE_WINDOW_MS = 60_000

const CSP = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' blob:; media-src 'self' blob:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'"
const SECURITY_HEADERS = {
  'Content-Security-Policy': CSP,
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
}

const WRITE_METHODS = new Set(['POST', 'PATCH', 'DELETE'])

/** A site of one world: the context of a single-point process (tests, `src/control/dev.ts`). */
export function singlePointSite(ctx: SimContext): SiteView {
  const pointId = ctx.simulation.scenario.point
  return {
    points: () => [{ pointId, name: ctx.simulation.scenario.title, front: ctx.simulation.scenario.title, activation: 'operating', world: true, edge: ctx.edge !== undefined }],
    context: id => (id === pointId ? ctx : undefined),
    defaultPoint: () => pointId,
  }
}

/**
 * Starts the server on `config.control.host:port`. Port 0 picks a free port (tests).
 * With a site, every world route takes the point (`?point=P-02`); without it, the first operating point.
 */
export async function startControlServer(target: SimContext | SiteView, shared?: { config: SimConfig, log: Logger }): Promise<ControlServer> {
  const single = 'simulation' in target ? target : null
  const site: SiteView = single === null ? target as SiteView : (single.site ?? singlePointSite(single))
  const base = shared ?? (single === null ? null : { config: single.config, log: single.log })
  if (base === null) throw new Error('the control server needs the configuration of the site')
  const { config, log } = base
  const { host, port: configuredPort, token } = config.control
  const routes = buildRoutes()
  const loginLimiter = new FailureLimiter(LOGIN_MAX_FAILURES, FAILURE_WINDOW_MS)
  const bearerLimiter = new FailureLimiter(AUTH_MAX_FAILURES, FAILURE_WINDOW_MS)
  const sessions = new SessionStore()
  /** Each event stream follows one point. */
  const sseClients = new Map<ServerResponse, SimContext>()
  const sockets = new Set<Socket>()
  let allowedHosts = new Set<string>()
  const lastSent = new Map<SimContext, { world: unknown, revision: number }>()
  let pushTimer: ReturnType<typeof setInterval> | null = null
  let heartbeatTimer: ReturnType<typeof setInterval> | null = null

  function sse(res: ServerResponse, event: string, data: unknown): void {
    if (res.writableNeedDrain) return
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
  }

  const pushState = (force = false, only?: SimContext): void => {
    for (const ctx of new Set(sseClients.values())) {
      if (only !== undefined && ctx !== only) continue
      const world = ctx.simulation.world
      const last = lastSent.get(ctx)
      if (!force && last !== undefined && world === last.world && world.revision === last.revision) continue
      lastSent.set(ctx, { world, revision: world.revision })
      const state = stateOf(ctx)
      for (const [client, of] of sseClients) if (of === ctx) sse(client, 'state', state)
    }
  }

  const offFindings = site.points().map((info) => {
    const ctx = site.context(info.pointId)
    return ctx?.findings?.onChange((finding: Finding) => {
      for (const [client, of] of sseClients) if (of === ctx) sse(client, 'finding', finding)
    })
  })

  function startTimers(): void {
    pushTimer ??= setInterval(() => pushState(), STATE_PUSH_MS)
    heartbeatTimer ??= setInterval(() => {
      for (const client of sseClients.keys()) client.write(': heartbeat\n\n')
    }, HEARTBEAT_MS)
  }

  function stopTimers(): void {
    if (pushTimer) clearInterval(pushTimer)
    if (heartbeatTimer) clearInterval(heartbeatTimer)
    pushTimer = null
    heartbeatTimer = null
  }

  function openEvents(res: ServerResponse, ctx: SimContext): void {
    if (sseClients.size >= MAX_SSE_CLIENTS) throw new HttpError(503, 'too_many_streams', 'too many event streams')
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    })
    sseClients.set(res, ctx)
    startTimers()
    res.on('close', () => {
      sseClients.delete(res)
      if (sseClients.size === 0) stopTimers()
    })
    sse(res, 'state', stateOf(ctx))
  }

  function checkOrigin(req: IncomingMessage): void {
    const site = req.headers['sec-fetch-site']
    if (site !== undefined && site !== 'same-origin' && site !== 'none') {
      throw new HttpError(403, 'forbidden_origin', 'cross-site requests are not allowed')
    }
    const origin = req.headers.origin
    if (origin !== undefined && !(typeof req.headers.host === 'string' && origin === `http://${req.headers.host}`)) {
      throw new HttpError(403, 'forbidden_origin', 'cross-site requests are not allowed')
    }
  }

  function authenticate(req: IncomingMessage): void {
    // Local mode without token (user decision, ADR 0016). The Host and cross-site checks already ran.
    if (config.control.auth === 'off') return
    const retry = bearerLimiter.retryAfterSec()
    if (retry > 0) throw new HttpError(429, 'too_many_attempts', 'too many failed attempts', { 'Retry-After': String(retry) })
    const result = checkCredentials(token, req.headers.authorization, req.headers.cookie, sessions)
    if (result === 'ok') return
    if (result === 'bad') {
      bearerLimiter.recordFailure()
      log.warn('control auth denied')
    }
    throw new HttpError(401, 'unauthorized', 'authentication required')
  }

  async function login(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const retry = loginLimiter.retryAfterSec()
    if (retry > 0) throw new HttpError(429, 'too_many_attempts', 'too many login attempts', { 'Retry-After': String(retry) })
    requireJson(req)
    const { token: candidate } = parseWith(loginBody, await readJsonBody(req))
    if (!safeEqual(candidate, token)) {
      loginLimiter.recordFailure()
      log.warn('control login failed')
      throw new HttpError(401, 'invalid_credentials', 'invalid token')
    }
    log.info('control login ok')
    sendJson(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie(sessions.create()) })
  }

  function requireJson(req: IncomingMessage): void {
    const type = (req.headers['content-type'] ?? '').split(';')[0]?.trim().toLowerCase()
    if (type !== 'application/json') throw new HttpError(415, 'unsupported_media_type', 'content type must be application/json')
  }

  async function handleApi(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
    const method = req.method ?? 'GET'
    checkOrigin(req)
    res.setHeader('Cache-Control', 'no-store')

    if (url.pathname === '/api/login') {
      if (method !== 'POST') throw new HttpError(405, 'method_not_allowed', 'method not allowed', { Allow: 'POST' })
      await login(req, res)
      return
    }
    if (url.pathname === '/api/logout') {
      if (method !== 'POST') throw new HttpError(405, 'method_not_allowed', 'method not allowed', { Allow: 'POST' })
      const sessionId = sessionIdOf(req.headers.cookie)
      if (sessionId !== null) sessions.revoke(sessionId)
      sendJson(res, 200, { ok: true }, { 'Set-Cookie': clearedCookie() })
      return
    }

    authenticate(req)

    // Routes about the site, not about one world.
    if (url.pathname === '/api/points') {
      if (method !== 'GET') throw new HttpError(405, 'method_not_allowed', 'method not allowed', { Allow: 'GET' })
      sendJson(res, 200, { points: site.points(), defaultPoint: site.defaultPoint() })
      return
    }
    const truth = /^\/api\/truth\/evidence\/([^/]+)$/.exec(url.pathname)
    if (truth !== null) {
      if (method !== 'GET') throw new HttpError(405, 'method_not_allowed', 'method not allowed', { Allow: 'GET' })
      const { id } = parseWith(findingIdParam, { id: truth[1] })
      const result = site.evidenceTruth === undefined ? null : await site.evidenceTruth(id)
      if (result === null) throw new HttpError(404, 'not_found', 'finding not found')
      if (result === 'busy') throw new HttpError(503, 'busy', 'too many evidence renders', { 'Retry-After': '2' })
      sendJson(res, 200, result)
      return
    }

    // Every other route acts on the world of one point: `?point=P-02`, or the first operating point.
    const { point } = parseWith(pointQuery, { point: url.searchParams.get('point') ?? undefined })
    url.searchParams.delete('point')
    const pointId = point ?? site.defaultPoint()
    const ctx = pointId === null ? undefined : site.context(pointId)
    if (ctx === undefined) throw new HttpError(404, 'not_found', 'the point has no world in this process')

    if (url.pathname === '/api/events') {
      if (method !== 'GET') throw new HttpError(405, 'method_not_allowed', 'method not allowed', { Allow: 'GET' })
      openEvents(res, ctx)
      return
    }

    let route: Route | undefined
    let params: Record<string, string> = {}
    let pathMatched = false
    for (const candidate of routes) {
      const match = candidate.pattern.exec(url.pathname)
      if (!match) continue
      pathMatched = true
      if (candidate.method !== method) continue
      route = candidate
      params = { ...match.groups }
      break
    }
    if (!route) {
      if (pathMatched) throw new HttpError(405, 'method_not_allowed', 'method not allowed')
      throw new HttpError(404, 'not_found', 'not found')
    }

    let body: unknown = {}
    if (WRITE_METHODS.has(method)) {
      requireJson(req)
      body = await readJsonBody(req)
    }
    const result = await route.handle({ ctx, req, res, url, params, body })
    if (result === null || res.headersSent) {
      if (WRITE_METHODS.has(method)) pushState(true, ctx)
      return
    }
    sendJson(res, 200, result)
    if (WRITE_METHODS.has(method)) pushState(true, ctx)
  }

  async function handleStatic(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
    if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'method_not_allowed', 'method not allowed', { Allow: 'GET, HEAD' })
    if (url.pathname === '/favicon.ico') {
      res.writeHead(204)
      res.end()
      return
    }
    const file = await readStatic(url.pathname)
    if (!file) throw new HttpError(404, 'not_found', 'not found')
    res.writeHead(200, { 'Content-Type': file.type, 'Content-Length': file.body.length, 'Cache-Control': 'no-cache' })
    res.end(req.method === 'HEAD' ? undefined : file.body)
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) res.setHeader(name, value)
    try {
      if (!allowedHosts.has(req.headers.host ?? '')) throw new HttpError(421, 'misdirected_request', 'unexpected host')
      const raw = req.url ?? ''
      if (!raw.startsWith('/') || raw.startsWith('//')) throw new HttpError(400, 'invalid_request', 'invalid url')
      let url: URL
      try {
        url = new URL(raw, 'http://localhost')
      }
      catch {
        throw new HttpError(400, 'invalid_request', 'invalid url')
      }
      if (url.pathname.startsWith('/api/')) await handleApi(req, res, url)
      else await handleStatic(req, res, url)
    }
    catch (error) {
      const known = toHttpError(error)
      if (known) {
        sendError(res, known)
        return
      }
      log.error('control request failed', { error: error instanceof Error ? error.name : 'unknown' })
      sendError(res, new HttpError(500, 'internal_error', 'internal error'))
    }
  }

  const server: Server = createServer((req, res) => { void handle(req, res) })
  server.on('connection', socket => {
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
  })
  server.on('clientError', (_error, socket) => {
    if (socket.writable) socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n')
  })

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(configuredPort, host, () => {
      server.off('error', reject)
      resolve()
    })
  })
  const port = (server.address() as AddressInfo).port
  allowedHosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`])
  log.info('control server listening', { host, port })
  if (config.control.auth === 'off') log.warn('control API without token (SIM_CONTROL_AUTH=off): keep the port on 127.0.0.1 only')

  return {
    port,
    close: async () => {
      for (const off of offFindings) off?.()
      stopTimers()
      for (const client of sseClients.keys()) client.end()
      sseClients.clear()
      await new Promise<void>(resolve => {
        server.close(() => resolve())
        server.closeAllConnections()
        for (const socket of sockets) socket.destroy()
      })
    },
  }
}

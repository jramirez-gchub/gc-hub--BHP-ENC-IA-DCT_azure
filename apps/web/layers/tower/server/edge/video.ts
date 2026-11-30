// Live video of the sim mode (Fase 6, ADR 0019). Who authenticates whom:
// 1. Browser -> app: session cookie, permission `tower-cameras:live`, point scope, owner of the live session.
// 2. App -> edge: signed `live.start` over MQTT with mTLS. It carries the relay path `live/<sessionId>` and a
//    per-session publish token (random, 256 bit). The app keeps only the SHA-256 of the token.
// 3. Edge -> relay: RTSP publish with user = point id and password = token. The relay asks the app
//    (`relayDecision`, through POST /api/edge/v1/relay/auth) and gets `expireAt` = end of the session.
// 4. App -> relay: WHEP offer with a per-session read token (Bearer) that never leaves the server.
//    The browser never talks to the relay HTTP API. Only the media (ICE/UDP) goes to the relay.
// 5. End of the session (close, replace, expiry): WHEP DELETE of the reader, `live.stop` to the edge, the hook
//    denies the path from then on, and the relay closes both sides at `expireAt` in any case.
// Never log a token, a path with a token or an SDP.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { z } from 'zod'
import type { CommandIssuer } from './commands'
import { commandHttpError } from './commands'
import { edgeCloud, requireEdgeCloud } from './cloud'
import { relayConfigured } from './config'
import { edgeLog } from './live'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const LIVE_PATH = /^live\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/
/** Location of a WHEP resource on MediaMTX: `/<path>/whep/<secret uuid>`. */
const WHEP_LOCATION = /^\/live\/[0-9a-f-]{36}\/whep\/[0-9a-f-]{36}$/
export const MAX_SDP_CHARS = 32_768
/** Largest body of the relay hook: the limits of `relayAuthBodySchema` plus the JSON syntax. */
export const MAX_RELAY_HOOK_BYTES = 16_384
/** The relay answers 404 until the publisher of the edge is up: the app retries the offer until this deadline. */
export const STREAM_WAIT_MS = 12_000
const RETRY_EVERY_MS = 250
const RELAY_TIMEOUT_MS = 5000
const LIVE_COMMAND_TIMEOUT_MS = 10_000

/** An SDP offer or answer: printable ASCII lines, a size limit, `v=0` first. Content is data, never logged. */
export const sdpSchema = z.string().min(10).max(MAX_SDP_CHARS).regex(/^v=0\r?\n/).regex(/^[\x20-\x7E\r\n\t]*$/)

/** Body of the MediaMTX external HTTP authentication. Strict: an unknown field is refused (fail closed). */
export const relayAuthBodySchema = z.strictObject({
  user: z.string().max(256),
  password: z.string().max(512),
  token: z.string().max(2048),
  ip: z.string().max(64),
  action: z.enum(['publish', 'read', 'playback', 'api', 'metrics', 'pprof']),
  path: z.string().max(256),
  protocol: z.string().max(16),
  id: z.string().max(64).nullable(),
  query: z.string().max(2048),
  userAgent: z.string().max(512).optional(),
})
export type RelayAuthBody = z.infer<typeof relayAuthBodySchema>

interface VideoSession {
  sessionId: string
  cameraId: string
  pointId: string
  sub: string
  expiresAtMs: number
  path: string
  publishHash: Buffer
  readToken: string
  readHash: Buffer
  /** MediaMTX id of the first authorized publisher. The token works for this publisher only. */
  publisherId: string | null
  whepLocation: string | null
  /** True from the first offer on: one reader per session, also for concurrent offers. */
  offered: boolean
  timer: ReturnType<typeof setTimeout>
}

const sessions = new Map<string, VideoSession>()
const sha = (text: string) => createHash('sha256').update(text).digest()
const sameHash = (given: string, expected: Buffer) => timingSafeEqual(sha(given), expected)
const newToken = () => randomBytes(32).toString('base64url')

/** Open video sessions (tests). */
export function videoSessionCount(): number {
  return sessions.size
}

export interface OpenVideoSession {
  sessionId: string
  cameraId: string
  sub: string
  issuer: CommandIssuer
  expiresAtMs: number
  /** Called once when the session ends by expiry (to drop the session record of the user). */
  onExpire: () => void
}

/**
 * Registers the session secrets, then sends the signed `live.start` and waits for the edge (10 s).
 * Throws the HTTP error of the command result when the edge does not start the publisher.
 */
export async function openVideoSession(open: OpenVideoSession): Promise<void> {
  const cloud = requireEdgeCloud()
  if (!relayConfigured(cloud.config)) throw createError({ statusCode: 503, statusMessage: 'Media relay not configured', data: { reason: 'El relé de video no está configurado.' } })
  const publishToken = newToken()
  const readToken = newToken()
  const pointId = open.cameraId.slice(0, 4)
  const path = `live/${open.sessionId}`
  const session: VideoSession = {
    sessionId: open.sessionId,
    cameraId: open.cameraId,
    pointId,
    sub: open.sub,
    expiresAtMs: open.expiresAtMs,
    path,
    publishHash: sha(publishToken),
    readToken,
    readHash: sha(readToken),
    publisherId: null,
    whepLocation: null,
    offered: false,
    timer: setTimeout(() => {
      void closeVideoSession(open.sessionId, 'expired').finally(open.onExpire)
    }, Math.max(0, open.expiresAtMs - Date.now())),
  }
  session.timer.unref?.()
  // Before the command: the edge may connect to the relay before its response arrives.
  sessions.set(open.sessionId, session)
  const result = await cloud.commander.send(pointId, 'live.start', {
    cameraId: open.cameraId,
    sessionId: open.sessionId,
    publishPath: path,
    publishToken,
    sessionExpiresAt: new Date(open.expiresAtMs).toISOString(),
  }, open.issuer, null, LIVE_COMMAND_TIMEOUT_MS)
  if (!result.ok) {
    clearTimeout(session.timer)
    sessions.delete(open.sessionId)
    // The edge may have started after the timeout: tell it to stop (best effort).
    if (result.kind === 'timeout') void stopOnEdge(session, open.issuer)
    throw commandHttpError(result)
  }
  edgeLog('live_video_started', { sessionId: open.sessionId, cameraId: open.cameraId, sub: open.sub })
}

const SYSTEM: CommandIssuer = { sub: 'system', name: 'Fin de la sesión en vivo' }

async function stopOnEdge(session: Pick<VideoSession, 'pointId' | 'cameraId' | 'sessionId'>, issuer: CommandIssuer): Promise<void> {
  const cloud = edgeCloud()
  if (!cloud) return
  const result = await cloud.commander.send(session.pointId, 'live.stop', { cameraId: session.cameraId, sessionId: session.sessionId }, issuer, null, 5000)
  if (!result.ok) edgeLog('live_video_stop_failed', { sessionId: session.sessionId, kind: result.kind })
}

/** Ends a session: WHEP DELETE of the reader, secrets dropped (the hook denies from now on), `live.stop` to the edge. */
export async function closeVideoSession(sessionId: string, reason: 'stopped' | 'replaced' | 'expired', issuer: CommandIssuer = SYSTEM): Promise<void> {
  const session = sessions.get(sessionId)
  if (!session) return
  clearTimeout(session.timer)
  const cloud = edgeCloud()
  if (cloud && session.whepLocation) {
    try {
      await cloud.relayFetch(new URL(session.whepLocation, cloud.config.relayWhepUrl).href, {
        method: 'DELETE',
        headers: { authorization: `Bearer ${session.readToken}` },
        redirect: 'manual',
        signal: AbortSignal.timeout(RELAY_TIMEOUT_MS),
      })
    }
    catch {
      // The relay closes the reader at expireAt anyway.
    }
  }
  sessions.delete(sessionId)
  edgeLog('live_video_ended', { sessionId, cameraId: session.cameraId, reason })
  await stopOnEdge(session, issuer)
}

export type RelayVerdict = { allow: true, expireAt: string } | { allow: false, status: 401 | 403, reason: string }

/**
 * Decision of the relay hook. Allowed:
 * - publish over RTSP of `live/<sessionId>` by the edge of the camera point with the token of that session;
 * - read over WebRTC of that path with the read token of the app.
 * Everything else is denied. The session must exist and not be expired. `expireAt` is the end of the session.
 */
export function relayDecision(body: RelayAuthBody, nowMs = Date.now()): RelayVerdict {
  if (body.user === '' && body.password === '' && body.token === '') return { allow: false, status: 401, reason: 'no_credential' }
  const match = LIVE_PATH.exec(body.path)
  const session = match ? sessions.get(match[1]!) : undefined
  if (!session || session.expiresAtMs <= nowMs + 1000) return { allow: false, status: 403, reason: 'no_session' }
  const expireAt = new Date(session.expiresAtMs).toISOString()
  if (body.action === 'publish') {
    if (body.protocol !== 'rtsp' || body.user !== session.pointId || !sameHash(body.password, session.publishHash)) return { allow: false, status: 403, reason: 'bad_publish' }
    // One publisher per session token. The relay asks again for the same publisher (same id): that is allowed.
    if (session.publisherId !== null && body.id !== session.publisherId) return { allow: false, status: 403, reason: 'token_used' }
    session.publisherId = body.id ?? 'unknown'
    return { allow: true, expireAt }
  }
  if (body.action === 'read') {
    if (body.protocol !== 'webrtc' || !sameHash(body.token, session.readHash)) return { allow: false, status: 403, reason: 'bad_read' }
    return { allow: true, expireAt }
  }
  return { allow: false, status: 403, reason: 'action_not_allowed' }
}

/** A session of the user, of this camera, not expired. Else 404, the same as an unknown session. */
function ownSession(sessionId: string, cameraId: string, sub: string): VideoSession {
  const session = UUID.test(sessionId) ? sessions.get(sessionId) : undefined
  if (!session || session.cameraId !== cameraId || session.sub !== sub || session.expiresAtMs <= Date.now()) {
    throw createError({ statusCode: 404, statusMessage: 'Not found' })
  }
  return session
}

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

/**
 * Forwards the WHEP offer of the browser to the relay (URL from the configuration and the session path) and
 * returns the SDP answer. One reader per session: a second offer answers 409.
 */
export async function forwardWhepOffer(sessionId: string, cameraId: string, sub: string, offer: string): Promise<string> {
  const session = ownSession(sessionId, cameraId, sub)
  // Marked before the first await: a concurrent second offer gets 409 too.
  if (session.offered) throw createError({ statusCode: 409, statusMessage: 'Session already playing' })
  const cloud = requireEdgeCloud()
  session.offered = true
  try {
    return await sendOffer(session, cloud, offer)
  }
  catch (error) {
    // A failed offer (relay down, stream not ready) may be sent again.
    if (!session.whepLocation) session.offered = false
    throw error
  }
}

async function sendOffer(session: VideoSession, cloud: ReturnType<typeof requireEdgeCloud>, offer: string): Promise<string> {
  const { sessionId, cameraId } = session
  const url = new URL(`/${session.path}/whep`, cloud.config.relayWhepUrl).href
  const deadline = Date.now() + STREAM_WAIT_MS
  for (;;) {
    let response: Response
    try {
      response = await cloud.relayFetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/sdp', 'authorization': `Bearer ${session.readToken}` },
        body: offer,
        redirect: 'manual',
        signal: AbortSignal.timeout(RELAY_TIMEOUT_MS),
      })
    }
    catch {
      edgeLog('live_video_relay_unreachable', { sessionId })
      throw createError({ statusCode: 502, statusMessage: 'Media relay not available' })
    }
    // The session may end while the app waits for the stream.
    if (!sessions.has(sessionId)) throw createError({ statusCode: 404, statusMessage: 'Not found' })
    if (response.status === 201) {
      const answer = sdpSchema.safeParse(await response.text())
      const location = response.headers.get('location') ?? ''
      if (!answer.success) {
        edgeLog('live_video_relay_bad_answer', { sessionId })
        throw createError({ statusCode: 502, statusMessage: 'Media relay not available' })
      }
      session.whepLocation = WHEP_LOCATION.test(location) ? location : null
      edgeLog('live_video_reader_connected', { sessionId, cameraId })
      return answer.data
    }
    await response.body?.cancel().catch(() => undefined)
    // 404: the publisher of the edge is not on the relay yet.
    if (response.status !== 404) {
      edgeLog('live_video_relay_refused', { sessionId, status: response.status })
      throw createError({ statusCode: 502, statusMessage: 'Media relay not available' })
    }
    if (Date.now() + RETRY_EVERY_MS > deadline) {
      edgeLog('live_video_stream_timeout', { sessionId, cameraId })
      throw createError({ statusCode: 504, statusMessage: 'Stream not ready', data: { reason: 'El borde no entregó el video a tiempo.' } })
    }
    await sleep(RETRY_EVERY_MS)
  }
}

/** Tests: drop every session without calling the relay or the edge. */
export function clearVideoSessions(): void {
  for (const session of sessions.values()) clearTimeout(session.timer)
  sessions.clear()
}

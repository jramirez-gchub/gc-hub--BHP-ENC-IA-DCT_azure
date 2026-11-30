// Authentication of the machine endpoints of the sim mode (server/utils/machine-routes.ts).
// - PUT /api/edge/v1/evidence and PUT /api/edge/v1/snapshots: the edge sends
//   `Authorization: Bearer <NUXT_TOWER_EDGE_UPLOAD_TOKEN>`.
// - POST /api/edge/v1/relay/auth: the media relay sends `Authorization: Basic mediamtx:<NUXT_TOWER_EDGE_RELAY_HOOK_SECRET>`
//   (credential in the user info of its `authHTTPAddress`, ADR 0019).
// The session middleware and the origin middleware skip only these exact paths and methods. These checks replace
// them for those paths.
import { createHash, timingSafeEqual } from 'node:crypto'
import type { H3Event } from 'h3'
import { logSecurity } from '~~/server/utils/security-log'
import { edgeConfig, edgeModeActive, relayConfigured } from './config'

const BEARER = /^Bearer ([\w.~+/=-]{1,512})$/

/** Constant-time comparison. Hashing first gives both sides the same length. */
export function sameSecret(given: string, expected: string): boolean {
  const a = createHash('sha256').update(given).digest()
  const b = createHash('sha256').update(expected).digest()
  return timingSafeEqual(a, b) && expected.length > 0
}

/** First instruction of every machine handler. 404 when the sim mode is off, 401 without a valid token. */
export function requireEdgeUploader(event: H3Event): void {
  if (!edgeModeActive()) throw createError({ statusCode: 404, statusMessage: 'Not found' })
  const token = BEARER.exec(getRequestHeader(event, 'authorization') ?? '')?.[1]
  if (!token || !sameSecret(token, edgeConfig().uploadToken)) {
    logSecurity(event, 'edge_auth_failed')
    throw createError({ statusCode: 401, statusMessage: 'Unauthorized' })
  }
}

/** User name of the relay in the Basic credential. The secret is the password. */
export const RELAY_HOOK_USER = 'mediamtx'
const BASIC = /^Basic ([A-Za-z0-9+/=]{4,700})$/

/** First instruction of the relay hook. 404 when the sim mode or the relay is off, 401 without the relay credential. */
export function requireRelayHook(event: H3Event): void {
  if (!edgeModeActive() || !relayConfigured(edgeConfig())) throw createError({ statusCode: 404, statusMessage: 'Not found' })
  const encoded = BASIC.exec(getRequestHeader(event, 'authorization') ?? '')?.[1]
  const decoded = encoded ? Buffer.from(encoded, 'base64').toString('utf8') : ''
  const colon = decoded.indexOf(':')
  const user = colon > 0 ? decoded.slice(0, colon) : ''
  const secret = colon > 0 ? decoded.slice(colon + 1) : ''
  // Both comparisons always run: the time does not tell which part was wrong.
  const userOk = sameSecret(user, RELAY_HOOK_USER)
  const secretOk = sameSecret(secret, edgeConfig().relayHookSecret)
  if (!userOk || !secretOk) {
    logSecurity(event, 'relay_auth_failed')
    throw createError({ statusCode: 401, statusMessage: 'Unauthorized' })
  }
}

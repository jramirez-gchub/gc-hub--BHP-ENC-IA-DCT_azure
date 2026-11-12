// Authentication of the machine endpoint PUT /api/edge/v1/evidence (sim mode).
// The edge has no user session: it sends `Authorization: Bearer <NUXT_OLA1_EDGE_UPLOAD_TOKEN>`.
// The session middleware and the origin middleware skip only this exact path and method
// (server/utils/machine-routes.ts). This check replaces them for that path.
import { createHash, timingSafeEqual } from 'node:crypto'
import type { H3Event } from 'h3'
import { logSecurity } from '~~/server/utils/security-log'
import { edgeConfig, edgeModeActive } from './config'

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

// Request body limits, checked before any middleware or handler reads a body (server/middleware/00.body-limit.ts).
// h3 buffers a whole body without a limit, and nuxt-security checks only the Content-Length header. A chunked body
// has no Content-Length, so the limit is enforced on the framing: no Transfer-Encoding, and a Content-Length under
// the limit of the route. The handlers of large bodies (evidence, snapshots) also count the bytes while they stream.
//
// Assumption: this server speaks HTTP/1.1 behind a reverse proxy. In HTTP/1.1 a request without Content-Length and
// without Transfer-Encoding has an empty body (RFC 9112 §6.3): the Node parser reads no body byte, so such a request
// is accepted (curl -X POST and the scripts send it). A proxy that receives an HTTP/2 body of unknown length must
// buffer it and send a Content-Length (nginx does by default), or the request gets 411.
import type { H3Event } from 'h3'
import { machineRequestOf, requestPaths } from './machine-routes'

/** Default limit: the global `requestSizeLimiter.maxRequestSizeInBytes` of nuxt.config.ts. */
export const DEFAULT_BODY_LIMIT = 1_000_000
/** Exact limits of the machine routes (sim mode). Evidence: the clip limit of the contract (ADR 0018). */
/** Release artifact: a GET of the edge, no body. */
export const MACHINE_BODY_LIMITS = { evidence: 500_000_000, snapshot: 1_048_576, relay_auth: 16_384, release_artifact: 0 } as const
/** WHEP offer of the browser: an SDP of at most 32 768 characters (ADR 0019). */
export const WHEP_BODY_LIMIT = 32_768
const WHEP_PATH = /^\/api\/tower\/cameras\/[^/]+\/live\/whep$/

/** Body limit of a request, in bytes. A larger limit needs the exact machine route (sim mode only). */
export function bodyLimitOf(event: H3Event): number {
  const machine = machineRequestOf(event)
  if (machine) return MACHINE_BODY_LIMITS[machine]
  const { routed, normalized } = requestPaths(event)
  if (WHEP_PATH.test(routed) || WHEP_PATH.test(normalized)) return WHEP_BODY_LIMIT
  return DEFAULT_BODY_LIMIT
}

export type BodyVerdict = { ok: true } | { ok: false, status: 411 | 413, reason: 'transfer_encoding' | 'length_required' | 'too_large' }

/**
 * Decides on the headers only, before any byte of the body is read. Every method:
 * - any `Transfer-Encoding` (chunked body of unknown length): 411;
 * - a `Content-Length` that is not a plain number: 411 (Node already rejects most of them with 400);
 * - a `Content-Length` over the limit of the route: 413;
 * - no `Content-Length` and no `Transfer-Encoding`: an empty body, accepted.
 */
export function bodyVerdict(event: H3Event): BodyVerdict {
  const headers = event.node.req.headers
  if (headers['transfer-encoding'] !== undefined) return { ok: false, status: 411, reason: 'transfer_encoding' }
  const length = headers['content-length']
  if (length === undefined) return { ok: true }
  if (!/^\d{1,12}$/.test(length)) return { ok: false, status: 411, reason: 'length_required' }
  if (Number(length) > bodyLimitOf(event)) return { ok: false, status: 413, reason: 'too_large' }
  return { ok: true }
}

/** Log lines of refused bodies: at most one per minute and reason, with the count (no log flooding before the rate limit). */
const LOG_INTERVAL_MS = 60_000
const refused = new Map<string, { nextAtMs: number, pending: number }>()

/** The count of refusals to write now for this reason, or 0 when the line waits for the next interval. */
export function refusalsToLog(reason: string, nowMs = Date.now()): number {
  const entry = refused.get(reason) ?? { nextAtMs: 0, pending: 0 }
  refused.set(reason, entry)
  entry.pending++
  if (nowMs < entry.nextAtMs) return 0
  const count = entry.pending
  entry.pending = 0
  entry.nextAtMs = nowMs + LOG_INTERVAL_MS
  return count
}

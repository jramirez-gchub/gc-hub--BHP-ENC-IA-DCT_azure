import { clientIp } from '../utils/client-ip'
import { isEdgeUploadRequest } from '../utils/machine-routes'
import { logSecurity } from '../utils/security-log'
import { valkey } from '../utils/valkey'

const WINDOW_SECONDS = 60
// edge: evidence uploads of the edge (sim mode), 2 files per finding plus retries.
const LIMITS = { auth: 20, api: 300, edge: 120 } as const

/** Fixed-window rate limit per client IP, shared across instances through Valkey. */
export default defineEventHandler(async (event) => {
  const path = getRequestURL(event).pathname
  const bucket = path.startsWith('/auth/') ? 'auth' : isEdgeUploadRequest(event.method, path) ? 'edge' : path.startsWith('/api/') ? 'api' : undefined
  if (!bucket) return

  const window = Math.floor(Date.now() / 1000 / WINDOW_SECONDS)
  const key = `gchub:rl:${bucket}:${clientIp(event)}:${window}`
  let count: number
  try {
    const [[, incr]] = (await valkey().multi().incr(key).expire(key, WINDOW_SECONDS).exec()) as [[Error | null, number]]
    count = incr
  }
  catch {
    // Fail open: availability over strictness if Valkey is down (the session check fails anyway).
    return
  }
  if (count > LIMITS[bucket]) {
    logSecurity(event, 'rate_limited', { bucket })
    setResponseHeader(event, 'Retry-After', WINDOW_SECONDS)
    throw createError({ statusCode: 429, statusMessage: 'Too many requests' })
  }
})

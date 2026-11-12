import { clientIp } from '../utils/client-ip'
import { isMachineRequest } from '../utils/machine-routes'
import { logSecurity } from '../utils/security-log'
import { valkey } from '../utils/valkey'

const WINDOW_SECONDS = 60
// edge: machine routes of the sim mode. Evidence (2 files per finding plus retries), snapshots (4 cameras every
// 30 s) and the relay hook (a few calls per live session) share it per client IP.
const LIMITS = { auth: 20, api: 300, edge: 240 } as const

/** Fixed-window rate limit per client IP, shared across instances through Valkey. */
export default defineEventHandler(async (event) => {
  const path = getRequestURL(event).pathname
  const bucket = path.startsWith('/auth/') ? 'auth' : isMachineRequest(event.method, path) ? 'edge' : path.startsWith('/api/') ? 'api' : undefined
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

import { clientIp } from '../utils/client-ip'
import { machineRequestOf, underPrefix } from '../utils/machine-routes'
import { RATE_LIMIT_WINDOW_SECONDS as WINDOW_SECONDS, rateLimits } from '../utils/rate-limit'
import { logSecurity } from '../utils/security-log'
import { valkey } from '../utils/valkey'

/** Fixed-window rate limit per client IP, shared across instances through Valkey. */
export default defineEventHandler(async (event) => {
  const bucket = underPrefix(event, '/auth') ? 'auth' : machineRequestOf(event) ? 'edge' : underPrefix(event, '/api') ? 'api' : undefined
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
  if (count > rateLimits(useRuntimeConfig(event).rateLimit)[bucket]) {
    logSecurity(event, 'rate_limited', { bucket })
    setResponseHeader(event, 'Retry-After', WINDOW_SECONDS)
    throw createError({ statusCode: 429, statusMessage: 'Too many requests' })
  }
})

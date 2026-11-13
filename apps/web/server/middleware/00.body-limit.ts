import { bodyVerdict, refusalsToLog } from '../utils/body-limit'
import { logSecurity } from '../utils/security-log'

/**
 * First middleware: bounds every request body before any code reads it (also before the session check and the
 * nuxt-security handlers, which read the body without a limit). Rules and the HTTP/1.1 assumption: server/utils/body-limit.ts.
 */
export default defineEventHandler((event) => {
  const verdict = bodyVerdict(event)
  if (verdict.ok) return
  // This middleware runs before the rate limit: one log line per minute and reason, with the count.
  const count = refusalsToLog(verdict.reason)
  if (count > 0) logSecurity(event, 'request_body_rejected', { reason: verdict.reason, count })
  // The body is never read: close the connection, so Node does not drain it to keep the socket alive.
  setResponseHeader(event, 'Connection', 'close')
  throw createError({ statusCode: verdict.status, statusMessage: verdict.status === 411 ? 'Length required' : 'Payload too large' })
})

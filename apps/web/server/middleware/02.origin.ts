import { machineRequestOf, underPrefix } from '../utils/machine-routes'
import { logSecurity } from '../utils/security-log'

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])

/** CSRF defense: state-changing requests must come from our own origin. */
export default defineEventHandler((event) => {
  if (SAFE_METHODS.has(event.method)) return
  // Any form of the path (routed, raw, normalized) under /api or /auth needs the check (deny by default).
  if (!underPrefix(event, '/api') && !underPrefix(event, '/auth')) return
  // Machine endpoints (ADR 0018, ADR 0019), sim mode only, exact raw path. They ignore cookies and need an
  // Authorization header, which a cross-site browser request cannot send without a CORS preflight (CORS is off).
  if (machineRequestOf(event)) return

  const expected = useRuntimeConfig().public.appOrigin
  const origin = getRequestHeader(event, 'origin')
  const fetchSite = getRequestHeader(event, 'sec-fetch-site')
  const allowed = origin ? origin === expected : fetchSite === 'same-origin'
  if (!allowed) {
    logSecurity(event, 'origin_rejected')
    throw createError({ statusCode: 403, statusMessage: 'Forbidden' })
  }
})

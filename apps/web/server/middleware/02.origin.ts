import { isEdgeUploadRequest } from '../utils/machine-routes'
import { logSecurity } from '../utils/security-log'

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])

/** CSRF defense: state-changing requests must come from our own origin. */
export default defineEventHandler((event) => {
  if (SAFE_METHODS.has(event.method)) return
  const path = getRequestURL(event).pathname
  if (!path.startsWith('/api/') && !path.startsWith('/auth/')) return
  // Machine endpoint of the edge (ADR 0018). It ignores cookies and needs an Authorization header,
  // which a cross-site browser request cannot send without a CORS preflight (CORS is off): no CSRF.
  if (isEdgeUploadRequest(event.method, path)) return

  const expected = useRuntimeConfig().public.appOrigin
  const origin = getRequestHeader(event, 'origin')
  const fetchSite = getRequestHeader(event, 'sec-fetch-site')
  const allowed = origin ? origin === expected : fetchSite === 'same-origin'
  if (!allowed) {
    logSecurity(event, 'origin_rejected')
    throw createError({ statusCode: 403, statusMessage: 'Forbidden' })
  }
})

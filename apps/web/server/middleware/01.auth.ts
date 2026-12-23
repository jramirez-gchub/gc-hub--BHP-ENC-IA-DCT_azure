import type { UserSession } from '#auth-utils'
import { permissionsFor } from '#shared/auth/permissions'
import { ensureFreshSession } from '../utils/session-refresh'
import { getServerSession } from '../utils/session-store'
import { machineRequestOf, requestPaths, underPrefix } from '../utils/machine-routes'
import { logSecurity } from '../utils/security-log'
import { hasSessionCookie } from '../utils/session-cookie'

// Changing this list needs an ADR (apps/web/AGENTS.md section 3). Read only: the DELETE of nuxt-auth-utils needs a
// session (the app logs out with POST /auth/logout).
const PUBLIC_API_PATHS = new Set(['/api/_auth/session'])
const PUBLIC_METHODS = new Set(['GET', 'HEAD'])

/**
 * Deny by default: every /api route needs a valid, non-revoked session.
 * No session cookie for a request without a login (AGENTS.md 5.1): reading the session (`getUserSession`) creates and
 * seals a new session when the request has no valid cookie. So a request without the cookie never reads it, and a
 * cookie without a user is expired (`clearUserSession`), never replaced.
 */
export default defineEventHandler(async (event) => {
  // The router matches the decoded raw path; URL parsing resolves dot segments and `\`. The check runs when any
  // form of the path is under /api (deny by default).
  if (!underPrefix(event, '/api')) return
  const { routed, raw, normalized } = requestPaths(event)
  if (PUBLIC_API_PATHS.has(routed) && routed === raw && routed === normalized && PUBLIC_METHODS.has(event.method)) {
    // The session route of nuxt-auth-utils (`useUserSession`). Anonymous: an empty session, without a cookie.
    if (!hasSessionCookie(event)) return {}
    // A cookie whose server session was revoked or expired shows no identity either.
    const current = await getUserSession(event)
    const currentSid = current.secure?.sid
    const stored = current.user && currentSid ? await getServerSession(currentSid) : null
    if (stored && stored.sub === current.user?.sub) return
    await clearUserSession(event)
    return {}
  }
  // Machine endpoints (ADR 0018, ADR 0019): sim mode only, exact raw path and method, own credential in the handler.
  if (machineRequestOf(event)) return

  const cookie = hasSessionCookie(event)
  const session: Partial<UserSession> = cookie ? await getUserSession(event) : {}
  const sid = session.secure?.sid
  if (!session.user || !sid) {
    logSecurity(event, 'unauthenticated')
    // A cookie without a valid session (expired seal, other secret): expire it, never replace it with a new session.
    if (cookie) await clearUserSession(event)
    throw createError({ statusCode: 401, statusMessage: 'Unauthorized' })
  }

  const stored = await getServerSession(sid)
  const serverSession = stored && stored.sub === session.user.sub ? await ensureFreshSession(sid, stored) : null
  if (!serverSession) {
    logSecurity(event, 'session_revoked', { sub: session.user.sub })
    await clearUserSession(event)
    throw createError({ statusCode: 401, statusMessage: 'Unauthorized' })
  }

  // Roles come from the server session (refreshed from the IdP), not from the cookie.
  event.context.auth = {
    user: { ...session.user, roles: serverSession.roles },
    sid,
    permissions: permissionsFor(serverSession.roles),
  }
})

import { permissionsFor } from '#shared/auth/permissions'
import { ensureFreshSession } from '../utils/session-refresh'
import { getServerSession } from '../utils/session-store'
import { machineRequestOf, requestPaths, underPrefix } from '../utils/machine-routes'
import { logSecurity } from '../utils/security-log'

// Changing this list needs an ADR (apps/web/AGENTS.md section 3).
const PUBLIC_API_PATHS = new Set(['/api/_auth/session'])

/** Deny by default: every /api route needs a valid, non-revoked session. */
export default defineEventHandler(async (event) => {
  // The router matches the decoded raw path; URL parsing resolves dot segments and `\`. The check runs when any
  // form of the path is under /api (deny by default).
  if (!underPrefix(event, '/api')) return
  const { routed, raw, normalized } = requestPaths(event)
  if (PUBLIC_API_PATHS.has(routed) && routed === raw && routed === normalized) return
  // Machine endpoints (ADR 0018, ADR 0019): sim mode only, exact raw path and method, own credential in the handler.
  if (machineRequestOf(event)) return

  const session = await getUserSession(event)
  const sid = session.secure?.sid
  if (!session.user || !sid) {
    logSecurity(event, 'unauthenticated')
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

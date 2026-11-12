import { permissionsFor } from '#shared/auth/permissions'
import { ensureFreshSession } from '../utils/session-refresh'
import { getServerSession } from '../utils/session-store'
import { isEdgeUploadRequest } from '../utils/machine-routes'
import { logSecurity } from '../utils/security-log'

// Changing this list needs an ADR (apps/web/AGENTS.md section 3).
const PUBLIC_API_PATHS = new Set(['/api/_auth/session'])

/** Deny by default: every /api route needs a valid, non-revoked session. */
export default defineEventHandler(async (event) => {
  // URL parsing normalizes dot segments ("..", "%2e%2e") before the prefix check.
  const path = getRequestURL(event).pathname
  if (!path.startsWith('/api/') && path !== '/api') return
  if (PUBLIC_API_PATHS.has(path)) return
  // Machine endpoint of the edge (ADR 0018): exact path and method, bearer token checked in the handler.
  if (isEdgeUploadRequest(event.method, path)) return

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

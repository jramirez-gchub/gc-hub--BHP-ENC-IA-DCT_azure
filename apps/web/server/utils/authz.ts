import type { H3Event } from 'h3'
import type { User } from '#auth-utils'
import type { Permission } from '#shared/auth/permissions'
import { logSecurity } from './security-log'

export interface AuthContext {
  user: User
  sid: string
  permissions: Permission[]
}

declare module 'h3' {
  interface H3EventContext {
    auth?: AuthContext
  }
}

/** First line of every handler. 401 without session, 403 without permission. */
export function requirePermission(event: H3Event, permission: Permission): AuthContext {
  const auth = event.context.auth
  if (!auth) {
    throw createError({ statusCode: 401, statusMessage: 'Unauthorized' })
  }
  if (!auth.permissions.includes(permission)) {
    logSecurity(event, 'permission_denied', { sub: auth.user.sub, permission })
    throw createError({ statusCode: 403, statusMessage: 'Forbidden' })
  }
  return auth
}

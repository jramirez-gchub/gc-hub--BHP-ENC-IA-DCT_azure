import { oidc, oidcConfig } from './oidc'
import type { ServerSession } from './session-store'
import { destroyServerSession, updateServerSession } from './session-store'

const MARGIN_MS = 60_000

export function rolesFrom(claims: Record<string, unknown> | undefined): string[] | undefined {
  const roles = claims?.roles
  return Array.isArray(roles) ? roles.filter((r): r is string => typeof r === 'string') : undefined
}

/**
 * Refreshes the user tokens when they are about to expire. This also re-reads the roles from
 * the IdP, so a removed role or a disabled account takes effect within one token lifetime.
 * Returns null (and destroys the session) when the IdP rejects the refresh.
 */
export async function ensureFreshSession(sid: string, session: ServerSession): Promise<ServerSession | null> {
  if (session.accessExpiresAt - MARGIN_MS > Date.now()) return session
  if (!session.refreshToken) {
    await destroyServerSession(sid)
    return null
  }
  try {
    const tokens = await oidc.refreshTokenGrant(await oidcConfig(), session.refreshToken)
    session.accessToken = tokens.access_token
    session.accessExpiresAt = Date.now() + (tokens.expiresIn() ?? 300) * 1000
    session.refreshToken = tokens.refresh_token ?? session.refreshToken
    session.idToken = tokens.id_token ?? session.idToken
    session.roles = rolesFrom(tokens.claims()) ?? session.roles
    await updateServerSession(sid, session)
    return session
  }
  catch (error) {
    if (error instanceof oidc.ResponseBodyError && error.error === 'invalid_grant') {
      await destroyServerSession(sid)
      return null
    }
    throw createError({ statusCode: 502, statusMessage: 'Identity provider unavailable' })
  }
}

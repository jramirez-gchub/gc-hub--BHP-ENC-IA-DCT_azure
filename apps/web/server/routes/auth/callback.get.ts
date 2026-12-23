import { z } from 'zod'
import { oidc, oidcConfig } from '../../utils/oidc'
import { rolesFrom } from '../../utils/session-refresh'
import { createServerSession, takeLoginState } from '../../utils/session-store'
import { logSecurity } from '../../utils/security-log'
import { destroyReplacedSession } from '../../utils/session-clear'
import { hasSessionCookie } from '../../utils/session-cookie'
import { STATE_COOKIE } from './login.get'

const querySchema = z.looseObject({
  code: z.string().min(1).max(4096),
  state: z.string().min(1).max(256),
})

/** Completes the OIDC login, stores tokens in Valkey and issues the sealed session cookie. */
export default defineEventHandler(async (event) => {
  const cookieState = getCookie(event, STATE_COOKIE)
  deleteCookie(event, STATE_COOKIE, { path: '/auth' })

  const parsed = querySchema.safeParse(getQuery(event))
  if (!parsed.success || !cookieState || parsed.data.state !== cookieState) {
    logSecurity(event, 'login_failed', { reason: 'state' })
    return sendRedirect(event, '/login?error=state')
  }

  const pending = await takeLoginState(parsed.data.state)
  if (!pending) {
    logSecurity(event, 'login_failed', { reason: 'expired' })
    return sendRedirect(event, '/login?error=expired')
  }

  try {
    const { oidc: settings } = useRuntimeConfig()
    const config = await oidcConfig()
    const currentUrl = new URL(settings.redirectUri)
    currentUrl.search = getRequestURL(event).search

    const tokens = await oidc.authorizationCodeGrant(config, currentUrl, {
      pkceCodeVerifier: pending.codeVerifier,
      expectedState: parsed.data.state,
      expectedNonce: pending.nonce,
      idTokenExpected: true,
    })
    const claims = tokens.claims()
    if (!claims) throw new Error('missing id_token claims')

    const roles = rolesFrom(claims) ?? []
    // The session of a previous login in this browser. Read only with a cookie: a read without one creates a session.
    const previous = hasSessionCookie(event) ? await getUserSession(event) : undefined
    const sid = await createServerSession({
      sub: claims.sub,
      roles,
      accessToken: tokens.access_token,
      accessExpiresAt: Date.now() + (tokens.expiresIn() ?? 300) * 1000,
      refreshToken: tokens.refresh_token,
      idToken: tokens.id_token,
    })

    // The new cookie replaces the old one: the old server session ends now, not at the TTL of Valkey.
    await destroyReplacedSession(previous, sid)
    await replaceUserSession(event, {
      user: {
        sub: claims.sub,
        name: typeof claims.name === 'string' ? claims.name : claims.sub,
        email: typeof claims.email === 'string' ? claims.email : '',
        roles,
      },
      secure: { sid },
      loggedInAt: Date.now(),
    })
    logSecurity(event, 'login_success', { sub: claims.sub })
    return sendRedirect(event, pending.returnTo)
  }
  catch (error) {
    logSecurity(event, 'login_failed', { reason: error instanceof Error ? error.name : 'unknown' })
    return sendRedirect(event, '/login?error=auth')
  }
})

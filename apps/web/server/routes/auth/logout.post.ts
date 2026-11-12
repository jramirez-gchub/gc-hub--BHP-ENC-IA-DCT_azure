import { oidc, oidcConfig } from '../../utils/oidc'
import { destroyServerSession, getServerSession } from '../../utils/session-store'
import { logSecurity } from '../../utils/security-log'

/** Revokes the server session, clears the cookie and returns the IdP logout URL. */
export default defineEventHandler(async (event) => {
  const session = await getUserSession(event)
  const sid = session.secure?.sid
  let idToken: string | undefined
  if (sid) {
    idToken = (await getServerSession(sid, false))?.idToken
    await destroyServerSession(sid)
  }
  await clearUserSession(event)
  logSecurity(event, 'logout', { sub: session.user?.sub })

  let redirectTo = '/login'
  if (idToken) {
    try {
      const url = oidc.buildEndSessionUrl(await oidcConfig(), {
        id_token_hint: idToken,
        post_logout_redirect_uri: `${useRuntimeConfig().public.appOrigin}/login`,
      })
      redirectTo = url.href
    }
    catch {
      // IdP without end_session_endpoint: local logout only.
    }
  }
  return { redirectTo }
})

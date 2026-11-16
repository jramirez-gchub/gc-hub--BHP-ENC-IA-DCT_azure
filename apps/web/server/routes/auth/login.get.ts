import { z } from 'zod'
import { safeReturnTo } from '#shared/auth/return-to'
import { oidc, oidcConfig } from '../../utils/oidc'
import { saveLoginState } from '../../utils/session-store'

export const STATE_COOKIE = 'gchub-oidc-state'

const querySchema = z.strictObject({ returnTo: z.string().max(200).optional() })

/** Starts Authorization Code + PKCE. Verifier and nonce stay on the server (Valkey). */
export default defineEventHandler(async (event) => {
  const { returnTo } = await getValidatedQuery(event, querySchema.parse)
  const { oidc: settings, session } = useRuntimeConfig()
  const config = await oidcConfig()

  const codeVerifier = oidc.randomPKCECodeVerifier()
  const state = oidc.randomState()
  const nonce = oidc.randomNonce()
  await saveLoginState(state, { codeVerifier, nonce, returnTo: safeReturnTo(returnTo) })

  setCookie(event, STATE_COOKIE, state, {
    httpOnly: true,
    secure: session.cookie?.secure ?? true,
    sameSite: 'lax',
    path: '/auth',
    maxAge: 600,
  })

  const url = oidc.buildAuthorizationUrl(config, {
    redirect_uri: settings.redirectUri,
    scope: 'openid profile email',
    code_challenge: await oidc.calculatePKCECodeChallenge(codeVerifier),
    code_challenge_method: 'S256',
    state,
    nonce,
  })
  return sendRedirect(event, url.href, 302)
})

import { noQuerySchema } from '#shared/http/query'
import { requireRelayHook } from '../../../../edge/auth'
import { readBoundedText } from '../../../../edge/evidence'
import { edgeLog } from '../../../../edge/live'
import { MAX_RELAY_HOOK_BYTES, relayAuthBodySchema, relayDecision } from '../../../../edge/video'
import { logSecurity } from '~~/server/utils/security-log'

/**
 * External HTTP authentication of the media relay (sim mode, ADR 0019). Machine endpoint: the relay sends its
 * Basic credential, not a user session. A 2xx answer allows the request; `expireAt` closes the relay session at the
 * end of the live session. Allowed: the edge publishes `live/<sessionId>` with the token of that session, and the app
 * reads it with its own token. Everything else is denied.
 */
export default defineEventHandler(async (event) => {
  requireRelayHook(event)
  await getValidatedQuery(event, noQuerySchema.parse)
  // A small JSON body, read with a byte counter (the xssValidator of nuxt-security is off for this route).
  const parsed = relayAuthBodySchema.safeParse(parseJson(await readBoundedText(event, MAX_RELAY_HOOK_BYTES)))
  if (!parsed.success) throw createError({ statusCode: 400, statusMessage: 'Bad request' })
  const body = parsed.data
  const verdict = relayDecision(body)
  // The log has the action and the decision. Never the user, password, token, query or path.
  const where = { relayAction: body.action, protocol: body.protocol.slice(0, 16) }
  if (!verdict.allow) {
    if (verdict.status === 401) edgeLog('relay_auth_challenge', where)
    else logSecurity(event, 'relay_access_denied', { ...where, reason: verdict.reason })
    throw createError({ statusCode: verdict.status, statusMessage: verdict.status === 401 ? 'Unauthorized' : 'Forbidden' })
  }
  edgeLog('relay_access_allowed', where)
  return { expireAt: verdict.expireAt }
})

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  }
  catch {
    return undefined
  }
}

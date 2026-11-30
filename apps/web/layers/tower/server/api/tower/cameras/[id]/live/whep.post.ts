import { z } from 'zod'
import { requirePermission } from '~~/server/utils/authz'
import { cameraIdParamsSchema } from '../../../../../../shared/tower'
import { readBoundedText } from '../../../../../edge/evidence'
import { forwardWhepOffer, MAX_SDP_CHARS, sdpSchema } from '../../../../../edge/video'
import { cameraInScope, towerState } from '../../../../../utils/tower-data'

const querySchema = z.strictObject({ session: z.uuid() })

/**
 * WHEP signalling of a live session (ADR 0019). The browser posts its SDP offer here, on the origin of
 * the app. The server checks the session (owner, camera, expiry), the permission and the point scope, forwards the
 * offer to the relay URL of the configuration and returns the SDP answer. The media goes to the relay over ICE/UDP.
 */
export default defineEventHandler(async (event) => {
  const auth = requirePermission(event, 'tower-cameras:live')
  const { id } = await getValidatedRouterParams(event, cameraIdParamsSchema.parse)
  const { session } = await getValidatedQuery(event, querySchema.parse)
  await cameraInScope(id, auth, event)
  const open = towerState().liveSessions.get(session)
  if (!open || open.cameraId !== id || open.sub !== auth.user.sub || open.expiresAt <= Date.now() || open.transport !== 'webrtc') {
    throw createError({ statusCode: 404, statusMessage: 'Not found' })
  }
  if (!/^application\/sdp(?:;|$)/.test(getRequestHeader(event, 'content-type') ?? '')) {
    throw createError({ statusCode: 415, statusMessage: 'Unsupported media type' })
  }
  // A length is required (no chunked body). The body-limit middleware and the route rule of nuxt.config.ts also
  // limit the body size; the read below counts the bytes (the xssValidator of nuxt-security is off for this route).
  const length = getRequestHeader(event, 'content-length')
  if (length === undefined || !/^\d{1,6}$/.test(length)) throw createError({ statusCode: 411, statusMessage: 'Length required' })
  if (Number(length) > MAX_SDP_CHARS) throw createError({ statusCode: 413, statusMessage: 'Payload too large' })
  const offer = sdpSchema.safeParse(await readBoundedText(event, MAX_SDP_CHARS))
  if (!offer.success) throw createError({ statusCode: 400, statusMessage: 'Bad request' })
  const answer = await forwardWhepOffer(session, id, auth.user.sub, offer.data)
  setResponseHeaders(event, { 'Content-Type': 'application/sdp', 'Cache-Control': 'no-store' })
  setResponseStatus(event, 201)
  return answer
})

import { requirePermission } from '~~/server/utils/authz'
import type { LiveSession } from '../../../../../shared/ola1'
import { cameraIdParamsSchema, LIVE_SESSION_SECONDS } from '../../../../../shared/ola1'
import { audit, cameraInScope, ola1State } from '../../../../utils/ola1-mock'

/** On-demand live video, max 5 min (VIS-03, DIF-02). Live video is anonymized too (TBD-04). */
export default defineEventHandler(async (event): Promise<LiveSession> => {
  const auth = requirePermission(event, 'ola1-cameras:live')
  const { id } = await getValidatedRouterParams(event, cameraIdParamsSchema.parse)
  const { camera } = await cameraInScope(id, auth)
  if (!camera.online || !camera.live.available) {
    throw createError({ statusCode: 409, statusMessage: 'Live video not available', data: { reason: camera.live.reasonUnavailable } })
  }
  const sessions = ola1State().liveSessions
  // Drop expired sessions and the previous session of this user on this camera: one at a time.
  for (const [key, s] of sessions) {
    if (s.expiresAt <= Date.now() || (s.cameraId === id && s.sub === auth.user.sub)) sessions.delete(key)
  }
  const sessionId = crypto.randomUUID()
  const expiresAt = Date.now() + LIVE_SESSION_SECONDS * 1000
  sessions.set(sessionId, { cameraId: id, sub: auth.user.sub, expiresAt })
  audit(event, auth, 'live_session_start', { kind: 'camera', id })
  return { sessionId, streamUrl: `/api/ola1/cameras/${id}/live?session=${sessionId}`, expiresAt: new Date(expiresAt).toISOString() }
})

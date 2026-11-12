import { requirePermission } from '~~/server/utils/authz'
import type { LiveSession } from '../../../../../shared/ola1'
import { cameraIdParamsSchema, LIVE_SESSION_SECONDS } from '../../../../../shared/ola1'
import { isEdgePoint } from '../../../../edge/cloud'
import { edgeConfig } from '../../../../edge/config'
import { edgeLog } from '../../../../edge/live'
import { requireEdgeCameraAvailable } from '../../../../edge/ptz'
import { closeVideoSession, openVideoSession } from '../../../../edge/video'
import { audit, cameraInScope, ola1State, userRef } from '../../../../utils/ola1-mock'

/**
 * On-demand live video, max 5 min (VIS-03, DIF-02). Live video is anonymized too (TBD-04).
 * Sim mode (ADR 0019): the app writes the audit entry, sends a signed `live.start` to the edge and answers when
 * the edge started the publisher. The browser then plays it over WebRTC through the WHEP endpoint of the app.
 */
export default defineEventHandler(async (event): Promise<LiveSession> => {
  const auth = requirePermission(event, 'ola1-cameras:live')
  const { id } = await getValidatedRouterParams(event, cameraIdParamsSchema.parse)
  const { camera } = await cameraInScope(id, auth)
  const edge = isEdgePoint(camera.id.slice(0, 4))
  if (edge) requireEdgeCameraAvailable(camera.id)
  else if (!camera.online || !camera.live.available) {
    throw createError({ statusCode: 409, statusMessage: 'Live video not available', data: { reason: camera.live.reasonUnavailable } })
  }
  const sessions = ola1State().liveSessions
  // Drop expired sessions and the previous session of this user on this camera: one at a time.
  for (const [key, s] of sessions) {
    if (s.expiresAt <= Date.now() || (s.cameraId === id && s.sub === auth.user.sub)) {
      sessions.delete(key)
      if (s.transport === 'webrtc') void closeVideoSession(key, 'replaced', userRef(auth))
    }
  }
  const sessionId = crypto.randomUUID()
  const seconds = edge ? edgeConfig().liveSessionSeconds : LIVE_SESSION_SECONDS
  const expiresAt = Date.now() + seconds * 1000
  audit(event, auth, 'live_session_start', { kind: 'camera', id })
  if (!edge) {
    sessions.set(sessionId, { cameraId: id, sub: auth.user.sub, expiresAt, transport: 'file' })
    return { sessionId, streamUrl: `/api/ola1/cameras/${id}/live?session=${sessionId}`, expiresAt: new Date(expiresAt).toISOString(), transport: 'file' }
  }
  sessions.set(sessionId, { cameraId: id, sub: auth.user.sub, expiresAt, transport: 'webrtc' })
  try {
    await openVideoSession({
      sessionId,
      cameraId: id,
      sub: auth.user.sub,
      issuer: userRef(auth),
      expiresAtMs: expiresAt,
      onExpire: () => {
        sessions.delete(sessionId)
        edgeLog('live_session_expired', { sessionId, cameraId: id, sub: auth.user.sub })
      },
    })
  }
  catch (error) {
    sessions.delete(sessionId)
    audit(event, auth, 'live_session_end', { kind: 'camera', id }, 'El borde no inició el video', 'denied')
    throw error
  }
  return { sessionId, streamUrl: `/api/ola1/cameras/${id}/live/whep?session=${sessionId}`, expiresAt: new Date(expiresAt).toISOString(), transport: 'webrtc' }
})

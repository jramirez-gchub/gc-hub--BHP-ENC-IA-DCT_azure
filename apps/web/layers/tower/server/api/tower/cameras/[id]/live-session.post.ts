import { noQuerySchema } from '#shared/http/query'
import { requirePermission } from '~~/server/utils/authz'
import type { LiveSession } from '../../../../../shared/tower'
import { cameraIdParamsSchema } from '../../../../../shared/tower'
import { requireEdgeCloud } from '../../../../edge/cloud'
import { edgeConfig } from '../../../../edge/config'
import { edgeLog } from '../../../../edge/live'
import { requireEdgeCameraAvailable } from '../../../../edge/ptz'
import { closeVideoSession, openVideoSession } from '../../../../edge/video'
import { audit, auditDenied, cameraInScope, towerState, requirePointInScopeNow, userRef } from '../../../../utils/tower-data'

/**
 * On-demand live video, max 5 min (VIS-03, DIF-02). Live video is anonymized too (TBD-04).
 * ADR 0019: the app writes the audit entry, sends a signed `live.start` to the edge and answers when the edge started
 * the publisher. The browser then plays it over WebRTC through the WHEP endpoint of the app.
 * Without the live ingestion (503) or without a link to the point (409) there is no live video.
 * The audit entry commits BEFORE any change: a failed commit replaces no session and sends nothing to the edge.
 */
export default defineEventHandler(async (event): Promise<LiveSession> => {
  const auth = requirePermission(event, 'tower-cameras:live')
  await getValidatedQuery(event, noQuerySchema.parse)
  const { id } = await getValidatedRouterParams(event, cameraIdParamsSchema.parse)
  const { ds, camera } = await cameraInScope(id, auth, event)
  requireEdgeCloud()
  requireEdgeCameraAvailable(camera.cameraId)
  await audit(event, auth, 'live_session_start', { kind: 'camera', id })
  try {
    // The point scope of now: an administrator may have changed it while the entry committed (404).
    await requirePointInScopeNow(ds, auth, camera.cameraId.slice(0, 4), event, `camera:${id}`)
  }
  catch (error) {
    await auditDenied(event, auth, 'live_session_start', { kind: 'camera', id })
    throw error
  }
  const sessions = towerState().liveSessions
  // Drop expired sessions and the previous session of this user on this camera: one at a time.
  for (const [key, s] of sessions) {
    if (s.expiresAt <= Date.now() || (s.cameraId === id && s.sub === auth.user.sub)) {
      sessions.delete(key)
      void closeVideoSession(key, 'replaced', userRef(auth))
    }
  }
  const sessionId = crypto.randomUUID()
  const expiresAt = Date.now() + edgeConfig().liveSessionSeconds * 1000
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
    await auditDenied(event, auth, 'live_session_end', { kind: 'camera', id }, 'El borde no inició el video')
    throw error
  }
  return { sessionId, streamUrl: `/api/tower/cameras/${id}/live/whep?session=${sessionId}`, expiresAt: new Date(expiresAt).toISOString(), transport: 'webrtc' }
})

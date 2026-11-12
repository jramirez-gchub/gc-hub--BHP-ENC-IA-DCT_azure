import { requirePermission } from '~~/server/utils/authz'
import { cameraIdParamsSchema } from '../../../../../shared/ola1'
import { closeVideoSession } from '../../../../edge/video'
import { audit, cameraInScope, ola1State, userRef } from '../../../../utils/ola1-mock'

/** Ends the live sessions of the user on this camera. Sim mode: the relay reader closes and `live.stop` goes to the edge. */
export default defineEventHandler(async (event) => {
  const auth = requirePermission(event, 'ola1-cameras:live')
  const { id } = await getValidatedRouterParams(event, cameraIdParamsSchema.parse)
  await cameraInScope(id, auth)
  const sessions = ola1State().liveSessions
  const closing: Promise<void>[] = []
  for (const [key, s] of sessions) {
    if (s.cameraId === id && s.sub === auth.user.sub) {
      sessions.delete(key)
      if (s.transport === 'webrtc') closing.push(closeVideoSession(key, 'stopped', userRef(auth)))
    }
  }
  audit(event, auth, 'live_session_end', { kind: 'camera', id })
  await Promise.all(closing)
  setResponseStatus(event, 204)
  return null
})

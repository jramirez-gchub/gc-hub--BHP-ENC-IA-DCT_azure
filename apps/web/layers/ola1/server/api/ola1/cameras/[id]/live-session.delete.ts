import { requirePermission } from '~~/server/utils/authz'
import { cameraIdParamsSchema } from '../../../../../shared/ola1'
import { audit, cameraInScope, ola1State } from '../../../../utils/ola1-mock'

/** Ends the live sessions of the user on this camera. */
export default defineEventHandler(async (event) => {
  const auth = requirePermission(event, 'ola1-cameras:live')
  const { id } = await getValidatedRouterParams(event, cameraIdParamsSchema.parse)
  await cameraInScope(id, auth)
  const sessions = ola1State().liveSessions
  for (const [key, s] of sessions) {
    if (s.cameraId === id && s.sub === auth.user.sub) sessions.delete(key)
  }
  audit(event, auth, 'live_session_end', { kind: 'camera', id })
  setResponseStatus(event, 204)
  return null
})

import { noQuerySchema } from '#shared/http/query'
import { requirePermission } from '~~/server/utils/authz'
import { cameraIdParamsSchema } from '../../../../../shared/tower'
import { closeVideoSession } from '../../../../edge/video'
import { audit, cameraInScope, towerState, userRef } from '../../../../utils/tower-data'

/**
 * Ends the live sessions of the user on this camera: the relay reader closes and `live.stop` goes to the edge.
 * Idempotent: 204 also when the user has no session on the camera (none, expired, or of another user). Only a real
 * close writes the audit entry `live_session_end` (D-TC-01). The entry commits BEFORE the close: a failed commit closes
 * nothing.
 */
export default defineEventHandler(async (event) => {
  const auth = requirePermission(event, 'tower-cameras:live')
  await getValidatedQuery(event, noQuerySchema.parse)
  const { id } = await getValidatedRouterParams(event, cameraIdParamsSchema.parse)
  await cameraInScope(id, auth, event)
  const sessions = towerState().liveSessions
  const mine = [...sessions].filter(([, s]) => s.cameraId === id && s.sub === auth.user.sub).map(([key]) => key)
  if (mine.length) await audit(event, auth, 'live_session_end', { kind: 'camera', id })
  const closing: Promise<void>[] = []
  // A session that expired or was replaced while the entry committed is already closed.
  for (const key of mine) if (sessions.delete(key)) closing.push(closeVideoSession(key, 'stopped', userRef(auth)))
  await Promise.all(closing)
  setResponseStatus(event, 204)
  return null
})

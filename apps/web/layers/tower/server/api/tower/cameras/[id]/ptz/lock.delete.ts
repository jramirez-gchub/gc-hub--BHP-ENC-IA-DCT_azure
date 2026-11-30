import { noQuerySchema } from '#shared/http/query'
import { requirePermission } from '~~/server/utils/authz'
import { cameraIdParamsSchema } from '../../../../../../shared/tower'
import { isEdgePoint } from '../../../../../edge/cloud'
import { edgeLog, liveCameraState } from '../../../../../edge/live'
import { ptzOnEdge } from '../../../../../edge/ptz'
import { audit, auditDenied, cameraInScope, userRef } from '../../../../../utils/tower-data'
import { ptzState, requirePtz } from '../../../../../utils/tower-points'
import { assertNotLockedByOther, releaseLock } from '../../../../../utils/tower-ptz'

/**
 * Releases the control. With a live edge the camera goes back to the home position (`ptz home`).
 * The audit entry commits BEFORE the release: a failed commit keeps the lock.
 */
export default defineEventHandler(async (event) => {
  const auth = requirePermission(event, 'tower-cameras:ptz')
  await getValidatedQuery(event, noQuerySchema.parse)
  const { id } = await getValidatedRouterParams(event, cameraIdParamsSchema.parse)
  const { ds, camera } = await cameraInScope(id, auth, event)
  requirePtz(camera)
  const held = !!assertNotLockedByOther(camera, auth)
  await audit(event, auth, 'ptz_release', { kind: 'camera', id })
  let state
  try {
    state = releaseLock(ds, camera, auth)
  }
  catch (error) {
    // Another user took the camera (after the lock expired) while the entry committed: 423.
    await auditDenied(event, auth, 'ptz_release', { kind: 'camera', id })
    throw error
  }
  if (held && isEdgePoint(camera.cameraId.slice(0, 4)) && liveCameraState(ds, camera.cameraId).available) {
    try {
      await ptzOnEdge(camera.cameraId, { action: 'home' }, userRef(auth))
      return ptzState(ds, camera)
    }
    catch {
      // The control is released anyway. The next lock reads the position again.
      edgeLog('edge_ptz_home_failed', { cameraId: camera.cameraId })
    }
  }
  return state
})

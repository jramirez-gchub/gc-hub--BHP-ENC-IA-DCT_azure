import { requirePermission } from '~~/server/utils/authz'
import { cameraIdParamsSchema } from '../../../../../../shared/ola1'
import { isEdgePoint } from '../../../../../edge/cloud'
import { edgeLog, liveCameraState } from '../../../../../edge/live'
import { ptzOnEdge } from '../../../../../edge/ptz'
import { audit, cameraInScope, userRef } from '../../../../../utils/ola1-mock'
import { ptzState, setLockPosition, takeLock } from '../../../../../utils/ola1-ptz'

/**
 * Takes the control of the top camera for 300 s (one user at a time, 423 for another user).
 * Sim mode: the contract has no status command, so a move of 0° reads the real position of the camera (best effort).
 */
export default defineEventHandler(async (event) => {
  const auth = requirePermission(event, 'ola1-cameras:ptz')
  const { id } = await getValidatedRouterParams(event, cameraIdParamsSchema.parse)
  const { camera } = await cameraInScope(id, auth)
  let state
  try {
    state = takeLock(camera, auth)
    audit(event, auth, 'ptz_lock', { kind: 'camera', id })
  }
  catch (error) {
    audit(event, auth, 'ptz_lock', { kind: 'camera', id }, null, 'denied')
    throw error
  }
  if (isEdgePoint(camera.id.slice(0, 4)) && liveCameraState(camera.id)?.available) {
    try {
      setLockPosition(camera, auth, await ptzOnEdge(camera.id, { action: 'move', panDelta: 0, tiltDelta: 0 }, userRef(auth)))
      return ptzState(camera)
    }
    catch {
      edgeLog('edge_ptz_read_failed', { cameraId: camera.id })
    }
  }
  return state
})

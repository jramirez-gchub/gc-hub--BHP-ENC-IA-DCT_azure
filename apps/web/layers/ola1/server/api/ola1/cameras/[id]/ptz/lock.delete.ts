import { requirePermission } from '~~/server/utils/authz'
import { cameraIdParamsSchema } from '../../../../../../shared/ola1'
import { isEdgePoint } from '../../../../../edge/cloud'
import { edgeLog, liveCameraState } from '../../../../../edge/live'
import { ptzOnEdge } from '../../../../../edge/ptz'
import { audit, cameraInScope, userRef } from '../../../../../utils/ola1-mock'
import { assertNotLockedByOther, ptzState, releaseLock } from '../../../../../utils/ola1-ptz'

/** Releases the control. The camera goes back to the home position (surveillance). Sim mode: `ptz home` to the edge. */
export default defineEventHandler(async (event) => {
  const auth = requirePermission(event, 'ola1-cameras:ptz')
  const { id } = await getValidatedRouterParams(event, cameraIdParamsSchema.parse)
  const { camera } = await cameraInScope(id, auth)
  const held = !!assertNotLockedByOther(camera, auth)
  const state = releaseLock(camera, auth)
  audit(event, auth, 'ptz_release', { kind: 'camera', id })
  if (held && isEdgePoint(camera.id.slice(0, 4)) && liveCameraState(camera.id)?.available) {
    try {
      await ptzOnEdge(camera.id, { action: 'home' }, userRef(auth))
      return ptzState(camera)
    }
    catch {
      // The control is released anyway. The next lock reads the position again.
      edgeLog('edge_ptz_home_failed', { cameraId: camera.id })
    }
  }
  return state
})

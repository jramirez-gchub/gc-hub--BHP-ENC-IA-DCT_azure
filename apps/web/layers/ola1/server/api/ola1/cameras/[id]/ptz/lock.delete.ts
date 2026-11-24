import { noQuerySchema } from '#shared/http/query'
import { requirePermission } from '~~/server/utils/authz'
import { cameraIdParamsSchema } from '../../../../../../shared/ola1'
import { isEdgePoint } from '../../../../../edge/cloud'
import { edgeLog, liveCameraState } from '../../../../../edge/live'
import { ptzOnEdge } from '../../../../../edge/ptz'
import { audit, cameraInScope, userRef } from '../../../../../utils/ola1-data'
import { ptzState } from '../../../../../utils/ola1-points'
import { assertNotLockedByOther, releaseLock } from '../../../../../utils/ola1-ptz'

/** Releases the control. With a live edge the camera goes back to the home position (`ptz home`). */
export default defineEventHandler(async (event) => {
  const auth = requirePermission(event, 'ola1-cameras:ptz')
  await getValidatedQuery(event, noQuerySchema.parse)
  const { id } = await getValidatedRouterParams(event, cameraIdParamsSchema.parse)
  const { ds, camera } = await cameraInScope(id, auth, event)
  const held = !!assertNotLockedByOther(camera, auth)
  const state = releaseLock(ds, camera, auth)
  await audit(event, auth, 'ptz_release', { kind: 'camera', id })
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

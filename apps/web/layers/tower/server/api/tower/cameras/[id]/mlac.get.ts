import { noQuerySchema } from '#shared/http/query'
import { requirePermission } from '~~/server/utils/authz'
import type { MlacState } from '../../../../../shared/tower'
import { cameraIdParamsSchema } from '../../../../../shared/tower'
import { requireEdgeCloud } from '../../../../edge/cloud'
import { mlacOnEdge } from '../../../../edge/mlac'
import { requireEdgeCameraAvailable } from '../../../../edge/ptz'
import { cameraInScope, userRef } from '../../../../utils/tower-data'
import { requirePtz } from '../../../../utils/tower-points'

/** State of the calibration (MLAC) of the point of this PTZ camera. A read: no audit entry. */
export default defineEventHandler(async (event): Promise<MlacState> => {
  const auth = requirePermission(event, 'tower-cameras:calibrate')
  await getValidatedQuery(event, noQuerySchema.parse)
  const { id } = await getValidatedRouterParams(event, cameraIdParamsSchema.parse)
  const { camera } = await cameraInScope(id, auth, event)
  requirePtz(camera)
  requireEdgeCloud()
  requireEdgeCameraAvailable(camera.cameraId)
  return mlacOnEdge(camera.cameraId, 'status', userRef(auth))
})

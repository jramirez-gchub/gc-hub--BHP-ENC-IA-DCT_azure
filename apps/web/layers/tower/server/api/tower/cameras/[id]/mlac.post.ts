import { noQuerySchema } from '#shared/http/query'
import { requirePermission } from '~~/server/utils/authz'
import type { MlacState } from '../../../../../shared/tower'
import { cameraIdParamsSchema, failedMlacRequirements, MLAC_REQUIREMENT_LABELS, mlacBodySchema } from '../../../../../shared/tower'
import { requireEdgeCloud } from '../../../../edge/cloud'
import { edgeLog } from '../../../../edge/live'
import { mlacOnEdge } from '../../../../edge/mlac'
import { requireEdgeCameraAvailable } from '../../../../edge/ptz'
import { audit, auditDenied, cameraInScope, requirePointInScopeNow, userRef } from '../../../../utils/tower-data'
import { requirePtz } from '../../../../utils/tower-points'
import { assertNotLockedByOther } from '../../../../utils/tower-ptz'

/**
 * Starts or cancels the automatic calibration (MLAC). It moves the PTZ for several minutes, so it is refused (423)
 * while another user holds the camera. The audit entry commits BEFORE the command leaves (PR-4).
 */
export default defineEventHandler(async (event): Promise<MlacState> => {
  const auth = requirePermission(event, 'tower-cameras:calibrate')
  await getValidatedQuery(event, noQuerySchema.parse)
  const { id } = await getValidatedRouterParams(event, cameraIdParamsSchema.parse)
  const { action } = await readValidatedBody(event, mlacBodySchema.parse)
  const { ds, camera } = await cameraInScope(id, auth, event)
  const name = `mlac_${action}` as const
  const target = { kind: 'camera', id } as const
  try {
    requirePtz(camera)
    assertNotLockedByOther(camera, auth)
    requireEdgeCloud()
    requireEdgeCameraAvailable(camera.cameraId)
  }
  catch (error) {
    await auditDenied(event, auth, name, target)
    throw error
  }
  await audit(event, auth, name, target)
  try {
    // The scope or the lock may have changed while the entry committed.
    await requirePointInScopeNow(ds, auth, camera.cameraId.slice(0, 4), event, `camera:${id}`)
    assertNotLockedByOther(camera, auth)
    if (action === 'start') {
      // The edge refuses it too. Asked here so the answer and the log name what is missing.
      const failed = failedMlacRequirements(await mlacOnEdge(camera.cameraId, 'status', userRef(auth), true))
      if (failed.length) {
        edgeLog('mlac_start_refused', { cameraId: camera.cameraId, failed: failed.join(','), sub: auth.user.sub })
        throw createError({ statusCode: 409, statusMessage: 'Requirements not met', data: { reason: `No se puede calibrar. Falta: ${failed.map(r => MLAC_REQUIREMENT_LABELS[r]).join('; ')}.` } })
      }
    }
    return await mlacOnEdge(camera.cameraId, action, userRef(auth))
  }
  catch (error) {
    await auditDenied(event, auth, name, target)
    throw error
  }
})

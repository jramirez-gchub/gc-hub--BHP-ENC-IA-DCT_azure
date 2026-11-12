import { requirePermission } from '~~/server/utils/authz'
import type { PtzState } from '../../../../../../shared/ola1'
import { cameraIdParamsSchema, ptzCommandSchema } from '../../../../../../shared/ola1'
import { isEdgePoint } from '../../../../../edge/cloud'
import { ptzOnEdge, requireEdgeCameraAvailable } from '../../../../../edge/ptz'
import { audit, cameraInScope, userRef } from '../../../../../utils/ola1-mock'
import { applyCommand, ptzState, requireOwnLock, setLockPosition } from '../../../../../utils/ola1-ptz'

/**
 * Moves the top camera. The system records every movement (VIS-04, SEG-04). Answers the new PTZ state.
 * Sim mode: a signed `ptz` command goes to the edge; the position is the one the edge read back over ONVIF.
 */
export default defineEventHandler(async (event): Promise<PtzState> => {
  const auth = requirePermission(event, 'ola1-cameras:ptz')
  const { id } = await getValidatedRouterParams(event, cameraIdParamsSchema.parse)
  const command = await readValidatedBody(event, ptzCommandSchema.parse)
  const { camera } = await cameraInScope(id, auth)
  if (isEdgePoint(camera.id.slice(0, 4))) {
    requireOwnLock(camera, auth)
    if (command.action === 'preset' && !camera.ptz?.presets.some(p => p.id === command.presetId)) throw createError({ statusCode: 404, statusMessage: 'Not found' })
    try {
      requireEdgeCameraAvailable(camera.id)
      const position = await ptzOnEdge(camera.id, command, userRef(auth))
      setLockPosition(camera, auth, position)
    }
    catch (error) {
      // The refused move is in the audit log too (PR-4).
      audit(event, auth, `ptz_${command.action}`, { kind: 'camera', id }, null, 'denied')
      throw error
    }
  }
  else {
    applyCommand(camera, auth, command)
  }
  audit(event, auth, `ptz_${command.action}`, { kind: 'camera', id })
  return ptzState(camera)
})

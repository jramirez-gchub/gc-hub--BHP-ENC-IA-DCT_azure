import { noQuerySchema } from '#shared/http/query'
import { requirePermission } from '~~/server/utils/authz'
import type { PtzState } from '../../../../../../shared/ola1'
import { cameraIdParamsSchema, ptzCommandSchema } from '../../../../../../shared/ola1'
import { requireEdgeCloud } from '../../../../../edge/cloud'
import { ptzOnEdge, requireEdgeCameraAvailable } from '../../../../../edge/ptz'
import { audit, cameraInScope, userRef } from '../../../../../utils/ola1-data'
import { ptzState } from '../../../../../utils/ola1-points'
import { requireOwnLock, setLockPosition } from '../../../../../utils/ola1-ptz'

/**
 * Moves the camera. The system records every movement (VIS-04, SEG-04). Answers the new PTZ state.
 * A signed `ptz` command goes to the edge; the position is the one the edge read back over ONVIF.
 * Without the live ingestion: 503. Without a link to the point: 409.
 */
export default defineEventHandler(async (event): Promise<PtzState> => {
  const auth = requirePermission(event, 'ola1-cameras:ptz')
  await getValidatedQuery(event, noQuerySchema.parse)
  const { id } = await getValidatedRouterParams(event, cameraIdParamsSchema.parse)
  const command = await readValidatedBody(event, ptzCommandSchema.parse)
  const { ds, camera } = await cameraInScope(id, auth, event)
  try {
    requireOwnLock(camera, auth)
  }
  catch (error) {
    // A move without control, or on a camera without PTZ, is a denied access too (AGENTS.md 5.6).
    audit(event, auth, `ptz_${command.action}`, { kind: 'camera', id }, null, 'denied')
    throw error
  }
  if (command.action === 'preset' && !camera.ptz?.presets.some(p => p.id === command.presetId)) throw createError({ statusCode: 404, statusMessage: 'Not found' })
  try {
    requireEdgeCloud()
    requireEdgeCameraAvailable(camera.cameraId)
    const position = await ptzOnEdge(camera.cameraId, command, userRef(auth))
    setLockPosition(camera, auth, position)
  }
  catch (error) {
    // The refused move is in the audit log too (PR-4).
    audit(event, auth, `ptz_${command.action}`, { kind: 'camera', id }, null, 'denied')
    throw error
  }
  audit(event, auth, `ptz_${command.action}`, { kind: 'camera', id })
  return ptzState(ds, camera)
})

import { noQuerySchema } from '#shared/http/query'
import { requirePermission } from '~~/server/utils/authz'
import { cameraIdParamsSchema } from '../../../../../../shared/ola1'
import { isEdgePoint } from '../../../../../edge/cloud'
import { edgeModeActive } from '../../../../../edge/config'
import { edgeLog, liveCameraState } from '../../../../../edge/live'
import { ptzOnEdge } from '../../../../../edge/ptz'
import { audit, cameraInScope, userRef } from '../../../../../utils/ola1-data'
import { ptzState, requirePtz } from '../../../../../utils/ola1-points'
import { setLockPosition, takeLock } from '../../../../../utils/ola1-ptz'

/**
 * Takes the control of a PTZ camera for 300 s (one user at a time, 423 for another user).
 * With a live edge, a move of 0° reads the real position of the camera (best effort: the contract has no status command).
 */
export default defineEventHandler(async (event) => {
  const auth = requirePermission(event, 'ola1-cameras:ptz')
  await getValidatedQuery(event, noQuerySchema.parse)
  const { id } = await getValidatedRouterParams(event, cameraIdParamsSchema.parse)
  const { ds, camera } = await cameraInScope(id, auth, event)
  try {
    requirePtz(camera)
  }
  catch (error) {
    // A PTZ lock on a camera without PTZ is a denied access too (AGENTS.md 5.6).
    audit(event, auth, 'ptz_lock', { kind: 'camera', id }, null, 'denied')
    throw error
  }
  // With the live ingestion, a camera without link or video answers 409 like every PTZ command (04_contrato_api.md §8.5).
  if (edgeModeActive()) {
    const live = liveCameraState(ds, camera.cameraId)
    if (!live.available) {
      audit(event, auth, 'ptz_lock', { kind: 'camera', id }, null, 'denied')
      throw createError({ statusCode: 409, statusMessage: 'Camera not available', data: { reason: live.reason } })
    }
  }
  let state
  try {
    state = takeLock(ds, camera, auth)
    audit(event, auth, 'ptz_lock', { kind: 'camera', id })
  }
  catch (error) {
    audit(event, auth, 'ptz_lock', { kind: 'camera', id }, null, 'denied')
    throw error
  }
  if (isEdgePoint(camera.cameraId.slice(0, 4)) && liveCameraState(ds, camera.cameraId).available) {
    try {
      setLockPosition(camera, auth, await ptzOnEdge(camera.cameraId, { action: 'move', panDelta: 0, tiltDelta: 0 }, userRef(auth)))
      return ptzState(ds, camera)
    }
    catch {
      edgeLog('edge_ptz_read_failed', { cameraId: camera.cameraId })
    }
  }
  return state
})

import { noQuerySchema } from '#shared/http/query'
import { requirePermission } from '~~/server/utils/authz'
import { cameraIdParamsSchema } from '../../../../../../shared/tower'
import { isEdgePoint } from '../../../../../edge/cloud'
import { edgeModeActive } from '../../../../../edge/config'
import { edgeLog, liveCameraState } from '../../../../../edge/live'
import { PTZ_BUSY, ptzOnEdge } from '../../../../../edge/ptz'
import { audit, auditDenied, cameraInScope, requirePointInScopeNow, userRef } from '../../../../../utils/tower-data'
import { ptzState, requirePtz } from '../../../../../utils/tower-points'
import { assertNotLockedByOther, releaseLock, setLockPosition, takeLock } from '../../../../../utils/tower-ptz'

/**
 * Takes the control of a PTZ camera for 300 s (one user at a time, 423 for another user).
 * With a live edge, a move of 0° reads the real position of the camera (best effort: the contract has no status command).
 * The audit entry commits BEFORE the lock is taken: a failed commit takes no lock. A lock that another user took while
 * the entry committed writes a second entry "denied" (423). A lock taken by this request is released if a later step
 * fails.
 */
export default defineEventHandler(async (event) => {
  const auth = requirePermission(event, 'tower-cameras:ptz')
  await getValidatedQuery(event, noQuerySchema.parse)
  const { id } = await getValidatedRouterParams(event, cameraIdParamsSchema.parse)
  const { ds, camera } = await cameraInScope(id, auth, event)
  const target = { kind: 'camera', id }
  try {
    requirePtz(camera)
  }
  catch (error) {
    // A PTZ lock on a camera without PTZ is a denied access too (AGENTS.md 5.6).
    await auditDenied(event, auth, 'ptz_lock', target)
    throw error
  }
  // With the live ingestion, a camera without link or video answers 409 like every PTZ command (04_contrato_api.md §8.5).
  if (edgeModeActive()) {
    const live = liveCameraState(ds, camera.cameraId)
    if (!live.available) {
      await auditDenied(event, auth, 'ptz_lock', target)
      throw createError({ statusCode: 409, statusMessage: 'Camera not available', data: { reason: live.reason } })
    }
  }
  /** Writes the entry "denied", then throws the refusal. */
  const refuse = (error: unknown) => auditDenied(event, auth, 'ptz_lock', target).then(() => Promise.reject(error))
  // 423 before the entry "ok" when another user holds the camera now.
  try {
    assertNotLockedByOther(camera, auth)
  }
  catch (error) {
    return refuse(error)
  }
  await audit(event, auth, 'ptz_lock', target)
  let renewal: boolean
  let state
  try {
    // The point scope of now: an administrator may have changed it while the entry committed (404).
    await requirePointInScopeNow(ds, auth, camera.cameraId.slice(0, 4), event, `camera:${id}`)
    renewal = !!assertNotLockedByOther(camera, auth)
    state = takeLock(ds, camera, auth)
  }
  catch (error) {
    // Another user took the camera, or the scope changed, while the entry committed.
    return refuse(error)
  }
  try {
    if (isEdgePoint(camera.cameraId.slice(0, 4)) && liveCameraState(ds, camera.cameraId).available) {
      try {
        setLockPosition(camera, auth, await ptzOnEdge(camera.cameraId, { action: 'move', panDelta: 0, tiltDelta: 0 }, userRef(auth)))
        return ptzState(ds, camera)
      }
      catch (error) {
        // Busy: the edge holds the PTZ (a calibration). No control until it ends (VIS-04).
        if ((error as { statusMessage?: string }).statusMessage === PTZ_BUSY) {
          if (!renewal) releaseLock(ds, camera, auth)
          return await refuse(error)
        }
        edgeLog('edge_ptz_read_failed', { cameraId: camera.cameraId })
      }
    }
    return state
  }
  catch (error) {
    // The answer is an error: a lock that this request took does not stay (a renewal keeps the lock it had).
    if (!renewal) releaseLock(ds, camera, auth)
    throw error
  }
})

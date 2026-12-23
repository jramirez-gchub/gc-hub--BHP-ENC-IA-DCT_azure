import { noQuerySchema } from '#shared/http/query'
import { requirePermission } from '~~/server/utils/authz'
import type { PtzState } from '../../../../../../shared/tower'
import { cameraIdParamsSchema, ptzCommandSchema } from '../../../../../../shared/tower'
import { requireEdgeCloud } from '../../../../../edge/cloud'
import { ptzOnEdge, requireEdgeCameraAvailable } from '../../../../../edge/ptz'
import { audit, auditDenied, cameraInScope, requirePointInScopeNow, userRef } from '../../../../../utils/tower-data'
import { ptzState } from '../../../../../utils/tower-points'
import { requireOwnLock, setLockPosition } from '../../../../../utils/tower-ptz'

/**
 * Moves the camera. The system records every movement (VIS-04, SEG-04). Answers the new PTZ state.
 * A signed `ptz` command goes to the edge; the position is the one the edge read back over ONVIF.
 * Without the live ingestion: 503. Without a link to the point: 409.
 * The audit entry of the move commits BEFORE the command leaves: a failed commit sends nothing. A command that the edge
 * then refuses (or does not answer) writes a second entry with the result "denied". The lock and the point scope are
 * checked again after the commit: the lock may have expired, or the scope changed, while the entry committed.
 */
export default defineEventHandler(async (event): Promise<PtzState> => {
  const auth = requirePermission(event, 'tower-cameras:ptz')
  await getValidatedQuery(event, noQuerySchema.parse)
  const { id } = await getValidatedRouterParams(event, cameraIdParamsSchema.parse)
  const command = await readValidatedBody(event, ptzCommandSchema.parse)
  const { ds, camera } = await cameraInScope(id, auth, event)
  try {
    requireOwnLock(camera, auth)
  }
  catch (error) {
    // A move without control, or on a camera without PTZ, is a denied access too (AGENTS.md 5.6).
    await auditDenied(event, auth, `ptz_${command.action}`, { kind: 'camera', id })
    throw error
  }
  if (command.action === 'preset' && !camera.ptz?.presets.some(p => p.id === command.presetId)) throw createError({ statusCode: 404, statusMessage: 'Not found' })
  const action = `ptz_${command.action}`
  try {
    requireEdgeCloud()
    requireEdgeCameraAvailable(camera.cameraId)
  }
  catch (error) {
    // The refused move is in the audit log too (PR-4).
    await auditDenied(event, auth, action, { kind: 'camera', id })
    throw error
  }
  await audit(event, auth, action, { kind: 'camera', id })
  try {
    // 404 out of scope (security event), 423 or 409 without the lock of this user: nothing goes to the edge.
    await requirePointInScopeNow(ds, auth, camera.cameraId.slice(0, 4), event, `camera:${id}`)
    requireOwnLock(camera, auth)
  }
  catch (error) {
    await auditDenied(event, auth, action, { kind: 'camera', id })
    throw error
  }
  let position
  try {
    position = await ptzOnEdge(camera.cameraId, command, userRef(auth))
  }
  catch (error) {
    // The outcome of the move: refused by the edge or without answer (PR-4).
    await auditDenied(event, auth, action, { kind: 'camera', id })
    throw error
  }
  // The move happened (its entry stays "ok"). A lock lost during the move answers 423 or 409 here.
  setLockPosition(camera, auth, position)
  return ptzState(ds, camera)
})

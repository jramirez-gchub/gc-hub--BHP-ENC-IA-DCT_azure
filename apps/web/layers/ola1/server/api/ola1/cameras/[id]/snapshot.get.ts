import { requirePermission } from '~~/server/utils/authz'
import { cameraIdParamsSchema } from '../../../../../shared/ola1'
import { liveSnapshot } from '../../../../edge/live'
import { sendImage, syntheticMediaPath } from '../../../../utils/ola1-media'
import { cameraInScope } from '../../../../utils/ola1-mock'

/**
 * Last anonymized snapshot of a camera (every 30 s, DIF-02).
 * Sim mode: the last JPEG of the edge, verified with the hash of its snapshot response.
 */
export default defineEventHandler(async (event) => {
  const auth = requirePermission(event, 'ola1:read')
  const { id } = await getValidatedRouterParams(event, cameraIdParamsSchema.parse)
  const { camera } = await cameraInScope(id, auth)
  const live = liveSnapshot(camera.id)
  if (live) return sendImage(event, live.file, '', '')
  const file = await syntheticMediaPath(camera.snapshot.syntheticSource?.thumbnail)
  return sendImage(event, file, `${camera.id} · ${camera.label}`, `Snapshot · ${camera.snapshot.at.slice(0, 16).replace('T', ' ')} UTC`)
})

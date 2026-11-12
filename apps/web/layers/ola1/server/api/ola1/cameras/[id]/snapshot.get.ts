import { requirePermission } from '~~/server/utils/authz'
import { cameraIdParamsSchema } from '../../../../../shared/ola1'
import { sendImage, syntheticMediaPath } from '../../../../utils/ola1-media'
import { cameraInScope } from '../../../../utils/ola1-mock'

/** Last anonymized snapshot of a camera (every 30 s, DIF-02). */
export default defineEventHandler(async (event) => {
  const auth = requirePermission(event, 'ola1:read')
  const { id } = await getValidatedRouterParams(event, cameraIdParamsSchema.parse)
  const { camera } = await cameraInScope(id, auth)
  const file = await syntheticMediaPath(camera.snapshot.syntheticSource?.thumbnail)
  return sendImage(event, file, `${camera.id} · ${camera.label}`, `Snapshot · ${camera.snapshot.at.slice(0, 16).replace('T', ' ')} UTC`)
})

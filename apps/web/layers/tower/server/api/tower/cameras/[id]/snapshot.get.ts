import { z } from 'zod'
import { requirePermission } from '~~/server/utils/authz'
import { cameraIdParamsSchema } from '../../../../../shared/tower'
import { sendImage } from '../../../../utils/tower-files'
import { cameraInScope } from '../../../../utils/tower-data'

/**
 * Last anonymized snapshot of a camera (every 30 s, DIF-02): the last JPEG of the edge, verified with the hash of its
 * snapshot response. 404 while the cloud has none: the UI shows "Sin imagen".
 * `t`: optional cache buster of the browser (P5 reloads the image every 30 s). The server ignores its value.
 */
const snapshotQuerySchema = z.strictObject({ t: z.string().regex(/^\d{1,16}$/).optional() })

export default defineEventHandler(async (event) => {
  const auth = requirePermission(event, 'tower:read')
  await getValidatedQuery(event, snapshotQuerySchema.parse)
  const { id } = await getValidatedRouterParams(event, cameraIdParamsSchema.parse)
  const { ds, camera } = await cameraInScope(id, auth, event)
  const shot = ds.snapshots.get(camera.cameraId)
  if (!shot) throw createError({ statusCode: 404, statusMessage: 'Not found' })
  return sendImage(event, shot.file)
})

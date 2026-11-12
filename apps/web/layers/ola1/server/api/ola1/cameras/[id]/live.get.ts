import { z } from 'zod'
import { requirePermission } from '~~/server/utils/authz'
import { cameraIdParamsSchema } from '../../../../../shared/ola1'
import { sendVideo, syntheticMediaPath } from '../../../../utils/ola1-media'
import { cameraInScope, cameraVideoName, ola1State } from '../../../../utils/ola1-mock'

const querySchema = z.strictObject({ session: z.uuid() })

/** Live stream of an open session. Mock mode streams the synthetic video of the camera. */
export default defineEventHandler(async (event) => {
  const auth = requirePermission(event, 'ola1-cameras:live')
  const { id } = await getValidatedRouterParams(event, cameraIdParamsSchema.parse)
  const { session } = await getValidatedQuery(event, querySchema.parse)
  const { camera } = await cameraInScope(id, auth)
  const open = ola1State().liveSessions.get(session)
  // A WebRTC session (sim mode) has no file: its video goes through live/whep.
  if (!open || open.cameraId !== id || open.sub !== auth.user.sub || open.expiresAt <= Date.now() || open.transport !== 'file') {
    throw createError({ statusCode: 404, statusMessage: 'Not found' })
  }
  const file = await syntheticMediaPath(cameraVideoName(camera))
  if (!file) throw createError({ statusCode: 404, statusMessage: 'Not found' })
  return sendVideo(event, file)
})

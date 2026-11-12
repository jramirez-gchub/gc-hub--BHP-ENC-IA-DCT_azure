import { requirePermission } from '~~/server/utils/authz'
import { cameraIdParamsSchema, ptzCommandSchema } from '../../../../../../shared/ola1'
import { audit, cameraInScope } from '../../../../../utils/ola1-mock'
import { applyCommand } from '../../../../../utils/ola1-ptz'

/** Moves the top camera. The system records every movement (VIS-04, SEG-04). */
export default defineEventHandler(async (event) => {
  const auth = requirePermission(event, 'ola1-cameras:ptz')
  const { id } = await getValidatedRouterParams(event, cameraIdParamsSchema.parse)
  const command = await readValidatedBody(event, ptzCommandSchema.parse)
  const { camera } = await cameraInScope(id, auth)
  applyCommand(camera, auth, command)
  audit(event, auth, `ptz_${command.action}`, { kind: 'camera', id })
  setResponseStatus(event, 204)
  return null
})

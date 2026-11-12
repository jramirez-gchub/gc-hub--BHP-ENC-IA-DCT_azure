import { requirePermission } from '~~/server/utils/authz'
import { cameraIdParamsSchema } from '../../../../../../shared/ola1'
import { audit, cameraInScope } from '../../../../../utils/ola1-mock'
import { releaseLock } from '../../../../../utils/ola1-ptz'

export default defineEventHandler(async (event) => {
  const auth = requirePermission(event, 'ola1-cameras:ptz')
  const { id } = await getValidatedRouterParams(event, cameraIdParamsSchema.parse)
  const { camera } = await cameraInScope(id, auth)
  const state = releaseLock(camera, auth)
  audit(event, auth, 'ptz_release', { kind: 'camera', id })
  return state
})

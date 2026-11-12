import { requirePermission } from '~~/server/utils/authz'
import { pointIdParamsSchema } from '../../../../../shared/ola1'
import { pointInScope } from '../../../../utils/ola1-mock'
import { pointDetail } from '../../../../utils/ola1-views'

export default defineEventHandler(async (event) => {
  const auth = requirePermission(event, 'ola1:read')
  const { id } = await getValidatedRouterParams(event, pointIdParamsSchema.parse)
  const { ds, detail } = await pointInScope(id, auth)
  return pointDetail(ds, detail)
})

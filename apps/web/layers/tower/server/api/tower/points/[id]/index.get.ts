import { noQuerySchema } from '#shared/http/query'
import { requirePermission } from '~~/server/utils/authz'
import { pointIdParamsSchema } from '../../../../../shared/tower'
import { pointInScope } from '../../../../utils/tower-data'
import { pointDetail } from '../../../../utils/tower-views'

export default defineEventHandler(async (event) => {
  const auth = requirePermission(event, 'tower:read')
  await getValidatedQuery(event, noQuerySchema.parse)
  const { id } = await getValidatedRouterParams(event, pointIdParamsSchema.parse)
  const { ds } = await pointInScope(id, auth, event)
  return pointDetail(ds, id)
})

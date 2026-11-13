import { noQuerySchema } from '#shared/http/query'
import { requirePermission } from '~~/server/utils/authz'
import { pointIdParamsSchema } from '../../../../../shared/ola1'
import { pointInScope } from '../../../../utils/ola1-data'
import { pointDetail } from '../../../../utils/ola1-views'

export default defineEventHandler(async (event) => {
  const auth = requirePermission(event, 'ola1:read')
  await getValidatedQuery(event, noQuerySchema.parse)
  const { id } = await getValidatedRouterParams(event, pointIdParamsSchema.parse)
  const { ds } = await pointInScope(id, auth, event)
  return pointDetail(ds, id)
})

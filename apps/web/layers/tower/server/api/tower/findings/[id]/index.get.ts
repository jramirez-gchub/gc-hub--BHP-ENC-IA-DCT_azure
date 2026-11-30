import { noQuerySchema } from '#shared/http/query'
import { requirePermission } from '~~/server/utils/authz'
import { findingIdParamsSchema } from '../../../../../shared/tower'
import { findingInScope } from '../../../../utils/tower-data'
import { findingDetail } from '../../../../utils/tower-views'

export default defineEventHandler(async (event) => {
  const auth = requirePermission(event, 'tower:read')
  await getValidatedQuery(event, noQuerySchema.parse)
  const { id } = await getValidatedRouterParams(event, findingIdParamsSchema.parse)
  const { ds, finding } = await findingInScope(id, auth, event)
  return findingDetail(ds, finding)
})

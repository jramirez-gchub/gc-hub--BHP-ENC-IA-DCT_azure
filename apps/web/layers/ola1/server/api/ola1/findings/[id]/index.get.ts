import { noQuerySchema } from '#shared/http/query'
import { requirePermission } from '~~/server/utils/authz'
import { findingIdParamsSchema } from '../../../../../shared/ola1'
import { findingInScope } from '../../../../utils/ola1-data'
import { findingDetail } from '../../../../utils/ola1-views'

export default defineEventHandler(async (event) => {
  const auth = requirePermission(event, 'ola1:read')
  await getValidatedQuery(event, noQuerySchema.parse)
  const { id } = await getValidatedRouterParams(event, findingIdParamsSchema.parse)
  const { ds, finding } = await findingInScope(id, auth, event)
  return findingDetail(ds, finding)
})

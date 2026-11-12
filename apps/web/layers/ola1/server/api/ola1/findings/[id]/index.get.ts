import { requirePermission } from '~~/server/utils/authz'
import { findingIdParamsSchema } from '../../../../../shared/ola1'
import { findingInScope } from '../../../../utils/ola1-mock'
import { findingDetail } from '../../../../utils/ola1-views'

export default defineEventHandler(async (event) => {
  const auth = requirePermission(event, 'ola1:read')
  const { id } = await getValidatedRouterParams(event, findingIdParamsSchema.parse)
  const { ds, finding } = await findingInScope(id, auth)
  return findingDetail(ds, finding)
})

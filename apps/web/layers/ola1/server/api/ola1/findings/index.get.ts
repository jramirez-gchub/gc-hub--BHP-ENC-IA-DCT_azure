import { requirePermission } from '~~/server/utils/authz'
import { findingsQuerySchema } from '../../../../shared/ola1'
import { ola1Dataset, pointScope } from '../../../utils/ola1-mock'
import { findingsPage } from '../../../utils/ola1-views'

export default defineEventHandler(async (event) => {
  const auth = requirePermission(event, 'ola1:read')
  const query = await getValidatedQuery(event, findingsQuerySchema.parse)
  const ds = await ola1Dataset()
  return findingsPage(ds, query, pointScope(ds, auth))
})

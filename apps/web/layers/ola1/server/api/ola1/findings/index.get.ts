import { requirePermission } from '~~/server/utils/authz'
import { findingsQuerySchema } from '../../../../shared/ola1'
import { ola1Data, pointScope } from '../../../utils/ola1-data'
import { findingsPage } from '../../../utils/ola1-views'

export default defineEventHandler(async (event) => {
  const auth = requirePermission(event, 'ola1:read')
  const query = await getValidatedQuery(event, findingsQuerySchema.parse)
  const ds = await ola1Data()
  return findingsPage(ds, query, pointScope(ds, auth))
})

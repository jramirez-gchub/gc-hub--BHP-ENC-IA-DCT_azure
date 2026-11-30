import { requirePermission } from '~~/server/utils/authz'
import { findingsQuerySchema } from '../../../../shared/tower'
import { towerData, pointScope } from '../../../utils/tower-data'
import { findingsPage } from '../../../utils/tower-views'

export default defineEventHandler(async (event) => {
  const auth = requirePermission(event, 'tower:read')
  const query = await getValidatedQuery(event, findingsQuerySchema.parse)
  const ds = await towerData()
  return findingsPage(ds, query, pointScope(ds, auth))
})

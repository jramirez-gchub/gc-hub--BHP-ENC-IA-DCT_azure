import { requirePermission } from '~~/server/utils/authz'
import { summaryQuerySchema } from '../../../shared/tower'
import { towerData, pointScope } from '../../utils/tower-data'
import { summary } from '../../utils/tower-views'

export default defineEventHandler(async (event) => {
  const auth = requirePermission(event, 'tower:read')
  const query = await getValidatedQuery(event, summaryQuerySchema.parse)
  const ds = await towerData()
  return summary(ds, query, pointScope(ds, auth))
})

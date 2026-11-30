import { requirePermission } from '~~/server/utils/authz'
import { pointsQuerySchema } from '../../../../shared/tower'
import { towerData, pointScope } from '../../../utils/tower-data'
import { pointsList } from '../../../utils/tower-views'

export default defineEventHandler(async (event) => {
  const auth = requirePermission(event, 'tower:read')
  await getValidatedQuery(event, pointsQuerySchema.parse)
  const ds = await towerData()
  return pointsList(ds, pointScope(ds, auth))
})

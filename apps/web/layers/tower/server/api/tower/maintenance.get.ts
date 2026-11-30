import { noQuerySchema } from '#shared/http/query'
import { requirePermission } from '~~/server/utils/authz'
import type { MaintenanceResponse } from '../../../shared/tower'
import { inScope } from '../../../shared/tower-compute'
import { envelope, towerData, pointScope } from '../../utils/tower-data'

export default defineEventHandler(async (event): Promise<MaintenanceResponse> => {
  const auth = requirePermission(event, 'tower:read')
  await getValidatedQuery(event, noQuerySchema.parse)
  const ds = await towerData()
  const scope = pointScope(ds, auth)
  return { ...envelope(ds), items: ds.maintenance.filter(m => inScope(scope, m.pointId)) }
})

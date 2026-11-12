import { requirePermission } from '~~/server/utils/authz'
import type { MaintenanceResponse } from '../../../shared/ola1'
import { inScope } from '../../../shared/ola1-compute'
import { envelope, ola1Dataset, pointScope } from '../../utils/ola1-mock'

export default defineEventHandler(async (event): Promise<MaintenanceResponse> => {
  const auth = requirePermission(event, 'ola1:read')
  const ds = await ola1Dataset()
  const scope = pointScope(ds, auth)
  return { ...envelope(ds), items: ds.maintenance.filter(m => inScope(scope, m.pointId)) }
})

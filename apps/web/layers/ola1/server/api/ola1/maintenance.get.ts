import { noQuerySchema } from '#shared/http/query'
import { requirePermission } from '~~/server/utils/authz'
import type { MaintenanceResponse } from '../../../shared/ola1'
import { inScope } from '../../../shared/ola1-compute'
import { envelope, ola1Data, pointScope } from '../../utils/ola1-data'

export default defineEventHandler(async (event): Promise<MaintenanceResponse> => {
  const auth = requirePermission(event, 'ola1:read')
  await getValidatedQuery(event, noQuerySchema.parse)
  const ds = await ola1Data()
  const scope = pointScope(ds, auth)
  return { ...envelope(ds), items: ds.maintenance.filter(m => inScope(scope, m.pointId)) }
})

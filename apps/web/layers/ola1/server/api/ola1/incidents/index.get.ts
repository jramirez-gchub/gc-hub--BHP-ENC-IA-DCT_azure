import { requirePermission } from '~~/server/utils/authz'
import type { IncidentsResponse } from '../../../../shared/ola1'
import { inScope } from '../../../../shared/ola1-compute'
import { envelope, ola1Data, pointScope } from '../../../utils/ola1-data'
import { allIncidents } from '../../../utils/ola1-views'

export default defineEventHandler(async (event): Promise<IncidentsResponse> => {
  const auth = requirePermission(event, 'ola1:read')
  const ds = await ola1Data()
  const scope = pointScope(ds, auth)
  const items = allIncidents(ds).filter(i => inScope(scope, i.pointId))
  return { ...envelope(ds), items, total: items.length, page: 1, pageSize: items.length }
})

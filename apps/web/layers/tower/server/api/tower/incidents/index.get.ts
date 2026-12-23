import { pageQuerySchema } from '#shared/http/query'
import { requirePermission } from '~~/server/utils/authz'
import type { IncidentsResponse } from '../../../../shared/tower'
import { inScope } from '../../../../shared/tower-compute'
import { envelope, towerData, pointScope } from '../../../utils/tower-data'
import { allIncidents } from '../../../utils/tower-views'

/** Incidents of the points of the scope, newest first. `pageSize` is at most 100 (default 100). */
export default defineEventHandler(async (event): Promise<IncidentsResponse> => {
  const auth = requirePermission(event, 'tower:read')
  const { page, pageSize } = await getValidatedQuery(event, pageQuerySchema.parse)
  const ds = await towerData()
  const scope = pointScope(ds, auth)
  const all = allIncidents(ds).filter(i => inScope(scope, i.pointId))
  const start = (page - 1) * pageSize
  return { ...envelope(ds), items: all.slice(start, start + pageSize), total: all.length, page, pageSize }
})

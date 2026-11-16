import { pageQuerySchema } from '#shared/http/query'
import { requirePermission } from '~~/server/utils/authz'
import type { IncidentsResponse } from '../../../../shared/ola1'
import { inScope } from '../../../../shared/ola1-compute'
import { envelope, ola1Data, pointScope } from '../../../utils/ola1-data'
import { allIncidents } from '../../../utils/ola1-views'

/** Incidents of the points of the scope, newest first. `pageSize` is at most 100 (default 100). */
export default defineEventHandler(async (event): Promise<IncidentsResponse> => {
  const auth = requirePermission(event, 'ola1:read')
  const { page, pageSize } = await getValidatedQuery(event, pageQuerySchema.parse)
  const ds = await ola1Data()
  const scope = pointScope(ds, auth)
  const all = allIncidents(ds).filter(i => inScope(scope, i.pointId))
  const start = (page - 1) * pageSize
  return { ...envelope(ds), items: all.slice(start, start + pageSize), total: all.length, page, pageSize }
})

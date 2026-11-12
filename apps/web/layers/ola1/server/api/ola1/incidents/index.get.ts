import { requirePermission } from '~~/server/utils/authz'
import type { IncidentsResponse } from '../../../../shared/ola1'
import { inScope } from '../../../../shared/ola1-compute'
import { envelope, ola1Dataset, ola1State, pointScope } from '../../../utils/ola1-mock'

export default defineEventHandler(async (event): Promise<IncidentsResponse> => {
  const auth = requirePermission(event, 'ola1:read')
  const ds = await ola1Dataset()
  const scope = pointScope(ds, auth)
  const items = [...ola1State().incidents, ...ds.incidents.slice().reverse()].filter(i => inScope(scope, i.pointId))
  return { ...envelope(ds), items, total: items.length, page: 1, pageSize: items.length }
})

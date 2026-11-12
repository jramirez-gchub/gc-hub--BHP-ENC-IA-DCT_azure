import { requirePermission } from '~~/server/utils/authz'
import { kpisQuerySchema } from '../../../../shared/ola1-kpis'
import { kpis } from '../../../utils/ola1-kpis'
import { ola1Dataset, pointScope } from '../../../utils/ola1-mock'

/** Contract KPI of one month against their targets (P7). Without `month`: the newest month. */
export default defineEventHandler(async (event) => {
  const auth = requirePermission(event, 'ola1:read')
  const { month } = await getValidatedQuery(event, kpisQuerySchema.parse)
  const ds = await ola1Dataset()
  const base = ds.api.kpis.get(month ?? [...ds.api.kpis.keys()].sort().at(-1) ?? '')
  // The contract KPI are aggregates of every point. A user with a partial scope gets 404 (05_roles_permisos.md §3.3).
  if (!base || pointScope(ds, auth) !== 'all') throw createError({ statusCode: 404, statusMessage: 'Not found' })
  return kpis(ds, base, pointScope(ds, auth))
})

import { requirePermission } from '~~/server/utils/authz'
import { kpisQuerySchema } from '../../../../shared/ola1-kpis'
import { kpis, monthsWithData } from '../../../utils/ola1-kpis'
import { logScopeDenied, ola1Data, pointScope } from '../../../utils/ola1-data'

/** Contract KPI of one month against their targets (P7), computed from the store. Without `month`: the newest month. */
export default defineEventHandler(async (event) => {
  const auth = requirePermission(event, 'ola1:read')
  const { month } = await getValidatedQuery(event, kpisQuerySchema.parse)
  const ds = await ola1Data()
  const months = monthsWithData(ds)
  const selected = month ?? months[0]
  // The contract KPI are aggregates of every point. A user with a partial scope gets 404 (05_roles_permisos.md §3.3).
  if (!selected || !months.includes(selected)) throw createError({ statusCode: 404, statusMessage: 'Not found' })
  if (pointScope(ds, auth) !== 'all') {
    logScopeDenied(event, auth, 'full_scope')
    throw createError({ statusCode: 404, statusMessage: 'Not found' })
  }
  return kpis(ds, selected)
})

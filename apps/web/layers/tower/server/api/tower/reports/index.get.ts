import { requirePermission } from '~~/server/utils/authz'
import { reportsQuerySchema } from '../../../../shared/tower-reports'
import { towerData, pointScope } from '../../../utils/tower-data'
import { reportsPage } from '../../../utils/tower-reports'

/** Generated reports with their delivery state and KPI-05 (P8-1, P8-2). */
export default defineEventHandler(async (event) => {
  const auth = requirePermission(event, 'tower-reports:read')
  const query = await getValidatedQuery(event, reportsQuerySchema.parse)
  const ds = await towerData()
  return reportsPage(ds, query, pointScope(ds, auth))
})

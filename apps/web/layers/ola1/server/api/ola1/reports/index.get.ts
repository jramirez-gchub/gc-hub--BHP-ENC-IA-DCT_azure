import { requirePermission } from '~~/server/utils/authz'
import { reportsQuerySchema } from '../../../../shared/ola1-reports'
import { ola1Data, pointScope } from '../../../utils/ola1-data'
import { reportsPage } from '../../../utils/ola1-reports'

/** Generated reports with their delivery state and KPI-05 (P8-1, P8-2). */
export default defineEventHandler(async (event) => {
  const auth = requirePermission(event, 'ola1-reports:read')
  const query = await getValidatedQuery(event, reportsQuerySchema.parse)
  const ds = await ola1Data()
  return reportsPage(ds, query, pointScope(ds, auth))
})

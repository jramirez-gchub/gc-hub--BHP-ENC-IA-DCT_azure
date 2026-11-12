import { requirePermission } from '~~/server/utils/authz'
import { reportIdParamsSchema } from '../../../../../shared/ola1-reports'
import { audit, ola1Dataset, pointScope } from '../../../../utils/ola1-mock'
import { allReports, hasFullAccess, reportDetail } from '../../../../utils/ola1-reports'

/** Preview of one report (P8-3). A report is a global document: a user without every point gets 404. */
export default defineEventHandler(async (event) => {
  const auth = requirePermission(event, 'ola1-reports:read')
  const { id } = await getValidatedRouterParams(event, reportIdParamsSchema.parse)
  const ds = await ola1Dataset()
  const report = hasFullAccess(pointScope(ds, auth)) ? allReports(ds).find(r => r.id === id) : undefined
  if (!report) throw createError({ statusCode: 404, statusMessage: 'Not found' })
  audit(event, auth, 'report_view', { kind: 'report', id: report.id })
  return reportDetail(ds, report)
})

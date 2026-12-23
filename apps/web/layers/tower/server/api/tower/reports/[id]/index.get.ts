import { noQuerySchema } from '#shared/http/query'
import { requirePermission } from '~~/server/utils/authz'
import { reportIdParamsSchema } from '../../../../../shared/tower-reports'
import { audit, auditDenied, logScopeDenied, towerData, pointScope } from '../../../../utils/tower-data'
import { allReports, hasFullAccess, reportDetail } from '../../../../utils/tower-reports'

/** Preview of one report (P8-3). A report is a global document: a user without every point gets 404. */
export default defineEventHandler(async (event) => {
  const auth = requirePermission(event, 'tower-reports:read')
  await getValidatedQuery(event, noQuerySchema.parse)
  const { id } = await getValidatedRouterParams(event, reportIdParamsSchema.parse)
  const ds = await towerData()
  const full = hasFullAccess(pointScope(ds, auth))
  const report = full ? allReports(ds).find(r => r.id === id) : undefined
  // A preview refused by the point scope leaves a security event and an audit entry, like a refused download. The
  // security event comes first, and the 404 does not depend on the commit of the audit entry.
  if (!full) {
    logScopeDenied(event, auth, 'full_scope')
    await auditDenied(event, auth, 'report_view', { kind: 'report', id })
  }
  if (!report) throw createError({ statusCode: 404, statusMessage: 'Not found' })
  await audit(event, auth, 'report_view', { kind: 'report', id: report.id })
  return reportDetail(ds, report)
})

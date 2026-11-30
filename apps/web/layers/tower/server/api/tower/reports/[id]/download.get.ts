import { requirePermission } from '~~/server/utils/authz'
import { reportDownloadQuerySchema, reportIdParamsSchema } from '../../../../../shared/tower-reports'
import { audit, auditDenied, logScopeDenied, towerData, pointScope } from '../../../../utils/tower-data'
import { reportContent } from '../../../../utils/tower-report-content'
import { reportPdf } from '../../../../utils/tower-report-pdf'
import { reportXlsx } from '../../../../utils/tower-report-xlsx'
import { allReports, DOWNLOAD_LIMIT_REASON, DOWNLOADS_PER_MINUTE, hasFullAccess, takeReportDownload } from '../../../../utils/tower-reports'

/**
 * Download of one report (P8-2): a branded PDF or a real XLSX, both from the same content model as the preview
 * (ADR 0022). A report covers every point, so a user without every point gets 404. Every download writes an audit
 * entry (DAT-11), a refused one too. The server builds the file on each download: at most `DOWNLOADS_PER_MINUTE` per
 * user and minute, then 429 with `Retry-After` and a reason in Spanish (no audit entry: no file was built).
 */
export default defineEventHandler(async (event) => {
  const auth = requirePermission(event, 'tower-reports:read')
  const { id } = await getValidatedRouterParams(event, reportIdParamsSchema.parse)
  const { format } = await getValidatedQuery(event, reportDownloadQuerySchema.parse)
  const ds = await towerData()
  const full = hasFullAccess(pointScope(ds, auth))
  const report = full ? allReports(ds).find(r => r.id === id) : undefined
  // A download refused by the point scope leaves a security event and an audit entry. The security event comes first,
  // and the 404 does not depend on the commit of the audit entry.
  if (!full) {
    logScopeDenied(event, auth, 'full_scope')
    await auditDenied(event, auth, 'report_download', { kind: 'report', id }, format)
  }
  if (!report || !report.generatedAt || !report.formats.includes(format) || format === 'mp4') {
    throw createError({ statusCode: 404, statusMessage: 'Not found' })
  }
  const retryAfter = takeReportDownload(auth.user.sub, ds.now)
  if (retryAfter !== null) {
    setResponseHeader(event, 'Retry-After', retryAfter)
    throw createError({ statusCode: 429, statusMessage: 'Too many downloads', data: { reason: DOWNLOAD_LIMIT_REASON, limitPerMinute: DOWNLOADS_PER_MINUTE } })
  }
  const content = reportContent(ds, report)
  const file = format === 'pdf' ? reportPdf(content) : reportXlsx(content)
  await audit(event, auth, 'report_download', { kind: 'report', id: report.id }, format)
  setResponseHeaders(event, {
    'Content-Type': format === 'pdf' ? 'application/pdf' : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    // The id matches REPORT_ID ([A-Z0-9-]): safe in the header.
    'Content-Disposition': `attachment; filename="${report.id}.${format}"`,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  })
  return file
})

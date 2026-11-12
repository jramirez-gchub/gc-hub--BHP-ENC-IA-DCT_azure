import { requirePermission } from '~~/server/utils/authz'
import { DELIVERY_LABELS, reportDownloadQuerySchema, reportIdParamsSchema } from '../../../../../shared/ola1-reports'
import { toCsv } from '../../../../utils/ola1-csv'
import { audit, ola1Dataset, pointScope } from '../../../../utils/ola1-mock'
import { simplePdf } from '../../../../utils/ola1-pdf'
import { allReports, hasFullAccess, reportDetail } from '../../../../utils/ola1-reports'

/**
 * Download of one report (P8-2). Every download writes an audit entry (DAT-11).
 * Mock mode: the PDF is a one-page summary and the XLSX format is sent as CSV (no spreadsheet library).
 */
export default defineEventHandler(async (event) => {
  const auth = requirePermission(event, 'ola1-reports:read')
  const { id } = await getValidatedRouterParams(event, reportIdParamsSchema.parse)
  const { format } = await getValidatedQuery(event, reportDownloadQuerySchema.parse)
  const ds = await ola1Dataset()
  const full = hasFullAccess(pointScope(ds, auth))
  const report = full ? allReports(ds).find(r => r.id === id) : undefined
  // A download refused by the point scope leaves an audit entry too.
  if (!full) audit(event, auth, 'report_download', { kind: 'report', id }, format, 'denied')
  if (!report || !report.generatedAt || !report.formats.includes(format) || format === 'mp4') {
    throw createError({ statusCode: 404, statusMessage: 'Not found' })
  }
  const detail = reportDetail(ds, report)
  audit(event, auth, 'report_download', { kind: 'report', id: report.id }, format)
  const summary = report.summary
  if (format === 'pdf') {
    setResponseHeaders(event, {
      'Content-Type': 'application/pdf',
      'Content-Disposition': `attachment; filename="${report.id}.pdf"`,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    })
    return simplePdf([
      report.label,
      'DATOS SIMULADOS. No representan datos reales.',
      `Entrega: ${DELIVERY_LABELS[report.delivery]}. Generado: ${report.generatedAt}`,
      ...(report.periodFrom ? [`Periodo: ${report.periodFrom} a ${report.periodTo}`] : []),
      ...(summary ? [`Criticos: ${summary.critical}. No criticos: ${summary.nonCritical}. Cumplimiento EPP: ${summary.complianceRate} %`] : []),
      '',
      ...detail.sections.map((s, i) => `${i + 1}. ${s.title}: ${s.text}`),
      '',
      'Imagenes anonimizadas en el origen. Uso preventivo. No disciplinario.',
    ])
  }
  setResponseHeaders(event, {
    'Content-Type': 'text/csv; charset=utf-8',
    'Content-Disposition': `attachment; filename="${report.id}.csv"`,
    'Cache-Control': 'no-store',
  })
  return toCsv([
    ['reporte', 'tipo', 'periodo_desde', 'periodo_hasta', 'generado', 'entrega', 'criticos', 'no_criticos', 'cumplimiento_pct'],
    [report.id, report.type, report.periodFrom, report.periodTo, report.generatedAt, DELIVERY_LABELS[report.delivery], summary?.critical, summary?.nonCritical, summary?.complianceRate],
    [],
    ['seccion', 'contenido'],
    ...detail.sections.map(s => [s.title, s.text]),
  ])
})

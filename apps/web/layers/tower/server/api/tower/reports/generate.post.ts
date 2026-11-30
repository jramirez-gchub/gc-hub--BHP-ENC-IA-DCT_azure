import { noQuerySchema } from '#shared/http/query'
import { requirePermission } from '~~/server/utils/authz'
import { REPORT_TYPE_LABELS, reportGenerateSchema } from '../../../../shared/tower-reports'
import { auditChange, towerData, requireFullScope, requireFullScopeNow } from '../../../utils/tower-data'
import { onDemandPeriod, requestReport, schedules } from '../../../utils/tower-reports'

/** "Generar ahora" (P8-4): creates a job for an on-demand report. Types still to be defined answer 409. */
export default defineEventHandler(async (event) => {
  const auth = requirePermission(event, 'tower-reports:schedule')
  await getValidatedQuery(event, noQuerySchema.parse)
  const { type } = await readValidatedBody(event, reportGenerateSchema.parse)
  const ds = await towerData()
  requireFullScope(ds, auth, event)
  if (schedules().find(s => s.type === type)?.tbdId) throw createError({ statusCode: 409, statusMessage: 'Report type not defined yet' })
  // Persist then apply: the report and its audit entry commit together.
  const report = await requestReport(type, `${REPORT_TYPE_LABELS[type]} · generado a pedido`, onDemandPeriod(type, ds.now), {
    audit: requested => auditChange(event, auth, 'report_generate', { kind: 'report', id: requested.id }),
    recheck: () => requireFullScopeNow(ds, auth, event),
  })
  if (!report) throw createError({ statusCode: 409, statusMessage: 'Too many on-demand reports' })
  setResponseStatus(event, 202)
  return { jobId: `JOB-${report.id}`, reportId: report.id }
})

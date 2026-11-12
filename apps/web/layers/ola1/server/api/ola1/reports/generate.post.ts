import { requirePermission } from '~~/server/utils/authz'
import { REPORT_TYPE_LABELS, reportGenerateSchema } from '../../../../shared/ola1-reports'
import { audit, ola1Dataset, requireFullScope } from '../../../utils/ola1-mock'
import { requestReport, schedules } from '../../../utils/ola1-reports'

/** "Generar ahora" (P8-4): creates a job for an on-demand report. Types still to be defined answer 409. */
export default defineEventHandler(async (event) => {
  const auth = requirePermission(event, 'ola1-reports:schedule')
  const { type } = await readValidatedBody(event, reportGenerateSchema.parse)
  const ds = await ola1Dataset()
  requireFullScope(ds, auth)
  if (schedules(ds).find(s => s.type === type)?.tbdId) throw createError({ statusCode: 409, statusMessage: 'Report type not defined yet' })
  const report = requestReport(type, `${REPORT_TYPE_LABELS[type]} · generado a pedido`)
  if (!report) throw createError({ statusCode: 409, statusMessage: 'Too many on-demand reports' })
  audit(event, auth, 'report_generate', { kind: 'report', id: report.id })
  setResponseStatus(event, 202)
  return { jobId: `JOB-${report.id}`, reportId: report.id }
})

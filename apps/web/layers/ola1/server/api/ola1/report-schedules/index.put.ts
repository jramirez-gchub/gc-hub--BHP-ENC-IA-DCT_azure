import { requirePermission } from '~~/server/utils/authz'
import type { SchedulesResponse } from '../../../../shared/ola1-reports'
import { scheduleUpdateSchema } from '../../../../shared/ola1-reports'
import { audit, envelope, ola1Data, requireFullScope } from '../../../utils/ola1-data'
import { editableSchedules } from '../../../utils/ola1-reports'

/**
 * Saves the schedule of one report type (P8-4). It applies from the next cycle.
 * Recipients are profiles of a closed list, never person names. The change writes an audit entry.
 */
export default defineEventHandler(async (event): Promise<SchedulesResponse> => {
  const auth = requirePermission(event, 'ola1-reports:schedule')
  const body = await readValidatedBody(event, scheduleUpdateSchema.parse)
  const ds = await ola1Data()
  requireFullScope(ds, auth)
  const items = editableSchedules()
  const current = items.find(s => s.type === body.type)
  if (!current) throw createError({ statusCode: 404, statusMessage: 'Not found' })
  if (current.tbdId) throw createError({ statusCode: 409, statusMessage: 'Report type not defined yet' })
  Object.assign(current, { time: body.time, language: body.language, recipients: body.recipients, publishToSharePoint: body.publishToSharePoint, active: body.active })
  audit(event, auth, 'report_schedule_update', { kind: 'report_schedule', id: body.type })
  return { ...envelope(ds), items }
})

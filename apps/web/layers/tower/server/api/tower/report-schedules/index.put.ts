import { noQuerySchema } from '#shared/http/query'
import { requirePermission } from '~~/server/utils/authz'
import type { SchedulesResponse } from '../../../../shared/tower-reports'
import { scheduleUpdateSchema } from '../../../../shared/tower-reports'
import { auditChange, envelope, towerData, requireFullScope, requireFullScopeNow } from '../../../utils/tower-data'
import { saveSchedule, schedules } from '../../../utils/tower-reports'

/**
 * Saves the schedule of one report type (P8-4). It applies from the next cycle: the reports of periods that started
 * before the change keep the schedule they were generated with.
 * Recipients are profiles of a closed list, never person names. The change writes an audit entry.
 */
export default defineEventHandler(async (event): Promise<SchedulesResponse> => {
  const auth = requirePermission(event, 'tower-reports:schedule')
  await getValidatedQuery(event, noQuerySchema.parse)
  const body = await readValidatedBody(event, scheduleUpdateSchema.parse)
  const ds = await towerData()
  requireFullScope(ds, auth, event)
  const current = schedules().find(s => s.type === body.type)
  if (!current) throw createError({ statusCode: 404, statusMessage: 'Not found' })
  if (current.tbdId) throw createError({ statusCode: 409, statusMessage: 'Report type not defined yet' })
  // Persist then apply: the schedule and its audit entry commit together. The full scope is checked again in the queue.
  const saved = await saveSchedule(ds, body, ds.now, {
    audit: () => auditChange(event, auth, 'report_schedule_update', { kind: 'report_schedule', id: body.type }),
    recheck: () => requireFullScopeNow(ds, auth, event),
  })
  if (!saved) throw createError({ statusCode: 409, statusMessage: 'Too many schedule changes' })
  return { ...envelope(ds), items: schedules() }
})

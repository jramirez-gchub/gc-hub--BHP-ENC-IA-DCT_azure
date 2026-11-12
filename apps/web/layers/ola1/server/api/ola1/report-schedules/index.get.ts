import { requirePermission } from '~~/server/utils/authz'
import type { SchedulesResponse } from '../../../../shared/ola1-reports'
import { envelope, ola1Dataset } from '../../../utils/ola1-mock'
import { schedules } from '../../../utils/ola1-reports'

/** Schedule of each report type (P8-4). */
export default defineEventHandler(async (event): Promise<SchedulesResponse> => {
  requirePermission(event, 'ola1-reports:read')
  const ds = await ola1Dataset()
  return { ...envelope(ds), items: schedules(ds) }
})

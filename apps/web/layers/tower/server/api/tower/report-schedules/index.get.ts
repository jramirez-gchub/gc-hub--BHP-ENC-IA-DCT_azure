import { noQuerySchema } from '#shared/http/query'
import { requirePermission } from '~~/server/utils/authz'
import type { SchedulesResponse } from '../../../../shared/tower-reports'
import { envelope, towerData } from '../../../utils/tower-data'
import { schedules } from '../../../utils/tower-reports'

/** Schedule of each report type (P8-4). */
export default defineEventHandler(async (event): Promise<SchedulesResponse> => {
  requirePermission(event, 'tower-reports:read')
  await getValidatedQuery(event, noQuerySchema.parse)
  const ds = await towerData()
  return { ...envelope(ds), items: schedules() }
})

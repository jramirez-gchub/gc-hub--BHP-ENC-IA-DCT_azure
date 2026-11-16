import { noQuerySchema } from '#shared/http/query'
import { requirePermission } from '~~/server/utils/authz'
import type { SchedulesResponse } from '../../../../shared/ola1-reports'
import { envelope, ola1Data } from '../../../utils/ola1-data'
import { schedules } from '../../../utils/ola1-reports'

/** Schedule of each report type (P8-4). */
export default defineEventHandler(async (event): Promise<SchedulesResponse> => {
  requirePermission(event, 'ola1-reports:read')
  await getValidatedQuery(event, noQuerySchema.parse)
  const ds = await ola1Data()
  return { ...envelope(ds), items: schedules() }
})

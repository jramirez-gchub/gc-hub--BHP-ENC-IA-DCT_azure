import { requirePermission } from '~~/server/utils/authz'
import type { TelemetryResponse } from '../../../../../shared/ola1'
import { pointIdParamsSchema, telemetryQuerySchema } from '../../../../../shared/ola1'
import { liveSamples } from '../../../../edge/live'
import { envelope, pointInScope } from '../../../../utils/ola1-mock'

/** 5-minute samples. `noData` marks a gap: the chart draws a hole and does not interpolate. */
export default defineEventHandler(async (event): Promise<TelemetryResponse> => {
  const auth = requirePermission(event, 'ola1:read')
  const { id } = await getValidatedRouterParams(event, pointIdParamsSchema.parse)
  const { hours } = await getValidatedQuery(event, telemetryQuerySchema.parse)
  const { ds } = await pointInScope(id, auth)
  const telemetry = ds.api.telemetry.get(id)
  if (!telemetry) throw createError({ statusCode: 404, statusMessage: 'Not found' })
  const from = ds.now - hours * 3_600_000
  return {
    ...telemetry,
    ...envelope(ds),
    from: new Date(from).toISOString(),
    // Sim mode: the samples of the live edge follow the fixture samples (same time base).
    samples: [...telemetry.samples, ...liveSamples(id)].filter(s => Date.parse(s.at) > from),
  }
})

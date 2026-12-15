import { requirePermission } from '~~/server/utils/authz'
import type { TelemetryResponse, TelemetrySample } from '../../../../../shared/tower'
import { pointIdParamsSchema, telemetryQuerySchema } from '../../../../../shared/tower'
import { envelope, pointInScope } from '../../../../utils/tower-data'

/** Limits of the P5 chart: temperature limit of the edge (TBD-11 proposal) and low battery. */
const LIMITS = { edgeTempMaxC: 70, batteryLowPct: 25 }
/** Interval of the samples: the seed has one every 5 min; the live edge sends one every 10 s (one per minute kept). */
const INTERVAL_MINUTES = 5

/**
 * Telemetry samples of the store: the last 24 h of the seed, then the live samples of the edge. A gap longer than
 * 3 intervals gets a `noData` sample: the chart draws a hole and does not interpolate.
 */
export default defineEventHandler(async (event): Promise<TelemetryResponse> => {
  const auth = requirePermission(event, 'tower:read')
  const { id } = await getValidatedRouterParams(event, pointIdParamsSchema.parse)
  const { hours } = await getValidatedQuery(event, telemetryQuerySchema.parse)
  const { ds } = await pointInScope(id, auth, event)
  const from = ds.now - hours * 3_600_000
  const samples: TelemetrySample[] = []
  for (const s of ds.samples.get(id) ?? []) {
    const at = Date.parse(s.at)
    if (at <= from || at > ds.now) continue
    const last = samples.at(-1)
    if (last && at - Date.parse(last.at) > 3 * INTERVAL_MINUTES * 60_000) {
      samples.push({ ...last, at: new Date(Date.parse(last.at) + INTERVAL_MINUTES * 60_000).toISOString(), noData: true, reason: 'Sin telemetría', batterySocPct: null, solarW: null, loadW: null, linkLatencyMs: null, edgeTempC: null, inferenceFps: null, linkTxKb: null, storageUsedPct: null, cpuPct: null, gpuPct: null, framesVideo: null, framesAnalyzed: null, inferenceMs: null })
    }
    samples.push(s)
  }
  return {
    ...envelope(ds),
    pointId: id,
    intervalMinutes: INTERVAL_MINUTES,
    from: new Date(from).toISOString(),
    to: new Date(ds.now).toISOString(),
    limits: LIMITS,
    samples,
  }
})

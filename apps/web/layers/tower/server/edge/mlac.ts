// MLAC on a live edge (contract 2.2, ADR 0037): the automatic calibration of the panoramic camera and the PTZ.
// It takes minutes on the edge. A command only starts it, reads its state or cancels it.
import type { MlacState } from '../../shared/tower'
import { failedMlacRequirements, mlacStateSchema } from '../../shared/tower'
import { requireEdgeCloud } from './cloud'
import type { CommandIssuer } from './commands'
import { commandHttpError } from './commands'
import { edgeLog } from './live'

/** The edge asks its bench with a deadline of 10 s. The app waits a little longer. */
export const MLAC_TIMEOUT_MS = 15_000

/** Failing requirements per camera, to log each change once: the page asks every few seconds. */
const lastFailed = new Map<string, string>()

function logRequirements(cameraId: string, state: MlacState): void {
  const failed = failedMlacRequirements(state).join(',')
  if (failed === (lastFailed.get(cameraId) ?? '')) return
  lastFailed.set(cameraId, failed)
  if (failed) edgeLog('mlac_requirements_failed', { cameraId, failed })
}

/** A status of the edge serves every page for this long. Each one costs the edge 3 requests to its bench. */
export const MLAC_STATUS_CACHE_MS = 4_000

interface CachedStatus { until: number, state: Promise<MlacState> }
/** Per edge link: a new link starts empty. */
const statusCache = new WeakMap<object, Map<string, CachedStatus>>()

/**
 * Sends one `mlac` command. A `status` joins the one that is already waiting, or reuses the last one for
 * `MLAC_STATUS_CACHE_MS` (an error too). `fresh` asks the edge again. `start` and `cancel` drop the cached state.
 */
export function mlacOnEdge(cameraId: string, action: 'start' | 'status' | 'cancel', issuer: CommandIssuer, fresh = false): Promise<MlacState> {
  const link = requireEdgeCloud()
  const cache = statusCache.get(link) ?? new Map<string, CachedStatus>()
  statusCache.set(link, cache)
  if (action !== 'status' || fresh) {
    cache.delete(cameraId)
    return sendMlac(cameraId, action, issuer).finally(() => cache.delete(cameraId))
  }
  const cached = cache.get(cameraId)
  if (cached && Date.now() < cached.until) return cached.state
  const entry: CachedStatus = { until: Number.POSITIVE_INFINITY, state: sendMlac(cameraId, 'status', issuer) }
  cache.set(cameraId, entry)
  const settled = () => { entry.until = Date.now() + MLAC_STATUS_CACHE_MS }
  entry.state.then(settled, settled)
  return entry.state
}

async function sendMlac(cameraId: string, action: 'start' | 'status' | 'cancel', issuer: CommandIssuer): Promise<MlacState> {
  const cloud = requireEdgeCloud()
  const result = await cloud.commander.send(cameraId.slice(0, 4), 'mlac', { cameraId, action }, issuer, null, MLAC_TIMEOUT_MS)
  if (!result.ok) {
    if ('errorCode' in result && result.errorCode === 'busy') {
      throw createError({ statusCode: 409, statusMessage: 'Calibration not available', data: { reason: 'El borde no puede calibrar ahora. Revisa las 2 cámaras o espera la calibración en curso.' } })
    }
    throw commandHttpError(result)
  }
  const parsed = mlacStateSchema.safeParse(result.result)
  if (!parsed.success) throw createError({ statusCode: 502, statusMessage: 'Edge refused the command', data: { reason: 'El borde respondió un estado inválido.' } })
  logRequirements(cameraId, parsed.data)
  return parsed.data
}

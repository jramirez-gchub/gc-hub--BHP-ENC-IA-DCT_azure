/**
 * Static camera registry of the edge: contract camera id -> ONVIF device service URL.
 * WS-Discovery (UDP multicast 3702) does not cross Docker bridge networks, and the real edge uses a fixed
 * list after commissioning (docs/simulador/02, interface I1). So the edge reads a list, not a probe.
 * Format of `SIM_EDGE_CAMERAS`: `P-01-PTZ-1=http://host:8720/onvif/p01-ptz1/device_service,P-01-PAN-1=...`
 */
import { cameraIdSchema, pointIdOfCamera } from '@gchub/edge-contract'

export interface CameraEndpoint {
  /** Contract camera id, for example P-01-PTZ-1. */
  cameraId: string
  /** ONVIF device service URL, http without credentials. */
  url: string
}

/** Same limit as `state.cameras` of the contract. */
export const MAX_EDGE_CAMERAS = 8
const URL_PATTERN = /^http:\/\/[A-Za-z0-9.-]{1,253}(?::\d{1,5})?\/[A-Za-z0-9._~/-]{1,200}$/

export class RegistryError extends Error {
  override name = 'RegistryError'
}

/** Parses and validates the list. Throws `RegistryError` without echoing the input. */
export function parseCameraRegistry(text: string, pointId: string): CameraEndpoint[] {
  const entries = text.split(',').map(s => s.trim()).filter(s => s.length > 0)
  if (entries.length === 0 || entries.length > MAX_EDGE_CAMERAS) throw new RegistryError(`the registry needs 1 to ${MAX_EDGE_CAMERAS} cameras`)
  const seen = new Set<string>()
  return entries.map((entry, index) => {
    const eq = entry.indexOf('=')
    const cameraId = entry.slice(0, eq)
    const url = entry.slice(eq + 1)
    if (eq <= 0 || !cameraIdSchema.safeParse(cameraId).success || pointIdOfCamera(cameraId) !== pointId) {
      throw new RegistryError(`entry ${index + 1}: invalid camera id or camera of another point`)
    }
    if (!URL_PATTERN.test(url)) throw new RegistryError(`entry ${index + 1}: invalid URL (http, no credentials, no query)`)
    if (seen.has(cameraId)) throw new RegistryError(`entry ${index + 1}: duplicate camera id`)
    seen.add(cameraId)
    return { cameraId, url }
  })
}

/**
 * Registry of a whole site: entries of several points, each group checked with `parseCameraRegistry` (at most
 * 8 cameras per point). Throws `RegistryError` without echoing the input.
 */
export function parseSiteRegistry(text: string): CameraEndpoint[] {
  const groups = new Map<string, string[]>()
  for (const entry of text.split(',').map(s => s.trim()).filter(s => s.length > 0)) {
    const cameraId = entry.slice(0, Math.max(0, entry.indexOf('=')))
    const pointId = cameraIdSchema.safeParse(cameraId).success ? pointIdOfCamera(cameraId) : null
    if (pointId === null) throw new RegistryError('invalid camera id')
    groups.set(pointId, [...(groups.get(pointId) ?? []), entry])
  }
  if (groups.size === 0) throw new RegistryError('the registry needs 1 or more cameras')
  return [...groups].flatMap(([pointId, entries]) => parseCameraRegistry(entries.join(','), pointId))
}

/** Default: the cameras of the scenario that have a contract id, on the simulated devices of this process. */
export function defaultCameraRegistry(cameras: readonly { simId: string, cameraId: string }[], baseUrl: string): CameraEndpoint[] {
  return cameras.slice(0, MAX_EDGE_CAMERAS).map(c => ({ cameraId: c.cameraId, url: `${baseUrl}/onvif/${c.simId}/device_service` }))
}

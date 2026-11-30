// The running link of the cloud to the edges (live ingestion): the command sender, the broker publish function and the
// HTTP client of the media relay. `startEdgeIngestion` sets it; the handlers read it. Null when the sim mode is off.
import type { EdgeCommander } from './commands'
import type { EdgeConfig } from './config'
import { edgeModeActive } from './config'
import { towerStore } from '../store/store'
import type { PublishOptions } from './mqtt'

/** HTTP client of the relay. Tests inject a fake relay. Only URLs built from `relayWhepUrl` reach it. */
export type RelayFetch = (url: string, init: RequestInit) => Promise<Response>

export interface EdgeCloud {
  config: EdgeConfig
  commander: EdgeCommander
  publish: (topic: string, payload: string, options: PublishOptions) => Promise<void>
  connected: () => boolean
  relayFetch: RelayFetch
  /**
   * Signs a `cfg/release` event with the release key (ADR 0028) and gives the detached JWS. The key itself stays in the
   * closure of the runtime. Null when the key is missing: no release is sent.
   */
  signRelease: ((event: unknown) => string) | null
}

let current: EdgeCloud | null = null

export function edgeCloud(): EdgeCloud | null {
  return current
}

export function setEdgeCloud(cloud: EdgeCloud | null): void {
  current = cloud
}

/** True when the point reports from a live edge: its cameras use the edge path (commands, relay, snapshots). */
export function isEdgePoint(pointId: string): boolean {
  return current !== null && edgeModeActive() && towerStore().presence.get(pointId)?.live === true
}

/** The running link, or 503 when the live ingestion has no link (off, or no broker client yet). */
export function requireEdgeCloud(): EdgeCloud {
  if (!current) throw createError({ statusCode: 503, statusMessage: 'Edge link not available', data: { reason: 'Sin conexión con el borde.' } })
  return current
}

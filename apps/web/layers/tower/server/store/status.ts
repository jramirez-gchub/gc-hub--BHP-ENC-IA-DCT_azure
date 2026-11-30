// Status of a point (P1, P4, P5, SSE `point.status`) from the store: inventory, maintenance windows and presence.
import type { PointStatus } from '../../shared/tower'
import { edgeConfig, edgeModeActive } from '../edge/config'
import { derivePointStatus } from '../edge/map'
import type { TowerStore } from './store'

export interface PointStatusView { status: PointStatus, statusReason: string | null }

/**
 * Status rules, in order:
 * 1. The inventory says not activated, maintenance or relocating.
 * 2. An approved maintenance window is open now.
 * 3. No presence, a Will, an open link outage of the seed, or (with the live ingestion on) 2 heartbeat periods
 *    without a message: offline. Without the live ingestion there is no heartbeat: the history shows its own end state.
 * 4. A camera down or a component not ok: attention. Else operating.
 */
export function pointStatus(ds: TowerStore, pointId: string, nowMs: number): PointStatusView {
  const inv = ds.inventory.get(pointId)?.data
  if (!inv || inv.activation === 'not_activated' || !inv.activatedAt) return { status: 'not_activated', statusReason: null }
  if (inv.activation === 'maintenance') return { status: 'maintenance', statusReason: 'Mantención informada por el borde' }
  if (inv.activation === 'relocating') return { status: 'relocating', statusReason: 'Traslado informado por el borde' }
  const window = ds.maintenance.find(m => m.pointId === pointId && Date.parse(m.start) <= nowMs && nowMs < Date.parse(m.end))
  if (window) return { status: 'maintenance', statusReason: window.title }
  const p = ds.presence.get(pointId)
  if (!p) return { status: 'offline', statusReason: 'Sin señal del borde' }
  const live = edgeModeActive()
  const view = derivePointStatus(p, nowMs, live ? edgeConfig().heartbeatSeconds : Number.POSITIVE_INFINITY)
  if (view.status === 'offline' && !p.connected && p.openOutage && !p.live) return { status: 'offline', statusReason: p.openOutage.note || view.statusReason }
  return view
}

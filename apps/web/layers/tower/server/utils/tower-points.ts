// P4 and P5 (and the point rows of P1): every value comes from the store. `inventory` gives the point and its
// cameras; presence and health give the status; `telemetry` gives link, energy and edge; outages give the
// availability (KPI-11); snapshots give the last image. A value without a source is null ("Sin datos").
import type { InventoryCamera } from '@gchub/edge-contract'
import type { DatasetPoint, PointScope } from '../../shared/tower-compute'
import { availability, DAY, formatHourMinute, inScope, localDayStart, localParts } from '../../shared/tower-compute'
import type { CameraDetail, HealthRow, PointRow, PtzState } from '../../shared/tower'
import { LINK_TYPE_LABELS, LIVE_SESSION_SECONDS } from '../../shared/tower'
import { edgeConfig, edgeModeActive, relayConfigured } from '../edge/config'
import { liveCameraState } from '../edge/live'
import { isRealPoint } from '../store/real'
import { pointStatus } from '../store/status'
import type { TowerStore } from '../store/store'
import { towerState } from './tower-data'

const iso = (ms: number) => new Date(ms).toISOString()
/** A snapshot older than this is shown as old (it should come every 30 s, DIF-02). */
const SNAPSHOT_STALE_MS = 5 * 60_000

/** Local start of the month of `nowMs`. */
export function monthStartOf(nowMs: number): number {
  // The local date of now (America/Santiago), not the UTC date: late on the last day of a month, UTC is already in
  // the next month.
  const local = localParts(nowMs)
  return localDayStart(Date.UTC(local.year, local.month - 1, 1, 12))
}

/** Approved maintenance windows: they leave the committed time of KPI-11. */
export function excludedWindows(ds: TowerStore) {
  return ds.maintenance.filter(m => m.excludedFromAvailability)
}

/** Availability (KPI-11) of some points between two times, from the outages of the store. */
export function availabilityOf(ds: TowerStore, points: readonly DatasetPoint[], from: number, to: number): number | null {
  return availability(points, ds.outages, from, to, excludedWindows(ds))
}

/**
 * Points of the fleet visible to the user: the points of the scope only (05_roles_permisos.md §3). A point that is not
 * activated is visible only with a full scope: a partial scope lists only activated points (P9 accepts only those).
 */
export function visiblePoints(ds: TowerStore, scope: PointScope): DatasetPoint[] {
  return ds.points.filter(p => inScope(scope, p.id))
}

export function pointRow(ds: TowerStore, p: DatasetPoint): PointRow {
  const now = ds.now
  const { status, statusReason } = pointStatus(ds, p.id, now)
  const base: PointRow = { id: p.id, name: p.name, ...(p.front ? { front: p.front } : {}), activation: p.activation, status, statusReason, mapPosition: p.mapPosition }
  if (!ds.isActivated(p.id)) return base
  const inventory = ds.inventory.get(p.id)!.data
  const presence = ds.presence.get(p.id)
  const tel = ds.latestTelemetry.get(p.id)?.data
  const total = inventory.cameras.length
  const online = status === 'offline' ? 0 : inventory.cameras.filter(c => presence?.cameras.get(c.cameraId) !== false).length
  const shot = [...inventory.cameras].sort((a, b) => Number(b.role === 'panoramic') - Number(a.role === 'panoramic')).map(c => ({ c, s: ds.snapshots.get(c.cameraId) })).find(x => x.s)
  return {
    ...base,
    ...(p.activatedAt ? { activatedAt: p.activatedAt } : {}),
    cameras: { online, total },
    link: tel ? { type: tel.link.type, label: LINK_TYPE_LABELS[tel.link.type] ?? tel.link.type, latencyMs: status === 'offline' ? null : tel.link.latencyMs, txKb: tel.linkTxKb ?? null } : undefined,
    energy: tel ? { batterySocPct: tel.batteryPct, autonomyDays: null, solarW: tel.solarW, loadW: tel.loadW } : undefined,
    edge: {
      tempC: tel?.edgeTempC ?? null,
      inferenceFps: tel?.inferenceFps ?? null,
      softwareVersion: presence?.state?.softwareVersion ?? inventory.softwareVersion,
      modelVersion: presence?.state?.modelVersion ?? inventory.modelVersion,
      rulesVersion: presence?.state?.rulesVersion ?? inventory.rulesVersion,
      storageUsedPct: tel?.storageUsedPct ?? null,
      uptimeSec: tel?.uptimeSec ?? null,
    },
    ...(presence?.lastSignalMs ? { lastSignalAt: iso(presence.lastSignalMs) } : {}),
    queuedEvents: presence?.live ? presence.queuedEvents : tel?.queueLength ?? 0,
    availabilityMonthPct: availabilityOf(ds, [p], monthStartOf(now), now),
    ...(shot?.s
      ? {
          lastSnapshot: {
            cameraId: shot.c.cameraId,
            at: shot.s.at,
            url: `/api/tower/cameras/${shot.c.cameraId}/snapshot`,
            stale: now - Date.parse(shot.s.at) > SNAPSHOT_STALE_MS,
            hasFinding: ds.findings.some(f => f.cameraId === shot.c.cameraId && Math.abs(Date.parse(f.capturedAt) - Date.parse(shot.s!.at)) < 60_000),
          },
        }
      : {}),
    location: p.location ?? undefined,
    ...(isRealPoint(p.id) ? { real: true } : presence?.live ? { liveSource: 'simulated_edge' as const } : {}),
  }
}

export function pointRows(ds: TowerStore, scope: PointScope): PointRow[] {
  return visiblePoints(ds, scope).map(p => pointRow(ds, p))
}

/** Rows "Salud de la plataforma" of P1, from the point rows of the scope. */
export function healthRows(rows: PointRow[], ds: TowerStore): HealthRow[] {
  const active = rows.filter(r => r.status !== 'not_activated')
  const offline = active.filter(r => r.status === 'offline')
  const camsOnline = active.reduce((n, r) => n + (r.cameras?.online ?? 0), 0)
  const camsTotal = active.reduce((n, r) => n + (r.cameras?.total ?? 0), 0)
  const queued = active.reduce((n, r) => n + (r.queuedEvents ?? 0), 0)
  const lowBattery = active.filter(r => r.energy?.batterySocPct !== null && r.energy?.batterySocPct !== undefined && r.energy.batterySocPct < 25)
  const temps = active.map(r => r.edge?.tempC).filter((t): t is number => typeof t === 'number')
  const hot = temps.length ? Math.max(...temps) : null
  const asOf = ds.dataAsOfMs
  return [
    {
      component: 'cameras',
      label: 'Cámaras',
      status: camsOnline === camsTotal ? 'ok' : 'warning',
      value: `${camsOnline} de ${camsTotal}`,
      detail: offline.length ? `${offline.map(r => r.id).join(', ')} sin enlace: ${camsTotal - camsOnline} cámaras sin datos` : camsOnline === camsTotal ? 'Todas en línea' : `${camsTotal - camsOnline} cámaras sin video`,
    },
    {
      component: 'link',
      label: 'Enlace',
      status: offline.length ? 'critical' : 'ok',
      value: offline.length ? `${offline.length} ${offline.length === 1 ? 'punto' : 'puntos'} sin enlace` : 'Normal',
      detail: offline.length ? `${offline.map(r => `${r.id} desde ${r.lastSignalAt ? formatHourMinute(r.lastSignalAt) : '—'}`).join(' · ')} · ${queued} eventos en cola local` : 'Enlace activo en todos los puntos',
    },
    {
      component: 'energy',
      label: 'Energía',
      status: lowBattery.length ? 'warning' : 'ok',
      value: lowBattery.length ? `${lowBattery.length} con batería baja` : 'Normal',
      detail: lowBattery.length ? lowBattery.map(r => `${r.id} · batería ${r.energy?.batterySocPct} %`).join(' · ') : 'Baterías sobre el 25 %',
    },
    {
      component: 'edge',
      label: 'Cómputo de borde',
      status: hot === null ? 'no_data' : hot >= 70 ? 'critical' : 'ok',
      value: hot === null ? 'Sin datos' : hot >= 70 ? 'Temperatura alta' : 'Normal',
      detail: hot === null ? 'Sin telemetría del borde' : `${hot} °C máx.`,
    },
    {
      component: 'platform',
      label: 'Plataforma y dashboards',
      status: 'ok',
      value: 'Normal',
      detail: asOf === null ? 'Sin datos todavía' : `Último dato ${formatHourMinute(asOf)}`,
    },
  ]
}

// ---------------------------------------------------------------- cameras and PTZ
type Ptz = NonNullable<InventoryCamera['ptz']>

const round1 = (n: number) => Math.round(n * 10) / 10
/** Pan of the contract (-360 to 360) -> pan of the app (0 to 360). */
export const appPan = (pan: number) => round1(((pan % 360) + 360) % 360)

/** A panoramic camera has no PTZ: 409 like any action the camera cannot do (ADR 0024). Nothing goes to the edge. */
export function requirePtz(camera: InventoryCamera): Ptz {
  if (camera.role !== 'ptz' || !camera.ptz) throw createError({ statusCode: 409, statusMessage: 'Action not available', data: { reason: 'Esta cámara no tiene control PTZ.' } })
  return camera.ptz
}

/** Rest position of a camera: the position the edge read back, else the pose of the inventory. */
export function restPosition(ds: TowerStore, camera: InventoryCamera): { panDeg: number, tiltDeg: number, zoom: number } {
  return ds.ptzPositions.get(camera.cameraId) ?? { panDeg: appPan(camera.panDeg), tiltDeg: round1(camera.tiltDeg), zoom: camera.ptz?.zoomRange.min ?? 1 }
}

function activeLock(cameraId: string) {
  const lock = towerState().ptzLocks.get(cameraId)
  return lock && lock.expiresAt > Date.now() ? lock : undefined
}

export function ptzState(ds: TowerStore, camera: InventoryCamera): PtzState {
  const ptz = requirePtz(camera)
  const lock = activeLock(camera.cameraId)
  return {
    lockedBy: lock?.by ?? null,
    lockExpiresAt: lock ? iso(lock.expiresAt) : null,
    position: lock?.position ?? restPosition(ds, camera),
    homePreset: ptz.presets.find(p => p.id === ptz.homePreset)?.name ?? '—',
    presets: ptz.presets.map(p => ({ id: p.id, name: p.name })),
  }
}

export function cameraView(ds: TowerStore, camera: InventoryCamera, pointOffline: boolean): CameraDetail {
  const presence = ds.presence.get(camera.cameraId.slice(0, 4))
  const shot = ds.snapshots.get(camera.cameraId)
  const state = liveCameraState(ds, camera.cameraId)
  const relay = edgeModeActive() && relayConfigured(edgeConfig())
  const reason = !state.available ? state.reason : relay ? null : 'El video en vivo no está configurado en este entorno'
  return {
    id: camera.cameraId,
    code: camera.code,
    role: camera.role,
    label: camera.label,
    online: !pointOffline && presence?.cameras.get(camera.cameraId) !== false,
    panDeg: appPan(camera.panDeg),
    fovDeg: camera.hfovDeg,
    rangeM: camera.rangeM,
    protocol: [],
    snapshot: shot ? { at: shot.at, url: `/api/tower/cameras/${camera.cameraId}/snapshot`, intervalSeconds: edgeConfig().snapshotSeconds, anonymized: true } : null,
    live: { available: reason === null, maxSessionSeconds: edgeModeActive() ? edgeConfig().liveSessionSeconds : LIVE_SESSION_SECONDS, estimatedMbps: null, reasonUnavailable: reason },
    ...(camera.ptz ? { ptz: ptzState(ds, camera) } : {}),
  }
}

/** Days of the history of the store (from the seed window or the first finding) up to now. */
export function historyStart(ds: TowerStore): number {
  const firstFinding = ds.findings.reduce((min, f) => Math.min(min, Date.parse(f.capturedAt)), Number.POSITIVE_INFINITY)
  const seedStart = ds.seed ? ds.seed.nowMs - ds.seed.windowDays * DAY : Number.POSITIVE_INFINITY
  const start = Math.min(firstFinding, seedStart)
  return Number.isFinite(start) ? start : ds.now
}

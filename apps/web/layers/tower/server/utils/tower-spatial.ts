// P3 · Vista espacial, computed from the store (ADR 0020):
// - plan (extent and features) and camera coverage (position, bearing, field of view, range) from the `inventory`;
// - zones from the published version of P9 (never the draft);
// - events and heat map from the findings of the period, at the position that the edge reported (`location`).
//   A finding without a position from the edge (contract v0.1) is drawn at the center of its zone, but it does not
//   count in the heat map.
// There is no equipment layer: no message of the contract carries the position of vehicles.
import type { Inventory } from '@gchub/edge-contract'
import { filterFindings, resolveWindow } from '../../shared/tower-compute'
import type { PointScope } from '../../shared/tower-compute'
import type { PlanExtent, SpatialBase, SpatialHeatmap, SpatialQuery, SpatialResponse } from '../../shared/tower-spatial'
import type { TowerStore, StoredFinding } from '../store/store'
import { publishedZones } from './tower-config'
import { currentFinding, envelope } from './tower-data'

/** Size of a heat map cell, in meters. */
export const HEAT_CELL_M = 10
/** Half size of the plan when the point has no zone and no camera. */
const DEFAULT_HALF_EXTENT_M = 60

const round1 = (n: number) => Math.round(n * 10) / 10
/** Compass bearing of the inventory (0 = north, clockwise) -> math angle of the plan (0 = east, counterclockwise). */
export const bearingToPlanAngle = (bearing: number) => round1((((90 - bearing) % 360) + 360) % 360)

/** Margin around the zones and the cameras, in meters. */
export const PLAN_MARGIN_M = 20
/** Smallest side of the plan, in meters: a point with a few small zones still shows a readable plan. */
export const PLAN_MIN_SIDE_M = 80

/**
 * Extent of the plan in meters: the box of the zones (those of the inventory and the published ones of P9, which can
 * differ) and the camera positions of the point, with a margin. It does
 * not use `inventory.plan.extent` (the whole terrain of the simulated world, which is much larger than the part that
 * the point watches): the view would show a small drawing in a large empty canvas. Site plan features and camera
 * coverage that leave the box are cut by the view. The extent depends only on the inventory, so it does not move
 * when the period changes.
 */
export function planExtent(inv: Inventory, published: readonly { polygon: readonly (readonly number[])[] }[] = []): PlanExtent {
  const polygons = [...inv.zones.map(z => z.polygon), ...published.map(z => z.polygon)]
  const xs = [...inv.cameras.map(c => c.position.x), ...polygons.flatMap(polygon => polygon.map(p => p[0] ?? 0))]
  const ys = [...inv.cameras.map(c => c.position.y), ...polygons.flatMap(polygon => polygon.map(p => p[1] ?? 0))]
  if (xs.length === 0 || ys.length === 0) return { xMin: -DEFAULT_HALF_EXTENT_M, xMax: DEFAULT_HALF_EXTENT_M, yMin: -DEFAULT_HALF_EXTENT_M, yMax: DEFAULT_HALF_EXTENT_M }
  const fit = (values: number[]): [number, number] => {
    const lo = Math.floor(Math.min(...values) - PLAN_MARGIN_M)
    const hi = Math.ceil(Math.max(...values) + PLAN_MARGIN_M)
    const grow = Math.max(0, PLAN_MIN_SIDE_M - (hi - lo)) / 2
    return [Math.floor(lo - grow), Math.ceil(hi + grow)]
  }
  const [xMin, xMax] = fit(xs)
  const [yMin, yMax] = fit(ys)
  return { xMin, xMax, yMin, yMax }
}

/** Static part of the plan of a point, from its inventory and its published zones. */
export function spatialBase(ds: TowerStore, inv: Inventory): Omit<SpatialBase, 'heatmap'> {
  const zones = publishedZones(ds, inv.pointId)
  const extent = planExtent(inv, zones)
  const anchor = inv.cameras.find(c => c.role === 'panoramic') ?? inv.cameras[0]
  return {
    pointId: inv.pointId,
    plan: {
      units: 'm',
      extent,
      origin: { lat: inv.location.lat, lon: inv.location.lon },
      referenceAreaM: Math.round((extent.xMax - extent.xMin) * (extent.yMax - extent.yMin)),
      background: 'schematic',
      features: (inv.plan?.features ?? []).map(f => ({ kind: f.kind, label: f.label ?? null, shape: f.shape, points: f.points.map(([x, y]) => [x, y] as [number, number]) })),
    },
    point: anchor ? { x: anchor.position.x, y: anchor.position.y } : { x: 0, y: 0 },
    // Published zones of P9. A draft is not visible here until it is published.
    zones: zones.map(z => ({ id: z.id, name: z.name, kind: z.kind, polygon: z.polygon })),
    coverage: inv.cameras.map(c => ({ cameraId: c.cameraId, x: c.position.x, y: c.position.y, panDeg: bearingToPlanAngle(c.panDeg), fovDeg: c.hfovDeg, rangeM: c.rangeM })),
  }
}

/** Counts of findings per cell of `cellM` meters, at the position reported by the edge. Estimated positions are left out. */
export function heatmapOf(findings: readonly StoredFinding[], extent: PlanExtent, period: string, cellM = HEAT_CELL_M): SpatialHeatmap {
  const cells = new Map<string, { x: number, y: number, size: number, count: number }>()
  for (const f of findings) {
    if (f.locationEstimated) continue
    const { x, y } = f.location
    if (x < extent.xMin || x > extent.xMax || y < extent.yMin || y > extent.yMax) continue
    const cx = Math.floor(x / cellM) * cellM
    const cy = Math.floor(y / cellM) * cellM
    const key = `${cx}|${cy}`
    const cell = cells.get(key)
    if (cell) cell.count++
    else cells.set(key, { x: cx, y: cy, size: cellM, count: 1 })
  }
  return { period, cellM, cells: [...cells.values()].sort((a, b) => a.y - b.y || a.x - b.x) }
}

export function spatial(ds: TowerStore, inv: Inventory, q: SpatialQuery, scope: PointScope): SpatialResponse {
  const w = resolveWindow(q, ds.now, 'current_shift')
  const base = spatialBase(ds, inv)
  const findings = filterFindings(ds.findings.map(currentFinding), w, { shift: q.shift, pointIds: [inv.pointId], zoneIds: q.zoneIds }, scope)
    .sort((a, b) => a.capturedAt.localeCompare(b.capturedAt))
  return {
    ...envelope(ds),
    ...base,
    pointName: inv.name,
    filters: { period: w.period, shift: q.shift, zoneIds: q.zoneIds ?? 'all' },
    period: { from: new Date(w.from).toISOString(), to: new Date(w.to).toISOString(), label: w.label },
    events: findings.map(f => ({
      id: f.id,
      code: f.code,
      typeId: f.typeId,
      typeLabel: ds.eventTypes.get(f.typeId)?.label ?? f.typeId,
      severity: f.severity,
      capturedAt: f.capturedAt,
      x: f.location.x,
      y: f.location.y,
      reviewStatus: f.review.status,
      zoneId: f.zoneId,
      zoneName: ds.zonesById.get(f.zoneId)?.name ?? f.zoneId,
      cameraId: f.cameraId,
    })),
    heatmap: heatmapOf(findings, base.plan.extent, w.period),
  }
}

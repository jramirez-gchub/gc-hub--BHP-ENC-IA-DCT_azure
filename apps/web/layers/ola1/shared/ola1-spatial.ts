// P3 · Vista espacial: query schema, DTO types and plan geometry (04_contrato_api.md §4.5).
import { z } from 'zod'
import type { Envelope, EventTypeId, ReviewStatus, Severity, ZoneKind } from './ola1'
import { checkCustomRange, commonFilterShape, POINT_ID } from './ola1'

/** One point per request. The other common filters apply to the events. */
export const spatialQuerySchema = z
  .strictObject({
    pointId: z.string().regex(POINT_ID),
    period: commonFilterShape.period,
    from: commonFilterShape.from,
    to: commonFilterShape.to,
    shift: commonFilterShape.shift,
    zoneIds: commonFilterShape.zoneIds,
  })
  .superRefine(checkCustomRange)
export type SpatialQuery = z.infer<typeof spatialQuerySchema>

export interface PlanExtent { xMin: number, xMax: number, yMin: number, yMax: number }
export interface SpatialZone { id: string, name: string, kind: ZoneKind, polygon: [number, number][] }
/** `panDeg` 0 = east, counterclockwise. */
export interface SpatialCoverage { cameraId: string, panDeg: number, fovDeg: number, rangeM: number }
export interface SpatialEquipment { id: string, kind: string, label: string, x: number, y: number, moving: boolean }
export interface SpatialEvent {
  id: string
  code: string
  typeId: EventTypeId
  typeLabel: string
  severity: Severity
  capturedAt: string
  x: number
  y: number
  reviewStatus: ReviewStatus
  zoneId: string
  zoneName: string
  cameraId: string
}
export interface SpatialHeatmap { period: string, cellM: number, cells: { x: number, y: number, size: number, count: number }[] }

/** Static part of the plan. In mock mode it comes from fixtures/ola1/api/spatial.P-0N.json. */
export interface SpatialBase {
  pointId: string
  plan: { units: 'm', extent: PlanExtent, origin: { lat: number, lon: number }, referenceAreaM: number, background: 'schematic' }
  point: { x: number, y: number }
  zones: SpatialZone[]
  coverage: SpatialCoverage[]
  equipment: SpatialEquipment[]
  heatmap: SpatialHeatmap
}

export interface SpatialResponse extends SpatialBase, Envelope {
  pointName: string | null
  filters: Record<string, unknown>
  period: { from: string, to: string, label: string }
  events: SpatialEvent[]
}

// ---------------------------------------------------------------- geometry (meters -> plan units)
/** Plan units per meter. The plan is an SVG; y grows down, so north is up. */
export const PLAN_SCALE = 6

export function planSize(extent: PlanExtent): { width: number, height: number } {
  return { width: (extent.xMax - extent.xMin) * PLAN_SCALE, height: (extent.yMax - extent.yMin) * PLAN_SCALE }
}

export function toPlan(extent: PlanExtent, x: number, y: number): [number, number] {
  return [(x - extent.xMin) * PLAN_SCALE, (extent.yMax - y) * PLAN_SCALE]
}

/** Plan units -> meters, rounded to 0.1 m and kept inside the plan (zone editor). */
export function fromPlan(extent: PlanExtent, px: number, py: number): [number, number] {
  const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))
  const round = (value: number) => Math.round(value * 10) / 10
  return [round(clamp(px / PLAN_SCALE + extent.xMin, extent.xMin, extent.xMax)), round(clamp(extent.yMax - py / PLAN_SCALE, extent.yMin, extent.yMax))]
}

const fixed = (n: number) => Number(n.toFixed(1))

export function polygonPoints(extent: PlanExtent, polygon: readonly [number, number][]): string {
  return polygon.map(([x, y]) => toPlan(extent, x, y).map(fixed).join(',')).join(' ')
}

/** Top vertex of a polygon in plan units. The zone label goes there. */
export function labelAnchor(extent: PlanExtent, polygon: readonly [number, number][]): [number, number] {
  const points = polygon.map(([x, y]) => toPlan(extent, x, y))
  const minX = Math.min(...points.map(p => p[0]))
  const minY = Math.min(...points.map(p => p[1]))
  return [fixed(minX), fixed(minY)]
}

/** SVG path of the field of view of a camera at `origin` (meters). */
export function sectorPath(extent: PlanExtent, origin: { x: number, y: number }, c: Pick<SpatialCoverage, 'panDeg' | 'fovDeg' | 'rangeM'>): string {
  const rad = (deg: number) => (deg * Math.PI) / 180
  const edge = (deg: number) => toPlan(extent, origin.x + c.rangeM * Math.cos(rad(deg)), origin.y + c.rangeM * Math.sin(rad(deg)))
  const [cx, cy] = toPlan(extent, origin.x, origin.y)
  const [x1, y1] = edge(c.panDeg - c.fovDeg / 2)
  const [x2, y2] = edge(c.panDeg + c.fovDeg / 2)
  const r = c.rangeM * PLAN_SCALE
  const large = c.fovDeg > 180 ? 1 : 0
  // Counterclockwise in meters is counterclockwise on the screen too (sweep flag 0).
  return `M${fixed(cx)} ${fixed(cy)}L${fixed(x1)} ${fixed(y1)}A${r} ${r} 0 ${large} 0 ${fixed(x2)} ${fixed(y2)}Z`
}

/** Event counts in `bins` equal intervals between `from` and `to` (timeline histogram). */
export function timeBins(times: readonly number[], from: number, to: number, bins: number): number[] {
  const result = Array.from({ length: bins }, () => 0)
  const span = to - from
  if (span <= 0) return result
  for (const t of times) {
    if (t < from || t > to) continue
    const index = Math.min(bins - 1, Math.floor(((t - from) / span) * bins))
    result[index] = (result[index] ?? 0) + 1
  }
  return result
}

/** Step of the timeline: 15 min up to 36 h, 1 h for longer periods. */
export function timelineStepMs(from: number, to: number): number {
  return to - from <= 36 * 3_600_000 ? 15 * 60_000 : 3_600_000
}

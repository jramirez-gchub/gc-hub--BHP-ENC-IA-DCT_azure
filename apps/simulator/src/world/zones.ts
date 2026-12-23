import type { Point2, ZoneConfig, ZoneKind } from '../scenario/schema.ts'

export interface Zone {
  readonly id: string
  readonly kind: ZoneKind
  readonly label: string | undefined
  /** Ground polygon in meters, without a repeated closing vertex. */
  readonly polygon: readonly Point2[]
  readonly cones: boolean
}

/** Regular polygon that approximates a circle. The first vertex is to the north of the center. */
export function circlePolygon(x: number, y: number, radius: number, sides: number): Point2[] {
  const out: Point2[] = []
  for (let k = 0; k < sides; k++) {
    const a = (k / sides) * 2 * Math.PI
    out.push([x + radius * Math.sin(a), y + radius * Math.cos(a)])
  }
  return out
}

export function zoneFromConfig(config: ZoneConfig): Zone {
  const { polygon: source, circle } = config
  let polygon: Point2[]
  if (source) polygon = source.map(([x, y]): Point2 => [x, y])
  else if (circle) polygon = circlePolygon(circle.x, circle.y, circle.radius, circle.sides)
  else throw new Error('zone without geometry')
  return { id: config.id, kind: config.kind, label: config.label, polygon, cones: config.cones }
}

/** Even-odd rule. A point exactly on an edge can fall on either side. */
export function pointInPolygon(polygon: readonly Point2[], x: number, y: number): boolean {
  let inside = false
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const [xi, yi] = polygon[i]
    const [xj, yj] = polygon[j]
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside
  }
  return inside
}

export function pointInZone(zone: Pick<Zone, 'polygon'>, x: number, y: number): boolean {
  return pointInPolygon(zone.polygon, x, y)
}

/** Zones that contain the point, in scenario order. */
export function zonesAt<T extends Pick<Zone, 'polygon'>>(zones: readonly T[], x: number, y: number): T[] {
  return zones.filter(zone => pointInZone(zone, x, y))
}

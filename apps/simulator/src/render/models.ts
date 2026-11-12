/** Blocky models of the work front. Static geometry is built once per world; actors every frame. */
import type { Point2, Rgb } from '../scenario/schema.ts'
import { createRng, deriveSeed, RNG_STREAM } from '../world/rng.ts'
import type { Rng } from '../world/rng.ts'
import type { Person, Vehicle } from '../world/types.ts'
import type { World } from '../world/world.ts'
import { TOWER_LAMP_Z } from './looks.ts'
import { createFaceList, FACE_EMISSIVE, pushBox, pushFlat, pushGroundRect } from './shapes.ts'
import type { FaceList } from './shapes.ts'

const D2R = Math.PI / 180
export const TILE_M = 4

const GROUND: Rgb = [198, 168, 130]
const ROAD: Rgb = [150, 124, 100]
const BERM: Rgb = [168, 134, 100]
const SHADOW: Rgb = [112, 94, 76]
const ORANGE: Rgb = [255, 115, 25]
const WHITE: Rgb = [235, 235, 230]
const SKIN: Rgb = [196, 160, 128]
const DARK: Rgb = [38, 38, 42]
const STEEL: Rgb = [90, 90, 95]
const LAMP: Rgb = [250, 250, 220]
const REFLECTIVE: Rgb = [225, 225, 215]
const PHONE: Rgb = [22, 22, 26]
const GLASS: Rgb = [60, 70, 80]
const BEACON: Rgb = [255, 170, 0]

const scale = (c: Rgb, k: number): Rgb => [Math.min(255, c[0] * k), Math.min(255, c[1] * k), Math.min(255, c[2] * k)]

export interface StaticScene {
  readonly faces: FaceList
  /** Lamp positions of the light towers: x, y, z per tower. */
  readonly towers: Float64Array
}

function distToSegment(px: number, py: number, a: Point2, b: Point2): number {
  const vx = b[0] - a[0], vy = b[1] - a[1]
  const len2 = vx * vx + vy * vy
  const t = len2 > 0 ? Math.max(0, Math.min(1, ((px - a[0]) * vx + (py - a[1]) * vy) / len2)) : 0
  return Math.hypot(px - (a[0] + t * vx), py - (a[1] + t * vy))
}

function distToPolyline(px: number, py: number, pts: readonly Point2[]): number {
  let best = Infinity
  for (let i = 0; i + 1 < pts.length; i++) best = Math.min(best, distToSegment(px, py, pts[i] as Point2, pts[i + 1] as Point2))
  return best
}

export function pushCone(out: FaceList, x: number, y: number, rot: number): void {
  pushBox(out, x, y, 0.175, 0.42, 0.42, 0.35, rot, ORANGE)
  pushBox(out, x, y, 0.5, 0.24, 0.24, 0.3, rot, ORANGE)
  pushBox(out, x, y, 0.45, 0.27, 0.27, 0.08, rot, WHITE)
}

/** Builds terrain, berms, stockpiles, props and zone cones. Uses its own random stream of the world seed. */
export function buildStaticScene(world: World): StaticScene {
  const faces = createFaceList(8192)
  const towers: number[] = []
  const rng: Rng = createRng(deriveSeed(world.seed, RNG_STREAM.terrain))
  const { extent, roads, berms, stockpiles } = world.terrain

  for (let gx = extent.minX; gx < extent.maxX; gx += TILE_M) {
    for (let gy = extent.minY; gy < extent.maxY; gy += TILE_M) {
      const x1 = Math.min(gx + TILE_M, extent.maxX), y1 = Math.min(gy + TILE_M, extent.maxY)
      const mx = (gx + x1) / 2, my = (gy + y1) / 2
      const road = roads.some(r => distToPolyline(mx, my, r.points) < r.width / 2)
      pushFlat(faces, gx, gy, x1, y1, 0, scale(road ? ROAD : GROUND, 0.9 + rng() * 0.2))
    }
  }

  for (const berm of berms) {
    const dx = berm.to[0] - berm.from[0], dy = berm.to[1] - berm.from[1]
    const len = Math.hypot(dx, dy)
    const n = Math.max(1, Math.round(len / 5.5))
    const heading = (Math.atan2(dx, dy) * 180) / Math.PI
    for (let i = 0; i < n; i++) {
      const t = (i + 0.5) / n
      const h = berm.height * (0.85 + rng() * 0.3)
      pushBox(faces, berm.from[0] + dx * t, berm.from[1] + dy * t, h / 2, berm.width, len / n, h, heading, scale(BERM, 0.92 + rng() * 0.16))
    }
  }

  for (const pile of stockpiles) {
    for (let i = 0; i < pile.count; i++) {
      const x = pile.minX + rng() * (pile.maxX - pile.minX)
      const y = pile.minY + rng() * (pile.maxY - pile.minY)
      const h = pile.maxHeight * (0.3 + rng() * 0.7)
      const sx = 10 + rng() * 16, sy = 10 + rng() * 16, yaw = rng() * 90
      const col: Rgb = [Math.max(60, 176 - h * 2), Math.max(50, 138 - h * 2), Math.max(40, 102 - h)]
      pushBox(faces, x, y, h * 0.3, sx, sy, h * 0.6, yaw, col)
      pushBox(faces, x, y, h * 0.8, sx * 0.6, sy * 0.6, h * 0.4, yaw, scale(col, 1.06))
    }
  }

  for (const prop of world.props) {
    const { x, y, rotationDeg: rot } = prop
    switch (prop.kind) {
      case 'cone':
        pushCone(faces, x, y, rot)
        break
      case 'container':
        pushBox(faces, x, y, 1.3, 2.4, 6, 2.6, rot, prop.color ?? [200, 70, 50])
        break
      case 'light_tower':
        pushBox(faces, x, y, 0.5, 1.8, 3.2, 1.0, rot, prop.color ?? [200, 200, 190])
        pushBox(faces, x, y, 5.0, 0.3, 0.3, 8.6, rot, STEEL)
        pushBox(faces, x, y, TOWER_LAMP_Z, 2.4, 0.5, 0.7, rot, LAMP, 0, 0, FACE_EMISSIVE)
        towers.push(x, y, TOWER_LAMP_Z)
        break
      case 'sign':
        pushBox(faces, x, y, 1.0, 0.12, 0.12, 2.0, rot, STEEL)
        pushBox(faces, x, y, 2.0, 1.2, 0.08, 0.9, rot, prop.color ?? [240, 205, 30])
        break
    }
  }

  for (const zone of world.zones) {
    if (!zone.cones) continue
    for (const [x, y] of zone.polygon) pushCone(faces, x, y, 0)
  }

  return { faces, towers: Float64Array.from(towers) }
}

/** Person: legs, torso (vest when worn), arms, featureless head, helmet when worn, phone at the head when used. */
export function pushPerson(out: FaceList, p: Readonly<Person>): void {
  const { x, y, heading, id, colors } = p
  const h = heading * D2R
  const fx = Math.sin(h), fy = Math.cos(h), rx = Math.cos(h), ry = -Math.sin(h)
  const s = p.moved ? Math.sin(p.distance * 2.4) * 0.22 : 0
  pushGroundRect(out, x, y, 0.9, 0.9, heading, 0.02, SHADOW)
  pushBox(out, x + rx * 0.11 + fx * s, y + ry * 0.11 + fy * s, 0.43, 0.17, 0.2, 0.86, heading, colors.pants, id)
  pushBox(out, x - rx * 0.11 - fx * s, y - ry * 0.11 - fy * s, 0.43, 0.17, 0.2, 0.86, heading, colors.pants, id)
  pushBox(out, x, y, 1.17, 0.46, 0.26, 0.62, heading, p.vest ? colors.vest : colors.shirt, id)
  if (p.vest) pushBox(out, x, y, 1.05, 0.48, 0.28, 0.07, heading, REFLECTIVE, id)
  // Left arm swings; the right arm swings, or holds the phone at the head.
  pushBox(out, x - rx * 0.3 + fx * s, y - ry * 0.3 + fy * s, 1.15, 0.13, 0.15, 0.6, heading, colors.shirt, id)
  if (p.phone) {
    pushBox(out, x + rx * 0.27 + fx * 0.04, y + ry * 0.27 + fy * 0.04, 1.36, 0.13, 0.15, 0.46, heading, colors.shirt, id)
    pushBox(out, x + rx * 0.17 + fx * 0.07, y + ry * 0.17 + fy * 0.07, 1.6, 0.05, 0.08, 0.15, heading, PHONE, id)
  } else {
    pushBox(out, x + rx * 0.3 - fx * s, y + ry * 0.3 - fy * s, 1.15, 0.13, 0.15, 0.6, heading, colors.shirt, id)
  }
  pushBox(out, x, y, 1.6, 0.22, 0.22, 0.24, heading, SKIN, id)
  if (p.helmet) {
    pushBox(out, x, y, 1.76, 0.28, 0.3, 0.1, heading, colors.helmet, id)
    pushBox(out, x + fx * 0.14, y + fy * 0.14, 1.72, 0.26, 0.1, 0.03, heading, colors.helmet, id)
  }
}

function pushHaulTruck(out: FaceList, v: Readonly<Vehicle>): void {
  const { x, y, heading, id, color } = v
  const h = heading * D2R
  const fx = Math.sin(h), fy = Math.cos(h), rx = Math.cos(h), ry = -Math.sin(h)
  pushGroundRect(out, x, y, 5.6, 10, heading, 0.03, SHADOW)
  pushBox(out, x, y, 1.9, 4.6, 9, 1.2, heading, [70, 70, 75], id)
  pushBox(out, x - fx * 1.2, y - fy * 1.2, 3.9, 5.2, 6.4, 2.8, heading, color, id)
  pushBox(out, x + fx * 3.4, y + fy * 3.4, 3.6, 2.4, 2.0, 2.2, heading, scale(color, 1.05), id)
  pushBox(out, x + fx * 4.45, y + fy * 4.45, 3.9, 1.8, 0.1, 0.8, heading, GLASS, id)
  for (const [a, b] of [[2.1, 2.8], [-2.1, 2.8], [2.1, -2.6], [-2.1, -2.6]] as const) {
    pushBox(out, x + rx * a + fx * b, y + ry * a + fy * b, 1.1, 1.0, 2.2, 2.2, heading, DARK, id)
  }
}

function pushExcavator(out: FaceList, v: Readonly<Vehicle>): void {
  const { x, y, heading, id, color } = v
  const h = heading * D2R
  const rx = Math.cos(h), ry = -Math.sin(h)
  pushGroundRect(out, x, y, 5, 6, heading, 0.03, SHADOW)
  pushBox(out, x - rx * 1.4, y - ry * 1.4, 0.45, 0.9, 4.6, 0.9, heading, DARK, id)
  pushBox(out, x + rx * 1.4, y + ry * 1.4, 0.45, 0.9, 4.6, 0.9, heading, DARK, id)
  const swing = heading + v.swingDeg
  const s = swing * D2R
  const fx = Math.sin(s), fy = Math.cos(s)
  pushBox(out, x, y, 1.7, 3.2, 4.2, 1.6, swing, color, id)
  pushBox(out, x + fx * 0.6 + fy * 0.9, y + fy * 0.6 - fx * 0.9, 3.1, 1.2, 1.5, 1.3, swing, GLASS, id)
  pushBox(out, x + fx * 4.2, y + fy * 4.2, 4.2, 0.5, 6.5, 0.6, swing, color, id, 35)
  pushBox(out, x + fx * 7.9, y + fy * 7.9, 4.0, 0.4, 4.6, 0.5, swing, color, id, -50)
  pushBox(out, x + fx * 9.4, y + fy * 9.4, 1.9, 1.4, 1.2, 1.1, swing, [80, 80, 85], id)
}

function pushPickup(out: FaceList, v: Readonly<Vehicle>): void {
  const { x, y, heading, id, color } = v
  const h = heading * D2R
  const fx = Math.sin(h), fy = Math.cos(h)
  pushGroundRect(out, x, y, 2.3, 5.6, heading, 0.03, SHADOW)
  pushBox(out, x, y, 0.85, 1.9, 5.2, 0.8, heading, color, id)
  pushBox(out, x + fx * 0.3, y + fy * 0.3, 1.6, 1.8, 2.2, 0.8, heading, scale(color, 0.93), id)
  pushBox(out, x + fx * 1.41, y + fy * 1.41, 1.6, 1.6, 0.05, 0.6, heading, GLASS, id)
  pushBox(out, x + fx * 0.3, y + fy * 0.3, 2.1, 0.3, 0.3, 0.2, heading, BEACON, id, 0, FACE_EMISSIVE)
}

/** Writes the faces of every person and vehicle (with blob shadows) into `out`, after clearing it. */
export function buildDynamicFaces(world: World, out: FaceList): void {
  out.count = 0
  for (const p of world.persons) pushPerson(out, p)
  for (const v of world.vehicles) {
    if (v.kind === 'haul_truck') pushHaulTruck(out, v)
    else if (v.kind === 'excavator') pushExcavator(out, v)
    else pushPickup(out, v)
  }
}

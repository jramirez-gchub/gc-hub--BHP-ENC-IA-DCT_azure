import type { PersonConfig, Point2, Rgb, VehicleConfig, VehicleKind } from '../scenario/schema.ts'
import type { Rng } from './rng.ts'
import { TICK_HZ } from './types.ts'
import type { Mover, Person, Vehicle } from './types.ts'

// Helmet colors seen on sites (white, yellow, blue, green, orange). The color never carries meaning in the detector.
const HELMET_COLORS: readonly Rgb[] = [[240, 240, 235], [240, 205, 30], [40, 90, 175], [60, 150, 70], [235, 120, 30], [240, 240, 235]]
const VEST_COLORS: readonly Rgb[] = [[190, 230, 40], [255, 115, 25], [200, 235, 50]]
const SHIRT_COLORS: readonly Rgb[] = [[40, 55, 90], [60, 70, 80], [110, 80, 60], [200, 95, 35]]
const PANTS_COLORS: readonly Rgb[] = [[40, 52, 82], [50, 50, 55], [62, 64, 70]]

/** Default fleet colors: generic, without brands. */
const VEHICLE_COLORS: Readonly<Record<VehicleKind, Rgb>> = {
  haul_truck: [235, 190, 30],
  excavator: [240, 186, 30],
  pickup: [245, 245, 245],
  articulated_truck: [232, 186, 36],
  wheel_loader: [235, 188, 34],
  dozer: [234, 184, 30],
  grader: [236, 190, 38],
  water_truck: [232, 188, 36],
  roller: [240, 150, 30],
  bus: [242, 242, 238],
  fuel_truck: [215, 50, 40],
}

/** Excavator pose at rest: boom, stick and bucket angles (degrees). */
export const EXCAVATOR_REST = { boom: 22, stick: -95, bucket: -40 } as const

const pick = <T>(list: readonly T[], rng: Rng): T => list[Math.floor(rng() * list.length) % list.length] as T

/** Heading in degrees (0 = north, clockwise) of the vector (dx, dy). */
export function headingOf(dx: number, dy: number): number {
  return (Math.atan2(dx, dy) * 180) / Math.PI
}

function createMover(route: readonly Point2[], loop: boolean, pauseSec: number, speed: number, heading: number | undefined): Mover {
  const points = route.map(([x, y]): Point2 => [x, y])
  const first = points[0] ?? [0, 0]
  const second = points[1]
  return {
    x: first[0],
    y: first[1],
    heading: heading ?? (second ? headingOf(second[0] - first[0], second[1] - first[1]) : 0),
    speed,
    route: points,
    loop,
    pauseSec,
    nextIndex: points.length > 1 ? 1 : -1,
    goal: null,
    waitTicks: 0,
    moved: false,
    distance: 0,
    reverse: false,
  }
}

/** Builds a person. Draws from `rng` in a fixed order: speed factor, then 4 default colors. */
export function createPerson(config: PersonConfig, rng: Rng): Person {
  const speedFactor = 0.9 + 0.2 * rng()
  const defaults = {
    helmet: pick(HELMET_COLORS, rng),
    vest: pick(VEST_COLORS, rng),
    shirt: pick(SHIRT_COLORS, rng),
    pants: pick(PANTS_COLORS, rng),
  }
  const mover = createMover(config.route.points, config.route.loop, config.route.pauseSec, config.speed * speedFactor, config.heading)
  return {
    ...mover,
    id: config.id,
    helmet: config.helmet,
    vest: config.vest,
    phone: config.phone,
    role: config.role,
    colors: {
      helmet: config.colors?.helmet ?? defaults.helmet,
      vest: config.colors?.vest ?? defaults.vest,
      shirt: config.colors?.shirt ?? defaults.shirt,
      pants: config.colors?.pants ?? defaults.pants,
    },
  }
}

export function createVehicle(config: VehicleConfig): Vehicle {
  const mover = createMover(config.route.points, config.route.loop, config.route.pauseSec, config.speed, config.heading)
  const swing = config.swing
  return {
    ...mover,
    id: config.id,
    kind: config.kind,
    color: config.color ?? VEHICLE_COLORS[config.kind],
    swingCenterDeg: swing?.centerDeg ?? 0,
    swingAmplitudeDeg: swing?.amplitudeDeg ?? 0,
    swingPeriodSec: swing?.periodSec ?? 10,
    swingDeg: swing?.centerDeg ?? 0,
    boomDeg: config.kind === 'excavator' ? EXCAVATOR_REST.boom : 0,
    stickDeg: config.kind === 'excavator' ? EXCAVATOR_REST.stick : 0,
    bucketDeg: config.kind === 'excavator' ? EXCAVATOR_REST.bucket : 0,
    bodyTiltDeg: 0,
    load: config.load ?? 0,
    working: config.kind === 'excavator' && (swing?.amplitudeDeg ?? 0) > 0,
    whip: config.whip,
    spray: config.spray,
    bladeDown: config.bladeDown,
    cyclePhase: null,
  }
}

/** True when the vehicle travels, or its cab swings or its arm works. */
export function vehicleMoving(v: Vehicle): boolean {
  return v.moved || v.working
}

/** Shortest signed difference b - a between two angles, degrees in (-180, 180]. */
export function angleDiff(a: number, b: number): number {
  let d = (b - a) % 360
  if (d > 180) d -= 360
  if (d <= -180) d += 360
  return d
}

/** Current target of a mover, or null when it has nothing to do. */
function currentTarget(m: Mover): Point2 | null {
  if (m.goal) return m.goal
  return m.nextIndex >= 0 ? (m.route[m.nextIndex] ?? null) : null
}

/**
 * Moves an actor along its route (or to its goal) for `dt` seconds at its speed.
 * Draws from `rng` only when it starts a pause at a waypoint.
 */
export function advanceMover(m: Mover, dt: number, rng: Rng): void {
  m.moved = false
  if (m.waitTicks > 0) {
    m.waitTicks--
    return
  }
  if (m.speed <= 0) return
  let budget = m.speed * dt
  for (let guard = 0; guard < 8 && budget > 1e-9; guard++) {
    const target = currentTarget(m)
    if (!target) return
    const dx = target[0] - m.x
    const dy = target[1] - m.y
    const d = Math.hypot(dx, dy)
    if (d > 1e-9) m.heading = m.reverse ? headingOf(-dx, -dy) : headingOf(dx, dy)
    if (d > budget) {
      m.x += (dx / d) * budget
      m.y += (dy / d) * budget
      m.distance += budget
      m.moved = true
      return
    }
    m.x = target[0]
    m.y = target[1]
    m.distance += d
    budget -= d
    if (d > 0) m.moved = true
    if (m.goal) {
      // A commanded destination ends the route: the actor waits there.
      m.goal = null
      m.nextIndex = -1
      return
    }
    if (m.nextIndex + 1 < m.route.length) m.nextIndex++
    else m.nextIndex = m.loop && m.route.length > 1 ? 0 : -1
    if (m.pauseSec > 0) {
      m.waitTicks = Math.round(m.pauseSec * (0.5 + rng()) * TICK_HZ)
      return
    }
  }
}

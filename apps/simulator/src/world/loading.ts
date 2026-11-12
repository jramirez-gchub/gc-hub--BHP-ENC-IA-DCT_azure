/**
 * Loading cycle: one excavator loads a fleet of trucks. Deterministic: it reads only the world time and the
 * actor state, never a random source.
 *
 * Truck phases: approach (own route) -> queued -> positioning (forward to the turn point) -> reversing (into the
 * spot) -> loading -> leaving (exit route) -> [backing (reverse along the last exit segment, to the dump edge)
 * -> dumping] -> returning (circuit) -> queued. The excavator digs at the face and, while a truck is in the spot, swings to it and dumps a bucket.
 */
import type { LoadingCycleConfig, Point2 } from '../scenario/schema.ts'
import { angleDiff, EXCAVATOR_REST, headingOf } from './actors.ts'
import { TICK_HZ } from './types.ts'
import type { CyclePhase, Vehicle } from './types.ts'

const D2R = Math.PI / 180
/** Distance from the spot to the point where a truck stops before it reverses, along the spot heading. */
export const TURN_DISTANCE_M = 20
/** A truck stops when another truck of the cycle is this close ahead of it. */
export const FOLLOW_DISTANCE_M = 20
/** Highest body tilt when dumping, degrees. */
export const DUMP_TILT_DEG = 50
/** The truck waits this long after the last bucket before it leaves. */
const SETTLE_SEC = 2

interface TruckState {
  readonly v: Vehicle
  readonly cruise: number
  /** Tick at which the truck entered its current phase. */
  since: number
  /** Order of arrival at the queue; the lowest goes first. */
  queuedAt: number
  detached: boolean
}

/** Pose of the excavator arm, degrees. */
export interface ArmPose { swing: number, boom: number, stick: number, bucket: number }

const smooth = (t: number): number => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t))
const lerp = (a: number, b: number, t: number): number => a + (b - a) * t

/**
 * Arm pose at fraction `t` of one pass. `toTruck` is the swing (relative to the tracks) toward the truck,
 * `toFace` toward the face. Phases: dig 0-0.3, swing loaded 0.3-0.5, dump 0.5-0.62, swing back 0.62-0.85,
 * lower to the face 0.85-1.
 */
export function passPose(t: number, toFace: number, toTruck: number): ArmPose {
  const swingDelta = angleDiff(toFace, toTruck)
  let swing = toFace, boom: number, stick: number, bucket: number
  if (t < 0.3) {
    const k = t / 0.3
    // The stick pulls in and the bucket curls while the boom rises a little.
    boom = lerp(2, 12, smooth(k))
    stick = lerp(-55, -100, smooth(k))
    bucket = lerp(10, -75, smooth(k))
  } else if (t < 0.5) {
    const k = smooth((t - 0.3) / 0.2)
    swing = toFace + swingDelta * k
    boom = lerp(12, 34, k)
    stick = lerp(-100, -80, k)
    bucket = -75
  } else if (t < 0.62) {
    const k = smooth((t - 0.5) / 0.12)
    swing = toTruck
    boom = 34
    stick = lerp(-80, -60, k)
    bucket = lerp(-75, 35, k)
  } else if (t < 0.85) {
    const k = smooth((t - 0.62) / 0.23)
    swing = toTruck - swingDelta * k
    boom = lerp(34, 18, k)
    stick = lerp(-60, -50, k)
    bucket = lerp(35, 5, k)
  } else {
    const k = smooth((t - 0.85) / 0.15)
    boom = lerp(18, 2, k)
    stick = lerp(-50, -55, k)
    bucket = lerp(5, 10, k)
  }
  return { swing, boom, stick, bucket }
}

/** Pose of a working excavator without a truck: it digs at the face and dumps on the muck pile beside it. */
export function idlePose(t: number, toFace: number): ArmPose {
  return passPose(t, toFace, toFace + 35)
}

export class LoadingCycle {
  readonly config: LoadingCycleConfig
  readonly #excavator: Vehicle
  readonly #trucks: TruckState[]
  readonly #turn: Point2
  #arrivals = 0
  /** Truck being served and the tick at which its first pass started. */
  #serving: TruckState | null = null
  #passStart = 0
  #passesDone = 0
  /** Tick at which the excavator started its idle digging. */
  #idleStart = 0

  constructor(config: LoadingCycleConfig, excavator: Vehicle, trucks: Vehicle[]) {
    this.config = config
    this.#excavator = excavator
    const h = config.spot.headingDeg * D2R
    this.#turn = [config.spot.x + Math.sin(h) * TURN_DISTANCE_M, config.spot.y + Math.cos(h) * TURN_DISTANCE_M]
    excavator.working = true
    excavator.swingDeg = angleDiff(excavator.heading, config.faceBearingDeg)
    this.#trucks = trucks.map(v => ({ v, cruise: v.speed, since: 0, queuedAt: 0, detached: false }))
    for (const t of this.#trucks) this.#start(t)
    this.#updateExcavator(0)
  }

  /** Point where a truck stops before it reverses into the spot. */
  get turnPoint(): Point2 { return this.#turn }

  /** True when the vehicle takes part in this cycle (and was not taken out by a command). */
  has(id: number): boolean {
    return this.#excavator.id === id || this.#trucks.some(t => t.v.id === id && !t.detached)
  }

  /** Takes a truck out of the cycle (a command sent it somewhere else). The excavator keeps working. */
  detach(id: number): void {
    const t = this.#trucks.find(x => x.v.id === id)
    if (!t || t.detached) return
    t.detached = true
    t.v.cyclePhase = null
    t.v.reverse = false
    t.v.speed = t.cruise
    t.v.bodyTiltDeg = 0
    if (this.#serving === t) this.#serving = null
  }

  /**
   * True when the truck must wait this tick: another vehicle is close ahead of it in its lane. `others` are all
   * the vehicles of the world.
   */
  holds(v: Vehicle, others: readonly Vehicle[]): boolean {
    const t = this.#trucks.find(x => x.v === v)
    if (!t || t.detached) return false
    const phase = v.cyclePhase
    if (phase !== 'approach' && phase !== 'returning' && phase !== 'leaving') return false
    const target = v.goal ?? (v.nextIndex >= 0 ? v.route[v.nextIndex] : null)
    if (!target) return false
    // Direction of travel (not the drawn heading, which turns smoothly).
    const tx = target[0] - v.x, ty = target[1] - v.y
    const len = Math.hypot(tx, ty)
    if (len < 1e-6) return false
    const fx = tx / len, fy = ty / len
    for (const o of others) {
      if (o === v || o.kind === 'excavator') continue
      const dx = o.x - v.x, dy = o.y - v.y
      const ahead = dx * fx + dy * fy
      const side = Math.abs(dx * fy - dy * fx)
      if (ahead > 0 && ahead < FOLLOW_DISTANCE_M && side < 6) return true
    }
    return false
  }

  /** Advances the phases after the movers moved. `tick` is the new world tick. */
  step(tick: number): void {
    for (const t of this.#trucks) if (!t.detached) this.#stepTruck(t, tick)
    this.#updateExcavator(tick)
  }

  #start(t: TruckState): void {
    const v = t.v
    const { spot, queue } = this.config
    if (Math.hypot(v.x - spot.x, v.y - spot.y) < 1) {
      v.heading = spot.headingDeg
      this.#enter(t, 'loading', 0)
      this.#serving = t
      this.#passesDone = Math.min(this.config.passes, Math.round(v.load * this.config.passes))
      // The passes already done happened before the start.
      this.#passStart = -Math.round(this.#passesDone * this.config.passSec * TICK_HZ)
      return
    }
    if (Math.hypot(v.x - queue[0], v.y - queue[1]) < 1) {
      this.#enter(t, 'queued', 0)
      t.queuedAt = ++this.#arrivals
      return
    }
    this.#follow(v, [...v.route, queue])
    this.#enter(t, 'approach', 0)
  }

  #enter(t: TruckState, phase: CyclePhase, tick: number): void {
    t.v.cyclePhase = phase
    t.since = tick
  }

  #follow(v: Vehicle, points: readonly Point2[]): void {
    v.route = points.map(([x, y]): Point2 => [x, y])
    v.loop = false
    v.pauseSec = 0
    v.goal = null
    v.waitTicks = 0
    v.nextIndex = v.route.length > 1 ? 1 : -1
    // Start from the current position: the first point is where the truck is.
    v.route = [[v.x, v.y], ...v.route.slice(1)]
  }

  #arrived(v: Vehicle): boolean {
    return v.goal === null && v.nextIndex === -1
  }

  /** The spot is busy while a truck goes in or is loaded, and until the truck that leaves is clear of the turn point. */
  #spotBusy(): boolean {
    const { spot } = this.config
    return this.#trucks.some(o => {
      if (o.detached) return false
      const p = o.v.cyclePhase
      if (p === 'positioning' || p === 'reversing' || p === 'loading') return true
      return p === 'leaving' && Math.hypot(o.v.x - spot.x, o.v.y - spot.y) < TURN_DISTANCE_M + 18
    })
  }

  #stepTruck(t: TruckState, tick: number): void {
    const v = t.v
    const c = this.config
    switch (v.cyclePhase) {
      case 'approach':
      case 'returning':
        if (this.#arrived(v)) {
          this.#enter(t, 'queued', tick)
          t.queuedAt = ++this.#arrivals
        }
        break
      case 'queued': {
        if (this.#spotBusy()) break
        const first = this.#trucks.filter(o => !o.detached && o.v.cyclePhase === 'queued').sort((a, b) => a.queuedAt - b.queuedAt)[0]
        if (first !== t) break
        this.#follow(v, [[v.x, v.y], this.#turn])
        this.#enter(t, 'positioning', tick)
        break
      }
      case 'positioning':
        if (this.#arrived(v)) {
          v.reverse = true
          v.speed = c.reverseSpeed
          this.#follow(v, [[v.x, v.y], [c.spot.x, c.spot.y]])
          this.#enter(t, 'reversing', tick)
        }
        break
      case 'reversing':
        if (this.#arrived(v)) {
          v.reverse = false
          v.speed = t.cruise
          v.heading = c.spot.headingDeg
          this.#enter(t, 'loading', tick)
          this.#serving = t
          this.#passStart = tick
          this.#passesDone = 0
        }
        break
      case 'loading':
        if (this.#passesDone >= c.passes && tick - this.#passStart >= Math.round((c.passes * c.passSec + SETTLE_SEC) * TICK_HZ)) {
          this.#serving = null
          this.#idleStart = tick
          // With a dump, the last exit point is reached backwards (phase backing).
          const forward = c.dumpAtExitEnd && c.exit.length >= 2 ? c.exit.slice(0, -1) : c.exit
          this.#follow(v, [[v.x, v.y], ...forward])
          this.#enter(t, 'leaving', tick)
        }
        break
      case 'leaving':
        if (this.#arrived(v)) {
          if (!c.dumpAtExitEnd) this.#returnTo(t, tick)
          else if (c.exit.length >= 2) {
            // Back up the last segment of the exit to the dump edge.
            v.reverse = true
            v.speed = c.reverseSpeed
            this.#follow(v, [[v.x, v.y], c.exit[c.exit.length - 1]])
            this.#enter(t, 'backing', tick)
          } else {
            this.#enter(t, 'dumping', tick)
          }
        }
        break
      case 'backing':
        if (this.#arrived(v)) {
          v.reverse = false
          v.speed = t.cruise
          this.#enter(t, 'dumping', tick)
        }
        break
      case 'dumping': {
        const k = (tick - t.since) / (c.dumpSec * TICK_HZ)
        // Raise (0-0.35), hold while the material slides (0.35-0.65), lower (0.65-1).
        v.bodyTiltDeg = DUMP_TILT_DEG * (k < 0.35 ? smooth(k / 0.35) : k < 0.65 ? 1 : 1 - smooth((k - 0.65) / 0.35))
        if (k > 0.3) v.load = Math.max(0, 1 - (k - 0.3) / 0.35)
        if (k >= 1) {
          v.bodyTiltDeg = 0
          v.load = 0
          this.#returnTo(t, tick)
        }
        break
      }
      default:
        break
    }
  }

  #returnTo(t: TruckState, tick: number): void {
    this.#follow(t.v, [[t.v.x, t.v.y], ...this.config.circuit, this.config.queue])
    this.#enter(t, 'returning', tick)
  }

  #updateExcavator(tick: number): void {
    const e = this.#excavator
    const c = this.config
    const toFace = angleDiff(e.heading, c.faceBearingDeg)
    const passTicks = c.passSec * TICK_HZ
    let pose: ArmPose
    const s = this.#serving
    if (s && s.v.cyclePhase === 'loading' && this.#passesDone < c.passes) {
      const elapsed = tick - this.#passStart - this.#passesDone * passTicks
      const k = elapsed / passTicks
      // Bucket of the body center: behind the spot point, along the truck heading.
      const h = s.v.heading * D2R
      const bx = s.v.x - Math.sin(h) * 1.5, by = s.v.y - Math.cos(h) * 1.5
      const toTruck = angleDiff(e.heading, headingOf(bx - e.x, by - e.y))
      pose = passPose(Math.min(1, k), toFace, toTruck)
      // The material falls into the body in the middle of the dump phase.
      const filled = this.#passesDone + (k >= 0.56 ? 1 : 0)
      s.v.load = Math.max(s.v.load, Math.min(1, filled / c.passes))
      if (k >= 1) this.#passesDone++
    } else {
      const k = ((tick - this.#idleStart) % passTicks) / passTicks
      pose = idlePose(k, toFace)
    }
    e.swingDeg = pose.swing
    e.boomDeg = pose.boom
    e.stickDeg = pose.stick
    e.bucketDeg = pose.bucket
  }
}

/** Arm pose of an excavator with a sinusoidal swing (no loading cycle): it digs at one end and dumps at the other. */
export function swingPose(v: Vehicle, timeSec: number): ArmPose {
  if (v.swingAmplitudeDeg <= 0) return { swing: v.swingDeg, boom: EXCAVATOR_REST.boom, stick: EXCAVATOR_REST.stick, bucket: EXCAVATOR_REST.bucket }
  const phase = (timeSec / v.swingPeriodSec) % 1
  // sin goes +1 at 0.25 and -1 at 0.75 of the period: dig near 0.25, dump near 0.75.
  const dig = Math.cos(2 * Math.PI * (phase - 0.25)) // 1 at the dig end, -1 at the dump end
  const k = (1 - dig) / 2 // 0 at dig, 1 at dump
  return {
    swing: v.swingDeg,
    boom: lerp(4, 32, k),
    stick: lerp(-95, -65, k),
    bucket: lerp(-70, phase > 0.65 && phase < 0.85 ? 30 : -60, k),
  }
}

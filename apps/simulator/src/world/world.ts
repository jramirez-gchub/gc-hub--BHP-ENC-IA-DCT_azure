import { cameraPatchSchema, cameraSchema, LIMITS, zoneSchema } from '../scenario/schema.ts'
import type {
  CameraConfig, CameraConfigInput, CameraPatch, LookName, PersonFlag, PropConfig, Scenario, TerrainConfig,
  TimelineAction, TimelineEntry, ZoneConfig,
} from '../scenario/schema.ts'
import { advanceMover, angleDiff, createPerson, createVehicle, vehicleMoving } from './actors.ts'
import { FOLLOW_DISTANCE_M, LoadingCycle, swingPose } from './loading.ts'
import { groundHeight } from './terrain.ts'
import { formatSimTime, parseStartTime } from './clock.ts'
import type { SimClock } from './clock.ts'
import { createRng, deriveSeed, RNG_STREAM } from './rng.ts'
import type { Rng } from './rng.ts'
import { DEFAULT_VISIBILITY_M, TICK_HZ, TICK_SEC, WorldError } from './types.ts'
import type {
  Camera, LookState, Person, PtzTarget, PtzVelocity, Vehicle, WorldSnapshot,
} from './types.ts'
import { zoneFromConfig } from './zones.ts'
import type { Zone } from './zones.ts'

const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v)
const MAX_PTZ_TIMEOUT_SEC = 600
/** Highest turn rate of a vehicle body, degrees per second. The drawn heading follows the path smoothly. */
const VEHICLE_TURN_DEG_PER_SEC = 90
/** Wet road: capacity of the trail, sample period and drying time. */
export const WET_CAPACITY = 512
const WET_EVERY_TICKS = 8
export const WET_DRY_SEC = 150

/** Wet patches left by water trucks: x, y, heading (degrees) and world time (s) per patch, in a ring. */
export interface WetTrail {
  readonly data: Float64Array
  /** Number of valid patches (at most `WET_CAPACITY`). */
  count: number
  /** Next slot to write. */
  head: number
}

function requireFinite(name: string, value: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new WorldError('invalid_argument', `${name} must be a finite number`)
  return value
}

function cameraFromConfig(c: CameraConfig): Camera {
  const cam: Camera = {
    id: c.id,
    label: c.label,
    x: c.x,
    y: c.y,
    height: c.height,
    pan: c.pan,
    tilt: c.tilt,
    hfov: c.hfov,
    limits: { ...c.limits },
    maxSpeed: { ...c.maxSpeed },
    role: c.role,
    projection: c.projection,
    motion: null,
  }
  clampPose(cam)
  return cam
}

function clampPose(c: Camera): void {
  c.pan = clamp(c.pan, c.limits.panMin, c.limits.panMax)
  c.tilt = clamp(c.tilt, c.limits.tiltMin, c.limits.tiltMax)
  c.hfov = clamp(c.hfov, c.limits.hfovMin, c.limits.hfovMax)
}

/** Moves `value` toward `target` by at most `maxStep`. */
function approach(value: number, target: number, maxStep: number): number {
  const d = target - value
  return Math.abs(d) <= maxStep ? target : value + Math.sign(d) * maxStep
}

/**
 * The simulated work front. Deterministic: the same scenario, seed and commands at the same ticks
 * give the same state. It never reads the host clock and uses only seeded random numbers.
 */
export class World {
  readonly scenario: Scenario
  readonly seed: number
  readonly clock: SimClock
  #tick = 0
  #revision = 0
  readonly #motionRng: Rng
  readonly #persons: Person[]
  readonly #vehicles: Vehicle[]
  #zones: Zone[]
  #zoneConfigs: ZoneConfig[]
  readonly #cameras = new Map<string, Camera>()
  #look: LookState
  readonly #timeline: TimelineEntry[]
  #timelineIndex = 0
  readonly #cycles: LoadingCycle[]
  readonly #wet: WetTrail = { data: new Float64Array(WET_CAPACITY * 4), count: 0, head: 0 }

  constructor(scenario: Scenario, seed: number) {
    this.scenario = scenario
    this.seed = requireFinite('seed', seed) >>> 0
    this.clock = parseStartTime(scenario.startTime)
    const actorRng = createRng(deriveSeed(this.seed, RNG_STREAM.actors))
    this.#motionRng = createRng(deriveSeed(this.seed, RNG_STREAM.motion))
    this.#persons = scenario.persons.map(p => createPerson(p, actorRng))
    this.#vehicles = scenario.vehicles.map(v => createVehicle(v))
    this.#zoneConfigs = [...scenario.zones]
    this.#zones = scenario.zones.map(zoneFromConfig)
    for (const c of scenario.cameras) this.#cameras.set(c.id, cameraFromConfig(c))
    this.#look = {
      name: scenario.look.name,
      visibilityM: scenario.look.visibilityM ?? DEFAULT_VISIBILITY_M[scenario.look.name],
    }
    // Stable sort: entries with the same time keep the scenario order.
    this.#timeline = scenario.timeline.map((e, i) => ({ e, i })).sort((a, b) => a.e.at - b.e.at || a.i - b.i).map(x => x.e)
    const byId = new Map(this.#vehicles.map(v => [v.id, v]))
    this.#cycles = scenario.loading.map(c => {
      const excavator = byId.get(c.excavator)
      const trucks = c.trucks.map(id => byId.get(id))
      if (!excavator || trucks.some(t => t === undefined)) throw new WorldError('invalid_argument', 'loading cycle with unknown vehicle')
      return new LoadingCycle(c, excavator, trucks as Vehicle[])
    })
    this.#updateSwing()
    this.#applyTimeline()
  }

  /** Number of steps since the start. */
  get tick(): number { return this.#tick }
  /** World time in seconds (tick / TICK_HZ). */
  get timeSec(): number { return this.#tick / TICK_HZ }
  /** Changes on every step and every command. Renderers use it to cache per-state geometry. */
  get revision(): number { return this.#revision }
  get look(): LookState { return this.#look }
  get terrain(): TerrainConfig { return this.scenario.terrain }
  get props(): readonly PropConfig[] { return this.scenario.props }
  get persons(): readonly Readonly<Person>[] { return this.#persons }
  get vehicles(): readonly Readonly<Vehicle>[] { return this.#vehicles }
  get zones(): readonly Zone[] { return this.#zones }
  /** Configuration of the current zones: the scenario zones, or the ones of the last `setZones`. */
  get zoneConfigs(): readonly ZoneConfig[] { return this.#zoneConfigs }
  get cameras(): readonly Readonly<Camera>[] { return [...this.#cameras.values()] }
  get loadingCycles(): readonly LoadingCycle[] { return this.#cycles }
  /** Wet patches of the water trucks. Read only. */
  get wetTrail(): Readonly<WetTrail> { return this.#wet }

  /** Ground height (meters) at (x, y): platform, bench level or ramp. */
  heightAt(x: number, y: number): number { return groundHeight(this.scenario.terrain, x, y) }
  /** Simulated wall time, ISO 8601 with the scenario offset. */
  get simTime(): string { return formatSimTime(this.clock, this.timeSec) }

  getCamera(id: string): Readonly<Camera> | undefined { return this.#cameras.get(id) }

  /** Advances the world by one tick (1 / TICK_HZ s), then applies the timeline entries due at the new time. */
  step(): void {
    for (const p of this.#persons) advanceMover(p, TICK_SEC, this.#motionRng)
    for (const v of this.#vehicles) {
      const before = v.heading
      if (this.#cycles.some(c => c.holds(v, this.#vehicles)) || this.#blocked(v)) v.moved = false
      else advanceMover(v, TICK_SEC, this.#motionRng)
      const turn = angleDiff(before, v.heading)
      const max = VEHICLE_TURN_DEG_PER_SEC * TICK_SEC
      if (Math.abs(turn) > max) v.heading = before + Math.sign(turn) * max
    }
    for (const c of this.#cameras.values()) this.#integratePtz(c)
    this.#tick++
    this.#revision++
    for (const c of this.#cycles) c.step(this.#tick)
    this.#updateSwing()
    this.#updateWet()
    this.#applyTimeline()
  }

  /** Steps until `timeSec` is reached (rounded to the nearest tick). */
  advanceTo(timeSec: number): void {
    const target = Math.round(requireFinite('timeSec', timeSec) * TICK_HZ)
    while (this.#tick < target) this.step()
  }

  // ---- commands ------------------------------------------------------------------------------

  setPersonFlag(id: number, flag: PersonFlag, value: boolean): void {
    const p = this.#person(id)
    if (flag !== 'helmet' && flag !== 'vest' && flag !== 'phone') throw new WorldError('invalid_argument', 'unknown flag')
    p[flag] = value === true
    this.#revision++
  }

  /** The person leaves the route, walks to (x, y) and waits there. */
  sendPersonTo(id: number, x: number, y: number): void {
    this.#sendTo(this.#person(id), x, y)
  }

  /** The vehicle leaves the route, drives to (x, y) at its speed and stops there. */
  sendVehicleTo(id: number, x: number, y: number): void {
    const v = this.#vehicle(id)
    // A command takes a truck out of its loading cycle; an excavator in a cycle keeps its place.
    for (const c of this.#cycles) {
      if (!c.has(id)) continue
      if (c.config.excavator === id) throw new WorldError('conflict', 'the excavator is loading trucks')
      c.detach(id)
    }
    this.#sendTo(v, x, y)
  }

  /**
   * The person leaves a commanded destination and walks back to the nearest point of its own route, then follows
   * the route again. A person without a route of 2 points or more walks back to its first point and stays there.
   */
  resumeRoute(id: number): void {
    const p = this.#person(id)
    p.goal = null
    p.waitTicks = 0
    if (p.route.length < 2) {
      const first = p.route[0]
      if (first !== undefined) p.goal = [first[0], first[1]]
    }
    else {
      let best = 0
      let bestD = Infinity
      p.route.forEach(([x, y], index) => {
        const d = Math.hypot(x - p.x, y - p.y)
        if (d < bestD) {
          bestD = d
          best = index
        }
      })
      p.nextIndex = best
    }
    this.#revision++
  }

  /**
   * Replaces every zone of the world (desired configuration of the edge, Fase 10). Each zone is checked with the
   * scenario zone schema. Throws `WorldError` and keeps the current zones when one is invalid.
   */
  setZones(configs: readonly unknown[]): void {
    if (!Array.isArray(configs) || configs.length > LIMITS.maxZones) throw new WorldError('invalid_argument', 'too many zones')
    const parsed: ZoneConfig[] = []
    const ids = new Set<string>()
    for (const config of configs) {
      const zone = zoneSchema.safeParse(config)
      if (!zone.success) throw new WorldError('invalid_argument', 'invalid zone')
      if (ids.has(zone.data.id)) throw new WorldError('invalid_argument', 'duplicate zone id')
      ids.add(zone.data.id)
      parsed.push(zone.data)
    }
    this.#zoneConfigs = parsed
    this.#zones = parsed.map(zoneFromConfig)
    this.#revision++
  }

  setLook(name: LookName, visibilityM?: number): void {
    if (!(name in DEFAULT_VISIBILITY_M)) throw new WorldError('invalid_argument', 'unknown look')
    const vis = visibilityM === undefined ? DEFAULT_VISIBILITY_M[name] : requireFinite('visibilityM', visibilityM)
    this.#look = { name, visibilityM: clamp(vis, LIMITS.minVisibilityM, LIMITS.maxVisibilityM) }
    this.#revision++
  }

  /**
   * Continuous move (ONVIF ContinuousMove semantics). Velocities are normalized to [-1, 1] and scaled by the
   * camera max speed. The move stops after `timeoutSec` of world time, at a limit, or on `ptzStop`.
   */
  ptzContinuous(id: string, velocity: PtzVelocity, timeoutSec: number): void {
    const c = this.#ptzCamera(id)
    const panVel = clamp(requireFinite('panVel', velocity.panVel ?? 0), -1, 1)
    const tiltVel = clamp(requireFinite('tiltVel', velocity.tiltVel ?? 0), -1, 1)
    const zoomVel = clamp(requireFinite('zoomVel', velocity.zoomVel ?? 0), -1, 1)
    const timeout = requireFinite('timeoutSec', timeoutSec)
    if (timeout <= 0 || timeout > MAX_PTZ_TIMEOUT_SEC) throw new WorldError('invalid_argument', `timeoutSec must be in (0, ${MAX_PTZ_TIMEOUT_SEC}]`)
    c.motion = panVel === 0 && tiltVel === 0 && zoomVel === 0
      ? null
      : { kind: 'continuous', panVel, tiltVel, zoomVel, endTick: this.#tick + Math.max(1, Math.round(timeout * TICK_HZ)) }
    this.#revision++
  }

  /** Absolute move (ONVIF AbsoluteMove). Each axis moves at its max speed; the target is clamped to the limits. */
  ptzAbsolute(id: string, target: PtzTarget): void {
    const c = this.#ptzCamera(id)
    c.motion = {
      kind: 'absolute',
      pan: clamp(requireFinite('pan', target.pan ?? c.pan), c.limits.panMin, c.limits.panMax),
      tilt: clamp(requireFinite('tilt', target.tilt ?? c.tilt), c.limits.tiltMin, c.limits.tiltMax),
      hfov: clamp(requireFinite('hfov', target.hfov ?? c.hfov), c.limits.hfovMin, c.limits.hfovMax),
    }
    this.#revision++
  }

  /** A camera that accepts PTZ moves. A panoramic camera is fixed. */
  #ptzCamera(id: string): Camera {
    const c = this.#camera(id)
    if (c.role === 'panoramic') throw new WorldError('conflict', 'camera has no PTZ')
    return c
  }

  ptzStop(id: string): void {
    this.#camera(id).motion = null
    this.#revision++
  }

  addCamera(config: CameraConfigInput): void {
    const parsed = cameraSchema.safeParse(config)
    if (!parsed.success) throw new WorldError('invalid_argument', 'invalid camera')
    if (this.#cameras.has(parsed.data.id)) throw new WorldError('conflict', 'camera already exists')
    if (this.#cameras.size >= LIMITS.maxCameras) throw new WorldError('limit', 'too many cameras')
    this.#cameras.set(parsed.data.id, cameraFromConfig(parsed.data))
    this.#revision++
  }

  /** Changes a camera at once (for example a drag on the map). A pose change cancels the current PTZ move. */
  updateCamera(id: string, patch: CameraPatch): void {
    const c = this.#camera(id)
    const parsed = cameraPatchSchema.safeParse(patch)
    if (!parsed.success) throw new WorldError('invalid_argument', 'invalid camera patch')
    const p = parsed.data
    // The camera that results from the patch must still be a valid camera (hfov and limits against its projection and role).
    const merged = cameraSchema.safeParse({
      id: c.id, label: p.label ?? c.label, x: p.x ?? c.x, y: p.y ?? c.y, height: p.height ?? c.height,
      pan: p.pan ?? c.pan, tilt: p.tilt ?? c.tilt, hfov: p.hfov ?? c.hfov,
      limits: p.limits ?? c.limits, maxSpeed: p.maxSpeed ?? c.maxSpeed, role: c.role, projection: c.projection,
    })
    if (!merged.success) throw new WorldError('invalid_argument', 'invalid camera patch')
    if (p.label !== undefined) c.label = p.label
    if (p.x !== undefined) c.x = p.x
    if (p.y !== undefined) c.y = p.y
    if (p.height !== undefined) c.height = p.height
    if (p.limits !== undefined) c.limits = { ...p.limits }
    if (p.maxSpeed !== undefined) c.maxSpeed = { ...p.maxSpeed }
    if (p.pan !== undefined || p.tilt !== undefined || p.hfov !== undefined) {
      c.pan = p.pan ?? c.pan
      c.tilt = p.tilt ?? c.tilt
      c.hfov = p.hfov ?? c.hfov
      c.motion = null
    }
    clampPose(c)
    this.#revision++
  }

  removeCamera(id: string): void {
    this.#camera(id)
    this.#cameras.delete(id)
    this.#revision++
  }

  /** Plain JSON-serializable copy of the state. */
  snapshot(): WorldSnapshot {
    return {
      scenarioId: this.scenario.id,
      point: this.scenario.point,
      seed: this.seed,
      tick: this.#tick,
      timeSec: this.timeSec,
      simTime: this.simTime,
      look: { name: this.#look.name, visibilityM: this.#look.visibilityM },
      persons: this.#persons.map(p => ({
        id: p.id, x: p.x, y: p.y, heading: p.heading, walking: p.moved, helmet: p.helmet, vest: p.vest, phone: p.phone,
      })),
      vehicles: this.#vehicles.map(v => ({
        id: v.id, kind: v.kind, x: v.x, y: v.y, heading: v.heading, moving: vehicleMoving(v), swingDeg: v.swingDeg,
        phase: v.cyclePhase, load: v.load,
      })),
      zones: this.#zones.map(z => ({
        id: z.id, kind: z.kind, label: z.label ?? null, polygon: z.polygon.map(([x, y]): [number, number] => [x, y]),
      })),
      cameras: [...this.#cameras.values()].map(c => ({
        id: c.id,
        label: c.label,
        x: c.x,
        y: c.y,
        height: c.height,
        pan: c.pan,
        tilt: c.tilt,
        hfov: c.hfov,
        role: c.role,
        moving: c.motion !== null,
        limits: { ...c.limits },
        maxSpeed: { ...c.maxSpeed },
      })),
    }
  }

  // ---- internals -----------------------------------------------------------------------------

  #person(id: number): Person {
    const p = this.#persons.find(x => x.id === id)
    if (!p) throw new WorldError('not_found', 'person not found')
    return p
  }

  #vehicle(id: number): Vehicle {
    const v = this.#vehicles.find(x => x.id === id)
    if (!v) throw new WorldError('not_found', 'vehicle not found')
    return v
  }

  #camera(id: string): Camera {
    const c = this.#cameras.get(id)
    if (!c) throw new WorldError('not_found', 'camera not found')
    return c
  }

  #sendTo(m: Person | Vehicle, x: number, y: number): void {
    const e = this.scenario.terrain.extent
    m.goal = [clamp(requireFinite('x', x), e.minX, e.maxX), clamp(requireFinite('y', y), e.minY, e.maxY)]
    m.waitTicks = 0
    this.#revision++
  }

  #integratePtz(c: Camera): void {
    const m = c.motion
    if (!m) return
    const l = c.limits
    if (m.kind === 'continuous') {
      c.pan = clamp(c.pan + m.panVel * c.maxSpeed.pan * TICK_SEC, l.panMin, l.panMax)
      c.tilt = clamp(c.tilt + m.tiltVel * c.maxSpeed.tilt * TICK_SEC, l.tiltMin, l.tiltMax)
      c.hfov = clamp(c.hfov - m.zoomVel * c.maxSpeed.zoom * TICK_SEC, l.hfovMin, l.hfovMax)
      if (this.#tick + 1 >= m.endTick) c.motion = null
      return
    }
    c.pan = approach(c.pan, m.pan, c.maxSpeed.pan * TICK_SEC)
    c.tilt = approach(c.tilt, m.tilt, c.maxSpeed.tilt * TICK_SEC)
    c.hfov = approach(c.hfov, m.hfov, c.maxSpeed.zoom * TICK_SEC)
    if (c.pan === m.pan && c.tilt === m.tilt && c.hfov === m.hfov) c.motion = null
  }

  #updateSwing(): void {
    const t = this.timeSec
    for (const v of this.#vehicles) {
      if (v.swingAmplitudeDeg <= 0 || this.#cycles.some(c => c.config.excavator === v.id)) continue
      v.swingDeg = v.swingCenterDeg + v.swingAmplitudeDeg * Math.sin((2 * Math.PI * t) / v.swingPeriodSec)
      const pose = swingPose(v, t)
      v.boomDeg = pose.boom
      v.stickDeg = pose.stick
      v.bucketDeg = pose.bucket
    }
  }

  /**
   * A vehicle outside a loading cycle waits while another vehicle that goes the same way (or stands) is close
   * ahead in its lane. Vehicles that meet head-on do not wait (no deadlock).
   */
  #blocked(v: Vehicle): boolean {
    if (v.kind === 'excavator' || v.cyclePhase !== null || v.speed <= 0) return false
    const target = v.goal ?? (v.nextIndex >= 0 ? v.route[v.nextIndex] : null)
    if (!target || v.waitTicks > 0) return false
    const tx = target[0] - v.x, ty = target[1] - v.y
    const len = Math.hypot(tx, ty)
    if (len < 1e-6) return false
    const fx = tx / len, fy = ty / len
    for (const o of this.#vehicles) {
      if (o === v || o.kind === 'excavator') continue
      const dx = o.x - v.x, dy = o.y - v.y
      const ahead = dx * fx + dy * fy
      if (ahead <= 0 || ahead >= FOLLOW_DISTANCE_M || Math.abs(dx * fy - dy * fx) >= 6) continue
      const oh = (o.heading * Math.PI) / 180
      if (Math.sin(oh) * fx + Math.cos(oh) * fy > 0.3) return true
    }
    return false
  }

  /** A water truck that sprays and travels leaves a wet patch behind it every few ticks. */
  #updateWet(): void {
    if (this.#tick % WET_EVERY_TICKS !== 0) return
    const w = this.#wet
    for (const v of this.#vehicles) {
      if (v.kind !== 'water_truck' || !v.spray || !v.moved) continue
      const h = (v.heading * Math.PI) / 180
      const o = w.head * 4
      w.data[o] = v.x - Math.sin(h) * 5.5
      w.data[o + 1] = v.y - Math.cos(h) * 5.5
      w.data[o + 2] = v.heading
      w.data[o + 3] = this.timeSec
      w.head = (w.head + 1) % WET_CAPACITY
      w.count = Math.min(WET_CAPACITY, w.count + 1)
    }
  }

  /** True when (x, y) is on a wet patch that has not dried yet. */
  isWet(x: number, y: number): boolean {
    const w = this.#wet
    const now = this.timeSec
    for (let i = 0; i < w.count; i++) {
      const o = i * 4
      if (now - w.data[o + 3] > WET_DRY_SEC) continue
      const dx = x - w.data[o], dy = y - w.data[o + 1]
      if (dx * dx + dy * dy < 36) return true
    }
    return false
  }

  #applyTimeline(): void {
    const now = this.timeSec
    while (this.#timelineIndex < this.#timeline.length) {
      const entry = this.#timeline[this.#timelineIndex]
      if (!entry || entry.at > now + 1e-9) break
      this.#timelineIndex++
      this.#apply(entry.action)
    }
  }

  #apply(a: TimelineAction): void {
    switch (a.type) {
      case 'set_person_flag': this.setPersonFlag(a.actor, a.flag, a.value); break
      case 'send_person_to': this.sendPersonTo(a.actor, a.x, a.y); break
      case 'send_vehicle_to': this.sendVehicleTo(a.actor, a.x, a.y); break
      case 'set_look': this.setLook(a.look, a.visibilityM); break
      case 'ptz_absolute': {
        // A camera removed by a command before the entry is due: the entry is skipped.
        if (this.#cameras.has(a.camera)) this.ptzAbsolute(a.camera, { pan: a.pan, tilt: a.tilt, hfov: a.hfov })
        break
      }
    }
  }
}

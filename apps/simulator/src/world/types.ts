/** Runtime state types of the world. Configuration types come from the scenario schema. */
import type {
  CameraLimits, CameraMaxSpeed, CameraProjection, CameraRole, LookName, PersonRole, Point2, Rgb, VehicleKind, ZoneKind,
} from '../scenario/schema.ts'

export type {
  CameraConfig, CameraConfigInput, CameraProjection, CameraRole, CameraLimits, CameraMaxSpeed, CameraPatch, LoadingCycleConfig, LookName, PersonFlag,
  PersonRole, Point2, PropConfig, PropKind, Rgb, Scenario, ScenarioInput, TerrainConfig, TimelineAction, TimelineEntry,
  VehicleKind, ZoneKind,
} from '../scenario/schema.ts'

/** Fixed simulation rate. One `World.step()` advances 1 / TICK_HZ seconds. */
export const TICK_HZ = 15
export const TICK_SEC = 1 / TICK_HZ

/** Default visibility (meters) of each look, used when a command does not give one. */
export const DEFAULT_VISIBILITY_M: Readonly<Record<LookName, number>> = {
  day: 900,
  dusk: 600,
  night: 300,
  dust: 70,
}

export interface LookState {
  readonly name: LookName
  readonly visibilityM: number
}

/** Route follower shared by persons and vehicles. */
export interface Mover {
  x: number
  y: number
  /** Degrees, 0 = north, clockwise. */
  heading: number
  /** Meters per second. */
  speed: number
  route: readonly Point2[]
  loop: boolean
  pauseSec: number
  /** Index of the next route point, or -1 when the route is finished or abandoned. */
  nextIndex: number
  /** Commanded destination. It replaces the route; the actor stops there. */
  goal: Point2 | null
  waitTicks: number
  /** True when the actor moved during the last step. */
  moved: boolean
  /** Total distance walked or driven, in meters. Drives the walking animation. */
  distance: number
  /** The actor travels backwards: the heading is opposite to the direction of travel. */
  reverse: boolean
}

export interface PersonColors {
  readonly helmet: Rgb
  readonly vest: Rgb
  readonly shirt: Rgb
  readonly pants: Rgb
}

/** A person is a featureless set of boxes. The id is valid only inside one scenario run. */
export interface Person extends Mover {
  readonly id: number
  helmet: boolean
  vest: boolean
  phone: boolean
  /** What the person carries (paddle, tripod, pole). Only the drawing uses it. */
  readonly role: PersonRole
  readonly colors: PersonColors
}

/** Phase of a truck in a loading cycle. */
export type CyclePhase = 'approach' | 'queued' | 'positioning' | 'reversing' | 'loading' | 'leaving' | 'backing' | 'dumping' | 'returning'

export interface Vehicle extends Mover {
  readonly id: number
  readonly kind: VehicleKind
  readonly color: Rgb
  readonly swingCenterDeg: number
  readonly swingAmplitudeDeg: number
  readonly swingPeriodSec: number
  /** Cab angle relative to the tracks (excavator), degrees. */
  swingDeg: number
  /** Excavator: boom angle above horizontal, stick angle from the boom, bucket curl. Loader: lift arm and bucket. Degrees. */
  boomDeg: number
  stickDeg: number
  bucketDeg: number
  /** Dump body tilt, degrees (0 = down). */
  bodyTiltDeg: number
  /** Fill of the dump body, 0 to 1. */
  load: number
  /** The excavator digs, swings or dumps (loading cycle or swing). */
  working: boolean
  /** Pickup: whip pole with a flag. */
  readonly whip: boolean
  /** Water truck: sprays while it travels. */
  readonly spray: boolean
  /** Grader and dozer: blade down while traveling. */
  readonly bladeDown: boolean
  /** Phase in a loading cycle, or null when the vehicle is not in one. */
  cyclePhase: CyclePhase | null
}

export type PtzMotion =
  | { readonly kind: 'continuous', readonly panVel: number, readonly tiltVel: number, readonly zoomVel: number, readonly endTick: number }
  | { readonly kind: 'absolute', readonly pan: number, readonly tilt: number, readonly hfov: number }

export interface Camera {
  readonly id: string
  label: string
  x: number
  y: number
  height: number
  pan: number
  tilt: number
  hfov: number
  limits: CameraLimits
  maxSpeed: CameraMaxSpeed
  /** `panoramic`: fixed camera without PTZ. */
  readonly role: CameraRole
  readonly projection: CameraProjection
  motion: PtzMotion | null
}

/** Normalized velocities in [-1, 1], scaled by the camera max speed. Positive zoom narrows the field of view. */
export interface PtzVelocity {
  panVel?: number
  tiltVel?: number
  zoomVel?: number
}

export interface PtzTarget {
  pan?: number
  tilt?: number
  hfov?: number
}

export interface PersonSnapshot {
  id: number
  x: number
  y: number
  heading: number
  walking: boolean
  helmet: boolean
  vest: boolean
  phone: boolean
}

export interface VehicleSnapshot {
  id: number
  kind: VehicleKind
  x: number
  y: number
  heading: number
  moving: boolean
  swingDeg: number
  /** Phase in a loading cycle, or null. */
  phase: CyclePhase | null
  /** Fill of the dump body (trucks), 0 to 1. */
  load: number
}

export interface ZoneSnapshot {
  id: string
  kind: ZoneKind
  label: string | null
  polygon: [number, number][]
}

export interface CameraSnapshot {
  id: string
  label: string
  x: number
  y: number
  height: number
  pan: number
  tilt: number
  hfov: number
  /** `panoramic` is fixed: the console shows no PTZ controls for it. */
  role: CameraRole
  moving: boolean
  limits: CameraLimits
  maxSpeed: CameraMaxSpeed
}

/** Plain JSON state for a UI. */
export interface WorldSnapshot {
  scenarioId: string
  point: string
  seed: number
  tick: number
  timeSec: number
  /** Simulated wall time (ISO 8601 with the scenario offset). */
  simTime: string
  look: { name: LookName, visibilityM: number }
  persons: PersonSnapshot[]
  vehicles: VehicleSnapshot[]
  zones: ZoneSnapshot[]
  cameras: CameraSnapshot[]
}

export type WorldErrorCode = 'not_found' | 'invalid_argument' | 'conflict' | 'limit'

/** Error of a world command. The message has no internal detail and is safe to show. */
export class WorldError extends Error {
  readonly code: WorldErrorCode

  constructor(code: WorldErrorCode, message: string) {
    super(message)
    this.name = 'WorldError'
    this.code = code
  }
}

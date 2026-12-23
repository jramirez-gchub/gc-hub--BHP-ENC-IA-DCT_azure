/**
 * Vehicle models with the proportions of `docs/simulador/06_investigacion_faena.md` section 3 (generic colors,
 * no brands). Local frame: x to the right, y forward, z up; the origin is the center of the footprint on the
 * ground. Every model also adds a few shadow caster boxes, lamps (halos) and light pools.
 */
import type { Rgb } from '../scenario/schema.ts'
import type { Vehicle } from '../world/types.ts'
import {
  BEACON, BEACON_OFF, DARK, GLASS, HEADLIGHT, MUCK, ORANGE, RED, REFLECTIVE, scale, STEEL, STEEL_LIGHT,
  TYRE, WHITE,
} from './palette.ts'
import {
  castBox, FACE_EMISSIVE, framePitch, framePop, framePush, frameToWorld, frameOut, frameTranslate, frameYaw,
  lbox, lprismX, lprismY, ltaper, OCT,
} from './shapes.ts'
import type { Casters, FaceList } from './shapes.ts'

/** What a vehicle model needs besides the vehicle: output lists and the frame state of the world. */
export interface VehicleContext {
  readonly out: FaceList
  readonly casters: Casters
  /** Ground height under the vehicle (shadow plane). */
  ground: number
  /** World tick, for the blinking beacon and the spray. */
  readonly tick: number
  /** Lamps of the frame: x, y, z, radius, r, g, b per lamp (halos). */
  halos: number[]
  /** Light pools: x, y, heading (deg), length, width, ground z per pool. */
  pools: number[]
  /** Translucent puffs: x, y, z, size x, size y, size z, heading, alpha, kind (0 dust, 1 spray). */
  puffs: number[]
  readonly headlights: boolean
}

/** Real outer size of each model (length, width, height) in meters: tests check the drawn size against it. */
export const VEHICLE_DIMENSIONS: Readonly<Record<Vehicle['kind'], readonly [number, number, number]>> = {
  haul_truck: [13.6, 8.6, 6.6],
  excavator: [17, 7.2, 7],
  pickup: [5.3, 1.9, 4.6],
  articulated_truck: [10.9, 3.4, 3.75],
  wheel_loader: [15.5, 5.7, 7.1],
  dozer: [9.2, 4.8, 4.1],
  grader: [11.0, 4.9, 3.7],
  water_truck: [11.5, 6.4, 5.4],
  roller: [6.2, 2.4, 3.1],
  bus: [12, 2.55, 3.3],
  fuel_truck: [9, 2.5, 3.5],
}

const beaconOn = (tick: number, id: number): boolean => (tick + id * 3) % 10 < 5

/** Wheel: octagonal prism on an axle along x, with the cap and a hub only on the outer side. */
function wheel(c: VehicleContext, x: number, y: number, r: number, w: number, id: number): void {
  const outer = x >= 0 ? 2 : 1
  lprismX(c.out, x - w / 2, x + w / 2, OCT, r, r, y, r, TYRE, id, 0, outer)
  const hx = x + (x >= 0 ? w / 2 + 0.03 : -w / 2 - 0.03)
  lbox(c.out, hx, y, r, 0.06, r * 0.62, r * 0.62, STEEL, id)
}

function lamp(c: VehicleContext, x: number, y: number, z: number, sx: number, sy: number, sz: number, id: number, radius: number, color: Rgb): void {
  lbox(c.out, x, y, z, sx, sy, sz, color, id, FACE_EMISSIVE)
  frameToWorld(x, y, z)
  c.halos.push(frameOut[0], frameOut[1], frameOut[2], radius, color[0], color[1], color[2])
}

function headlights(c: VehicleContext, xs: readonly number[], y: number, z: number, size: number, id: number, poolLength: number, poolWidth: number): void {
  for (const x of xs) {
    if (c.headlights) lamp(c, x, y, z, size, 0.08, size * 0.7, id, size * 2.2, HEADLIGHT)
    else lbox(c.out, x, y, z, size, 0.08, size * 0.7, HEADLIGHT, id, FACE_EMISSIVE)
  }
  if (!c.headlights || poolLength <= 0) return
  frameToWorld(0, y, 0)
  const ax = frameOut[0], ay = frameOut[1]
  frameToWorld(0, y + poolLength / 2 + 1, 0)
  const px = frameOut[0], py = frameOut[1]
  const heading = (Math.atan2(px - ax, py - ay) * 180) / Math.PI
  c.pools.push(px, py, heading, poolLength, poolWidth, c.ground)
}

function beacon(c: VehicleContext, x: number, y: number, z: number, id: number): void {
  if (beaconOn(c.tick, id)) lamp(c, x, y, z, 0.3, 0.3, 0.26, id, 0.9, BEACON)
  else lbox(c.out, x, y, z, 0.3, 0.3, 0.26, BEACON_OFF, id)
}

// ---- dump bodies ---------------------------------------------------------------------------------

const SIDE_793 = [-6.8, 2.7, 3.1, 2.4, 3.1, 6.1, -6.9, 5.0]
const FLOOR_793 = [-6.7, 2.75, 3.0, 2.45, 3.0, 2.8, -6.7, 3.1]
const CANOPY_793 = [2.9, 5.85, 6.9, 6.2, 6.9, 6.45, 2.9, 6.2]

/** Rigid haul truck (230 t class): 13.4 m long, 8.6 m over the canopy, wheels of 3.6 m, cab on the left of the deck. */
export function haulTruck(c: VehicleContext, v: Readonly<Vehicle>): void {
  const id = v.id, col = v.color, out = c.out
  const dark = scale(col, 0.82)
  for (const [x, y, w] of [[-3.15, 3.4, 1.15], [3.15, 3.4, 1.15], [-2.75, -2.5, 2.1], [2.75, -2.5, 2.1]] as const) wheel(c, x, y, 1.8, w, id)
  lbox(out, 0, 0.2, 1.95, 2.3, 10.6, 1.2, DARK, id)
  lbox(out, 0, -2.5, 1.8, 4.6, 1.0, 1.0, DARK, id)
  lbox(out, 0, 6.45, 1.6, 6.6, 0.5, 0.75, DARK, id)
  lbox(out, 0.3, 5.15, 2.4, 3.2, 2.3, 1.95, col, id)
  lbox(out, 0.3, 6.32, 2.35, 2.7, 0.06, 1.5, DARK, id)
  lbox(out, 0, 5.15, 3.42, 7.6, 2.5, 0.3, col, id)
  lbox(out, 0, 6.38, 3.95, 7.4, 0.05, 0.05, REFLECTIVE, id)
  lbox(out, -2.35, 5.0, 4.55, 2.4, 2.4, 2.1, col, id)
  lbox(out, -2.35, 5.0, 4.9, 2.46, 2.46, 0.95, GLASS, id)
  lbox(out, -2.35, 5.0, 5.67, 2.56, 2.56, 0.14, dark, id)
  framePush()
  frameTranslate(-3.25, 6.0, 2.0)
  framePitch(52)
  lbox(out, 0, 0, 0, 0.75, 2.8, 0.08, DARK, id)
  framePop()
  headlights(c, [-2.2, 2.2], 6.72, 1.65, 0.36, id, 26, 9)
  beacon(c, -3.35, 6.4, 6.6, id)
  castBox(c.casters, 0, 0.5, 1.8, 7.6, 9.0, 3.6, c.ground)
  castBox(c.casters, -0.6, 5.0, 4.2, 6.4, 2.4, 2.8, c.ground)
  // Dump body: hinge at the rear of the chassis.
  framePush()
  frameTranslate(0, -4.6, 2.5)
  framePitch(v.bodyTiltDeg)
  frameTranslate(0, 4.6, -2.5)
  lprismX(out, -3.45, 3.45, FLOOR_793, 1, 1, 0, 0, dark, id)
  lprismX(out, 3.42, 3.7, SIDE_793, 1, 1, 0, 0, col, id)
  lprismX(out, -3.7, -3.42, SIDE_793, 1, 1, 0, 0, col, id)
  lbox(out, 0, 3.0, 4.3, 7.1, 0.3, 3.6, col, id)
  lprismX(out, -4.3, 4.3, CANOPY_793, 1, 1, 0, 0, col, id)
  lbox(out, 3.78, -1.8, 4.0, 0.14, 0.45, 2.6, dark, id)
  lbox(out, -3.78, -1.8, 4.0, 0.14, 0.45, 2.6, dark, id)
  if (v.load > 0.02) ltaper(out, 0, -1.7, 2.85, 3.4 + 2.7 * v.load, 6.7, 9.2, 2.6, 4.6, MUCK, id, 0, 0, 0.6, true)
  castBox(c.casters, 0, -1.9, 4.4, 7.4, 10.0, 3.6, c.ground)
  framePop()
}

const SIDE_740 = [-5.0, 1.45, 0.95, 1.45, 0.95, 3.35, -5.0, 2.95]
const FLOOR_740 = [-4.95, 1.45, 0.95, 1.45, 0.95, 1.65, -4.95, 1.65]

/** Articulated dump truck (36 to 41 t): 10.9 x 3.4 x 3.75 m, three axles. */
export function articulatedTruck(c: VehicleContext, v: Readonly<Vehicle>): void {
  const id = v.id, col = v.color, out = c.out
  const dark = scale(col, 0.82)
  for (const y of [3.6, -1.7, -3.4]) for (const x of [-1.32, 1.32]) wheel(c, x, y, 0.85, 0.72, id)
  lbox(out, 0, 3.0, 1.1, 1.3, 3.6, 0.7, DARK, id)
  lbox(out, 0, 4.05, 1.95, 2.6, 1.8, 1.15, col, id)
  lbox(out, 0, 4.97, 1.75, 2.2, 0.05, 0.7, DARK, id)
  lbox(out, 0, 2.4, 2.45, 2.2, 1.5, 1.8, col, id)
  lbox(out, 0, 2.4, 2.75, 2.26, 1.56, 0.9, GLASS, id)
  lbox(out, 0, 2.4, 3.42, 2.3, 1.62, 0.1, dark, id)
  lbox(out, 0, 1.25, 1.2, 0.8, 1.0, 0.8, DARK, id)
  lbox(out, 0, -2.5, 1.05, 1.3, 4.2, 0.6, DARK, id)
  headlights(c, [-0.9, 0.9], 4.98, 1.4, 0.22, id, 16, 5)
  beacon(c, -0.6, 2.4, 3.6, id)
  castBox(c.casters, 0, 3.3, 1.7, 2.6, 3.4, 2.8, c.ground)
  framePush()
  frameTranslate(0, -4.9, 1.6)
  framePitch(v.bodyTiltDeg)
  frameTranslate(0, 4.9, -1.6)
  lprismX(out, -1.55, 1.55, FLOOR_740, 1, 1, 0, 0, dark, id)
  lprismX(out, 1.5, 1.7, SIDE_740, 1, 1, 0, 0, col, id)
  lprismX(out, -1.7, -1.5, SIDE_740, 1, 1, 0, 0, col, id)
  lbox(out, 0, 0.9, 2.45, 3.4, 0.22, 2.0, col, id)
  if (v.load > 0.02) ltaper(out, 0, -2.0, 1.6, 2.1 + 1.4 * v.load, 3.0, 5.6, 1.2, 2.6, MUCK, id, 0, 0, 0.3, true)
  castBox(c.casters, 0, -2.0, 2.4, 3.4, 6.0, 2.0, c.ground)
  framePop()
}

// ---- excavator and loaders ----------------------------------------------------------------------

const TRACK_EXC = [-3.25, 0, 3.25, 0, 3.6, 1.5, -3.6, 1.5]
const BUCKET_EXC = [0, 0.4, 0.5, -1.6, 1.9, -1.95, 2.55, -0.7, 1.4, 0.65]

/** Large hydraulic excavator (200 t class): tracks of 7.2 m, house with counterweight, raised cab, boom 8.7 m, stick 3.9 m. */
export function excavator(c: VehicleContext, v: Readonly<Vehicle>): void {
  const id = v.id, col = v.color, out = c.out
  const dark = scale(col, 0.78)
  lprismX(out, 2.3, 3.6, TRACK_EXC, 1, 1, 0, 0, DARK, id)
  lprismX(out, -3.6, -2.3, TRACK_EXC, 1, 1, 0, 0, DARK, id)
  lbox(out, 0, 0, 1.15, 3.6, 3.4, 0.9, DARK, id)
  castBox(c.casters, 0, 0, 0.8, 7.2, 7.2, 1.5, c.ground)
  framePush()
  frameYaw(v.swingDeg)
  lbox(out, 0, 0, 1.75, 2.9, 2.9, 0.3, STEEL, id)
  lbox(out, 0, -0.7, 2.95, 5.2, 5.2, 2.1, col, id)
  lbox(out, 0, -3.75, 2.75, 5.3, 1.5, 1.75, dark, id)
  lbox(out, 1.5, -1.6, 4.4, 0.28, 0.28, 0.9, DARK, id)
  lbox(out, 1.0, -0.9, 4.05, 2.4, 2.8, 0.12, STEEL_LIGHT, id)
  lbox(out, -1.65, 1.35, 5.2, 1.9, 2.0, 2.4, col, id)
  lbox(out, -1.65, 1.35, 5.6, 1.96, 2.06, 1.0, GLASS, id)
  lbox(out, -1.65, 1.35, 6.45, 2.0, 2.1, 0.1, dark, id)
  headlights(c, [-1.2, -2.1], 2.42, 6.2, 0.25, id, 0, 0)
  beacon(c, -1.65, 0.6, 6.65, id)
  castBox(c.casters, 0, -1.2, 3.0, 5.3, 6.4, 2.3, c.ground)
  castBox(c.casters, -1.65, 1.35, 5.2, 1.9, 2.0, 2.4, c.ground)
  // Boom (two segments, like the bent boom of a real machine), stick and bucket.
  framePush()
  frameTranslate(0.55, 2.2, 3.3)
  framePitch(v.boomDeg + 22)
  lbox(out, 0, 2.5, 0, 1.25, 5.2, 1.4, col, id)
  lbox(out, 0.75, 1.6, -0.75, 0.32, 3.4, 0.32, STEEL_LIGHT, id)
  lbox(out, -0.75, 1.6, -0.75, 0.32, 3.4, 0.32, STEEL_LIGHT, id)
  castBox(c.casters, 0, 2.5, 0, 1.25, 5.2, 1.4, c.ground)
  frameTranslate(0, 5.0, 0)
  framePitch(-42)
  lbox(out, 0, 1.9, 0, 1.1, 3.9, 1.2, col, id)
  castBox(c.casters, 0, 1.9, 0, 1.1, 3.9, 1.2, c.ground)
  frameTranslate(0, 3.8, 0)
  framePitch(v.stickDeg + 20)
  lbox(out, 0, 1.95, 0, 0.9, 3.9, 0.95, col, id)
  lbox(out, 0, 1.2, 0.75, 0.3, 2.6, 0.3, STEEL_LIGHT, id)
  castBox(c.casters, 0, 1.95, 0, 0.9, 3.9, 0.95, c.ground)
  frameTranslate(0, 3.9, 0)
  framePitch(v.bucketDeg)
  lprismX(out, -1.35, 1.35, BUCKET_EXC, 1, 1, 0, 0, dark, id)
  lbox(out, 0, 2.5, -1.75, 2.5, 0.35, 0.2, DARK, id)
  castBox(c.casters, 0, 1.3, -0.7, 2.7, 2.4, 2.4, c.ground)
  framePop()
  framePop()
}

const BUCKET_LOADER = [-0.4, 1.3, 1.7, 0.35, 2.0, -1.05, -0.2, -1.15]

/** Large wheel loader: articulated frame, 4 wheels of 3.5 m, cab at 7.1 m, lift arms and a 5.7 m bucket. */
export function wheelLoader(c: VehicleContext, v: Readonly<Vehicle>): void {
  const id = v.id, col = v.color, out = c.out
  const dark = scale(col, 0.8)
  for (const y of [2.9, -3.7]) for (const x of [-2.15, 2.15]) wheel(c, x, y, 1.75, 1.4, id)
  lbox(out, 0, -3.3, 2.5, 3.0, 5.6, 2.3, col, id)
  lbox(out, 0, -6.35, 2.4, 3.3, 0.8, 2.0, dark, id)
  lbox(out, 0, -4.4, 3.85, 2.6, 2.6, 0.4, dark, id)
  lbox(out, 0.9, -4.8, 4.5, 0.28, 0.28, 0.9, DARK, id)
  lbox(out, 0, 2.3, 2.0, 2.4, 4.0, 1.5, col, id)
  lbox(out, 0, -0.6, 2.0, 1.4, 1.4, 1.2, DARK, id)
  lbox(out, 0, -0.9, 5.2, 2.5, 2.5, 3.0, col, id)
  lbox(out, 0, -0.9, 5.7, 2.56, 2.56, 1.3, GLASS, id)
  lbox(out, 0, -0.9, 6.85, 2.7, 2.7, 0.2, dark, id)
  headlights(c, [-1.0, 1.0], 0.38, 6.3, 0.3, id, 22, 8)
  beacon(c, 1.0, -1.5, 7.1, id)
  castBox(c.casters, 0, -2.0, 2.4, 4.4, 9.0, 3.4, c.ground)
  castBox(c.casters, 0, -0.9, 5.2, 2.5, 2.5, 3.0, c.ground)
  framePush()
  frameTranslate(0, 2.6, 3.2)
  framePitch(v.boomDeg)
  lbox(out, 1.15, 2.7, 0, 0.55, 5.6, 0.85, col, id)
  lbox(out, -1.15, 2.7, 0, 0.55, 5.6, 0.85, col, id)
  lbox(out, 0, 3.6, 0.2, 1.8, 0.4, 0.4, dark, id)
  castBox(c.casters, 0, 2.7, 0, 2.9, 5.6, 0.85, c.ground)
  frameTranslate(0, 5.4, 0)
  framePitch(v.bucketDeg - v.boomDeg)
  lprismX(out, -2.85, 2.85, BUCKET_LOADER, 1, 1, 0, 0, dark, id)
  lbox(out, 0, 2.05, -1.1, 5.6, 0.3, 0.12, DARK, id)
  castBox(c.casters, 0, 0.8, 0, 5.7, 2.4, 2.4, c.ground)
  framePop()
}

const TRACK_DOZER = [-2.3, 0, 2.1, 0, 2.6, 0.75, 0.3, 1.7, -2.6, 0.85]
const BLADE_DOZER = [-0.05, 0, 0.42, 0, 0.55, 1.05, 0.25, 2.15, -0.12, 2.15]

/** Large track-type dozer: tracks with the raised sprocket, SU blade of 4.8 m, ripper with one shank. */
export function dozer(c: VehicleContext, v: Readonly<Vehicle>): void {
  const id = v.id, col = v.color, out = c.out
  const dark = scale(col, 0.8)
  lprismX(out, 1.1, 1.85, TRACK_DOZER, 1, 1, 0, 0, DARK, id)
  lprismX(out, -1.85, -1.1, TRACK_DOZER, 1, 1, 0, 0, DARK, id)
  lbox(out, 0, 0.3, 1.55, 2.2, 4.0, 1.5, col, id)
  lbox(out, 0, -1.55, 1.9, 3.2, 1.7, 2.0, col, id)
  lbox(out, 0.7, 1.6, 2.6, 0.22, 0.22, 0.7, DARK, id)
  lbox(out, 0, -1.25, 3.4, 2.1, 1.9, 1.3, col, id)
  lbox(out, 0, -1.25, 3.45, 2.16, 1.96, 0.95, GLASS, id)
  lbox(out, 0, -1.25, 4.05, 2.3, 2.1, 0.1, dark, id)
  const bladeZ = v.bladeDown && v.moved ? 0 : 0.45
  lbox(out, 1.6, 2.3, 0.75 + bladeZ / 2, 0.3, 2.4, 0.35, DARK, id)
  lbox(out, -1.6, 2.3, 0.75 + bladeZ / 2, 0.3, 2.4, 0.35, DARK, id)
  lprismX(out, -2.4, 2.4, BLADE_DOZER, 1, 1, 3.45, bladeZ, col, id)
  lbox(out, 1.0, -3.0, 1.35, 0.25, 1.4, 0.3, DARK, id)
  lbox(out, -1.0, -3.0, 1.35, 0.25, 1.4, 0.3, DARK, id)
  lbox(out, 0, -3.75, 1.25, 2.2, 0.35, 0.4, DARK, id)
  framePush()
  frameTranslate(0, -4.05, 1.2)
  framePitch(-18)
  lbox(out, 0, 0, -0.4, 0.25, 0.4, 1.1, DARK, id)
  framePop()
  headlights(c, [-0.7, 0.7], 2.35, 2.4, 0.22, id, 14, 6)
  beacon(c, 0.8, -1.8, 4.25, id)
  castBox(c.casters, 0, -0.2, 1.6, 3.7, 5.2, 2.4, c.ground)
  castBox(c.casters, 0, -1.25, 3.4, 2.1, 1.9, 1.3, c.ground)
  castBox(c.casters, 0, 3.6, 1.1 + bladeZ, 4.8, 0.6, 2.2, c.ground)
}

const MOLDBOARD = [0, 0, 0.32, 0, 0.36, 0.72, 0.1, 0.88, -0.1, 0.7]

/** Motor grader: long frame, cab at the rear, tandem rear wheels and a 4.9 m moldboard turned 30 degrees. */
export function grader(c: VehicleContext, v: Readonly<Vehicle>): void {
  const id = v.id, col = v.color, out = c.out
  const dark = scale(col, 0.8)
  for (const x of [-1.3, 1.3]) {
    wheel(c, x, 4.7, 0.8, 0.6, id)
    wheel(c, x, -2.4, 0.8, 0.6, id)
    wheel(c, x, -4.05, 0.8, 0.6, id)
  }
  lbox(out, 0, 4.7, 1.0, 2.4, 0.4, 0.35, DARK, id)
  framePush()
  frameTranslate(0, 2.0, 1.45)
  framePitch(-4)
  lbox(out, 0, 0, 0, 0.75, 5.8, 0.65, col, id)
  framePop()
  lbox(out, 0, 5.2, 1.6, 1.0, 0.8, 0.9, col, id)
  lbox(out, 0, -3.3, 1.55, 2.4, 3.6, 1.5, col, id)
  lbox(out, 0, -3.3, 2.38, 2.2, 3.2, 0.16, dark, id)
  lbox(out, 0, -1.15, 2.4, 2.0, 1.8, 2.2, col, id)
  lbox(out, 0, -1.15, 2.75, 2.06, 1.86, 1.15, GLASS, id)
  lbox(out, 0, -1.15, 3.55, 2.2, 2.0, 0.12, dark, id)
  lbox(out, 0.7, -3.7, 2.7, 0.18, 0.18, 0.7, DARK, id)
  lbox(out, 0, -5.25, 0.9, 1.8, 0.3, 0.35, DARK, id)
  lbox(out, 0, 1.6, 0.95, 1.6, 2.2, 0.2, DARK, id)
  framePush()
  frameTranslate(0, 1.2, v.bladeDown && v.moved ? 0.04 : 0.3)
  frameYaw(32)
  lprismX(out, -2.45, 2.45, MOLDBOARD, 1, 1, 0, 0, STEEL, id)
  castBox(c.casters, 0, 0.15, 0.45, 4.9, 0.4, 0.9, c.ground)
  framePop()
  headlights(c, [-0.5, 0.5], 5.62, 1.7, 0.2, id, 14, 5)
  beacon(c, 0.7, -1.15, 3.75, id)
  castBox(c.casters, 0, 2.0, 1.3, 1.0, 6.0, 1.0, c.ground)
  castBox(c.casters, 0, -2.6, 1.6, 2.4, 5.2, 2.3, c.ground)
}

// ---- trucks and support vehicles -----------------------------------------------------------------

const TANK = OCT

/** Water truck on a 777 chassis: tank of about 4 x 7 m, spray bar at the rear and a spray while it travels. */
export function waterTruck(c: VehicleContext, v: Readonly<Vehicle>): void {
  const id = v.id, col = v.color, out = c.out
  const dark = scale(col, 0.82)
  for (const [x, y, w] of [[-2.6, 3.2, 1.0], [2.6, 3.2, 1.0], [-2.35, -2.6, 1.8], [2.35, -2.6, 1.8]] as const) wheel(c, x, y, 1.4, w, id)
  lbox(out, 0, 0, 1.6, 2.0, 9.6, 1.0, DARK, id)
  lbox(out, 0, 5.4, 1.35, 5.4, 0.45, 0.6, DARK, id)
  lbox(out, 0.3, 4.6, 2.0, 2.8, 2.0, 1.7, col, id)
  lbox(out, 0, 4.6, 2.95, 6.2, 2.2, 0.26, col, id)
  lbox(out, -2.0, 4.5, 3.95, 2.0, 2.0, 1.75, col, id)
  lbox(out, -2.0, 4.5, 4.2, 2.06, 2.06, 0.8, GLASS, id)
  lbox(out, -2.0, 4.5, 4.86, 2.14, 2.14, 0.12, dark, id)
  lprismY(out, -5.0, 2.6, TANK, 2.15, 1.3, 0, 3.65, WHITE, id)
  lbox(out, 0, -0.9, 5.0, 2.4, 6.0, 0.08, STEEL_LIGHT, id)
  lbox(out, 0, -5.35, 1.0, 4.8, 0.18, 0.18, STEEL, id)
  for (const x of [-1.8, 0, 1.8]) lbox(out, x, -5.45, 0.85, 0.2, 0.2, 0.2, STEEL, id)
  headlights(c, [-1.8, 1.8], 5.66, 1.35, 0.3, id, 22, 8)
  beacon(c, -2.6, 5.2, 5.0, id)
  castBox(c.casters, 0, -0.3, 2.3, 5.8, 10.6, 4.4, c.ground)
  if (v.spray && v.moved) {
    // Three fans of water behind the bar; their opacity changes a little every tick.
    const flicker = ((c.tick * 7 + id) % 5) / 40
    for (const [x, yaw] of [[-2.4, -25], [0, 0], [2.4, 25]] as const) {
      frameToWorld(x, -6.8, 0.6)
      c.puffs.push(frameOut[0], frameOut[1], frameOut[2], 2.8, 2.6, 1.1, yaw, 0.32 + flicker, 1)
    }
  }
}

/** Pickup 4x4: white, reflective band, whip pole of 3.2 m above the bed with an orange flag, amber beacon. */
export function pickup(c: VehicleContext, v: Readonly<Vehicle>): void {
  const id = v.id, col = v.color, out = c.out
  for (const y of [1.65, -1.55]) for (const x of [-0.8, 0.8]) wheel(c, x, y, 0.4, 0.28, id)
  lbox(out, 0, 0.05, 0.78, 1.9, 5.2, 0.62, col, id)
  lbox(out, 0, 0.05, 0.72, 1.92, 4.9, 0.09, RED, id)
  lbox(out, 0, 2.55, 0.62, 1.7, 0.12, 0.3, DARK, id)
  ltaper(out, 0, 0.45, 1.09, 1.32, 1.84, 2.4, 1.8, 2.3, col, id, 0, 0, -0.03, true)
  ltaper(out, 0, 0.41, 1.32, 1.74, 1.8, 2.3, 1.62, 1.75, GLASS, id, 0, 0, -0.12, true)
  lbox(out, 0, 0.29, 1.77, 1.64, 1.76, 0.06, col, id)
  lbox(out, 0.91, -1.55, 1.27, 0.08, 1.95, 0.36, col, id)
  lbox(out, -0.91, -1.55, 1.27, 0.08, 1.95, 0.36, col, id)
  lbox(out, 0, -2.5, 1.27, 1.9, 0.08, 0.36, col, id)
  headlights(c, [-0.65, 0.65], 2.62, 0.95, 0.18, id, 14, 5)
  beacon(c, 0, 0.45, 1.93, id)
  if (v.whip) {
    lbox(out, -0.82, -2.35, 1.45 + 1.6, 0.05, 0.05, 3.2, ORANGE, id)
    lbox(out, -0.82, -2.68, 4.38, 0.02, 0.62, 0.4, ORANGE, id)
  }
  castBox(c.casters, 0, 0.05, 0.9, 1.9, 5.2, 1.0, c.ground)
  castBox(c.casters, 0, 0.4, 1.45, 1.8, 2.2, 0.6, c.ground)
}

/** Crew bus: 12 x 2.5 x 3.3 m, white with a band and a row of windows. */
export function bus(c: VehicleContext, v: Readonly<Vehicle>): void {
  const id = v.id, col = v.color, out = c.out
  for (const y of [4.2, -3.6]) for (const x of [-1.05, 1.05]) wheel(c, x, y, 0.52, 0.32, id)
  lbox(out, 0, 0, 1.05, 2.5, 12, 1.1, col, id)
  lbox(out, 0, 0, 1.25, 2.52, 11.6, 0.14, [40, 90, 160], id)
  lbox(out, 0, -0.1, 2.05, 2.53, 11.4, 0.9, GLASS, id)
  lbox(out, 0, 5.9, 2.05, 2.5, 0.2, 0.9, col, id)
  lbox(out, 0, -5.9, 2.05, 2.5, 0.2, 0.9, col, id)
  lbox(out, 0, 0, 2.85, 2.5, 12, 0.7, col, id)
  lbox(out, 0, 5.95, 2.0, 2.3, 0.12, 1.3, GLASS, id)
  headlights(c, [-0.9, 0.9], 6.03, 0.85, 0.22, id, 16, 5)
  castBox(c.casters, 0, 0, 1.75, 2.5, 12, 2.9, c.ground)
}

/** Fuel and lube truck: cab, horizontal tank and a hose cabinet at the rear. */
export function fuelTruck(c: VehicleContext, v: Readonly<Vehicle>): void {
  const id = v.id, col = v.color, out = c.out
  for (const y of [3.2, -1.7, -2.9]) for (const x of [-1.0, 1.0]) wheel(c, x, y, 0.52, 0.4, id)
  lbox(out, 0, 0, 1.0, 1.2, 8.6, 0.4, DARK, id)
  lbox(out, 0, 3.4, 1.95, 2.45, 2.0, 2.1, col, id)
  lbox(out, 0, 3.55, 2.45, 2.5, 1.7, 0.85, GLASS, id)
  lbox(out, 0, 4.42, 0.95, 2.45, 0.2, 0.4, DARK, id)
  lprismY(out, -3.3, 2.1, TANK, 1.22, 1.02, 0, 2.25, STEEL_LIGHT, id)
  lbox(out, 0, -0.6, 2.25, 2.46, 0.25, 2.1, col, id)
  lbox(out, 0, -3.9, 1.85, 2.4, 1.0, 1.6, col, id)
  lbox(out, 0, -4.42, 1.85, 2.2, 0.04, 1.3, STEEL, id)
  headlights(c, [-0.9, 0.9], 4.43, 1.3, 0.2, id, 16, 5)
  beacon(c, 0.6, 3.4, 3.15, id)
  castBox(c.casters, 0, 0, 1.8, 2.5, 9, 2.7, c.ground)
}

/** Vibratory roller: front drum, rear module on two wheels, ROPS canopy. */
export function roller(c: VehicleContext, v: Readonly<Vehicle>): void {
  const id = v.id, col = v.color, out = c.out
  lprismX(out, -1.07, 1.07, OCT, 0.78, 0.78, 2.4, 0.78, STEEL_LIGHT, id)
  lbox(out, 1.17, 2.4, 1.0, 0.12, 1.5, 1.3, col, id)
  lbox(out, -1.17, 2.4, 1.0, 0.12, 1.5, 1.3, col, id)
  lbox(out, 0, 2.4, 1.75, 2.46, 1.5, 0.3, col, id)
  lbox(out, 0, 1.1, 1.3, 0.9, 1.4, 0.6, DARK, id)
  for (const x of [-0.85, 0.85]) wheel(c, x, -1.7, 0.78, 0.62, id)
  lbox(out, 0, -1.3, 1.6, 2.1, 3.2, 1.3, col, id)
  lbox(out, 0, -0.3, 2.45, 0.6, 0.6, 0.4, DARK, id)
  for (const [x, y] of [[-0.85, 0.3], [0.85, 0.3], [-0.85, -1.1], [0.85, -1.1]] as const) lbox(out, x, y, 2.75, 0.08, 0.08, 1.0, DARK, id)
  lbox(out, 0, -0.4, 3.28, 1.9, 1.7, 0.08, col, id)
  beacon(c, 0, -0.4, 3.45, id)
  headlights(c, [-0.8, 0.8], 3.2, 1.9, 0.15, id, 10, 4)
  castBox(c.casters, 0, 0.3, 1.3, 2.4, 6.0, 2.2, c.ground)
}

/** Dust raised by a fast truck on a dry road: three puffs that grow behind it. */
export function dustTrail(c: VehicleContext, length: number, width: number, strength: number): void {
  for (let i = 0; i < 3; i++) {
    const back = -length / 2 - 3 - i * 6
    const s = 1 + i * 0.45
    frameToWorld(0, back, 1.2 + i * 0.8)
    c.puffs.push(frameOut[0], frameOut[1], frameOut[2], width * s, 6 * s, 2.6 * s, 0, strength * (0.3 - i * 0.07), 0)
  }
}

/** Draws a vehicle of any kind in the current frame. */
export function vehicleModel(c: VehicleContext, v: Readonly<Vehicle>): void {
  switch (v.kind) {
    case 'haul_truck': haulTruck(c, v); break
    case 'excavator': excavator(c, v); break
    case 'pickup': pickup(c, v); break
    case 'articulated_truck': articulatedTruck(c, v); break
    case 'wheel_loader': wheelLoader(c, v); break
    case 'dozer': dozer(c, v); break
    case 'grader': grader(c, v); break
    case 'water_truck': waterTruck(c, v); break
    case 'roller': roller(c, v); break
    case 'bus': bus(c, v); break
    case 'fuel_truck': fuelTruck(c, v); break
  }
}

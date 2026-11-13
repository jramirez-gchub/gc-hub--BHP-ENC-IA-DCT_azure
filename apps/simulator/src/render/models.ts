/**
 * Scene builders. The static scene (terrain, props, zone cones) is built once per world; its prop shadows once
 * per look. The dynamic scene (persons, vehicles, their shadows, wet road, light pools, dust and spray) is built
 * once per world revision and shared by every camera.
 */
import type { Rgb } from '../scenario/schema.ts'
import { createRng, deriveSeed, RNG_STREAM } from '../world/rng.ts'
import { WET_DRY_SEC } from '../world/world.ts'
import type { World } from '../world/world.ts'
import type { LookParams } from './looks.ts'
import { TOWER_LAMP_Z } from './looks.ts'
import { pushPerson } from './people.ts'
import { pushCone, pushProp } from './props.ts'
import {
  beginGroup, clearFaces, createCasters, createFaceList, endGroup, FACE_DECAL, FACE_EMISSIVE, FACE_TRANSLUCENT,
  frameReset, framePitch, lbox, projectCasters, pushGroundRect,
} from './shapes.ts'
import type { Casters, FaceList } from './shapes.ts'
import { buildBenches, buildBerms, buildGround, buildHorizon, buildPiles, buildRamps, buildRoads } from './terrain.ts'
import type { TerrainContext } from './terrain.ts'
import { dustTrail, vehicleModel } from './vehicles.ts'
import type { VehicleContext } from './vehicles.ts'

export { TILE_M } from './terrain.ts'

export interface StaticScene {
  readonly faces: FaceList
  /** Lamp heads of the light towers: x, y, z per tower. */
  readonly towers: Float64Array
  /** Halos of the tower lamps: x, y, z, radius, r, g, b per lamp. */
  readonly halos: Float64Array
  readonly haloCount: number
  /** Shadow casters of the props. */
  readonly casters: Casters
}

export interface DynamicScene {
  readonly faces: FaceList
  /** Shadows of the actors. */
  readonly decals: FaceList
  /** Wet road and light pools. */
  readonly marks: FaceList
  /** Dust and spray. */
  readonly veils: FaceList
  halos: Float64Array
  haloCount: number
  readonly casters: Casters
}

/** Light towers cast shadows of the actors at night within this distance (meters). */
const TOWER_SHADOW_RANGE_M = 26
const DUST: Rgb = [206, 186, 156]
const SPRAY: Rgb = [226, 234, 240]
const WET: Rgb = [168, 160, 156]
const POOL: Rgb = [92, 86, 70]

/** Builds terrain, props and zone cones. Uses its own random stream of the world seed. */
export function buildStaticScene(world: World): StaticScene {
  const faces = createFaceList(16384)
  const casters = createCasters(128)
  const towers: number[] = []
  const halos: number[] = []
  const seed = deriveSeed(world.seed, RNG_STREAM.terrain)
  const rng = createRng(seed)
  const lamps: number[] = []
  for (const prop of world.props) if (prop.kind === 'light_tower') lamps.push(prop.x, prop.y, TOWER_LAMP_Z)
  const cameras: number[] = []
  for (const c of world.cameras) cameras.push(c.x, c.y, c.height)
  const ctx: TerrainContext = { faces, rng, seed, lamps, casters, cameras }
  const terrain = world.terrain
  buildGround(ctx, terrain)
  buildRoads(ctx, terrain)
  buildBerms(ctx, terrain)
  buildBenches(ctx, terrain)
  buildRamps(ctx, terrain)
  buildPiles(ctx, terrain)
  buildHorizon(ctx, terrain)
  const out = { faces, casters, towers, halos }
  for (const prop of world.props) pushProp(out, prop, seed)
  for (const zone of world.zones) {
    if (!zone.cones) continue
    beginGroup(faces)
    for (const [x, y] of zone.polygon) pushCone(faces, x, y, 0)
    endGroup(faces)
  }
  return {
    faces, casters,
    towers: Float64Array.from(towers),
    halos: Float64Array.from(halos),
    haloCount: halos.length / 7,
  }
}

/** Shadows of the props for a look (the sun direction changes with the look). */
export function buildStaticDecals(_world: World, scene: StaticScene, look: LookParams, out: FaceList): void {
  clearFaces(out)
  if (look.shadow[0] >= 0.99 && look.shadow[1] >= 0.99) return
  beginGroup(out)
  projectCasters(scene.casters, out, look.sun, null, 0, 1, [0, 0, 0])
  endGroup(out)
}

export function createDynamicScene(): DynamicScene {
  return {
    faces: createFaceList(4096),
    decals: createFaceList(1024),
    marks: createFaceList(256),
    veils: createFaceList(128),
    halos: new Float64Array(0),
    haloCount: 0,
    casters: createCasters(256),
  }
}

/** Writes the faces of every person and vehicle, their shadows, the wet road, light pools, dust and spray. */
export function buildDynamicScene(world: World, scene: StaticScene, look: LookParams, d: DynamicScene): void {
  clearFaces(d.faces)
  clearFaces(d.decals)
  clearFaces(d.marks)
  clearFaces(d.veils)
  d.casters.count = 0
  const vc: VehicleContext = {
    out: d.faces, casters: d.casters, ground: 0, tick: world.tick, halos: [], pools: [], puffs: [], headlights: look.headlights,
  }
  for (const p of world.persons) {
    beginGroup(d.faces)
    pushPerson(d.faces, d.casters, p, world.heightAt(p.x, p.y), world.timeSec)
    endGroup(d.faces)
  }
  for (const v of world.vehicles) {
    const h = (v.heading * Math.PI) / 180
    const fx = Math.sin(h), fy = Math.cos(h)
    const z = world.heightAt(v.x, v.y)
    // Pitch from the ground under the front and the rear axles: vehicles follow ramps.
    const zf = world.heightAt(v.x + fx * 3, v.y + fy * 3), zb = world.heightAt(v.x - fx * 3, v.y - fy * 3)
    vc.ground = z
    beginGroup(d.faces)
    frameReset(v.x, v.y, z, v.heading)
    if (zf !== zb) framePitch((Math.atan2(zf - zb, 6) * 180) / Math.PI)
    vehicleModel(vc, v)
    // Dust behind a fast truck on a dry road.
    if (v.moved && v.speed > 4 && v.kind !== 'water_truck' && v.kind !== 'pickup' && !world.isWet(v.x, v.y)) {
      const big = v.kind === 'haul_truck'
      dustTrail(vc, big ? 13 : 9, big ? 8 : 4, Math.min(1, (v.speed - 4) / 6))
    }
    endGroup(d.faces)
  }
  // Shadows: the sun by day and at dusk; the towers at night.
  beginGroup(d.decals)
  projectCasters(d.casters, d.decals, look.sun, null, 0, 1, [0, 0, 0])
  if (look.towerLight > 1) projectCasters(d.casters, d.decals, null, scene.towers, TOWER_SHADOW_RANGE_M, 0.75, [60, 58, 64])
  endGroup(d.decals)
  buildMarks(world, vc, look, d.marks)
  buildVeils(vc, d.veils)
  const halos = [...vc.halos]
  d.halos = Float64Array.from(halos)
  d.haloCount = halos.length / 7
}

function buildMarks(world: World, vc: VehicleContext, look: LookParams, out: FaceList): void {
  const w = world.wetTrail
  const now = world.timeSec
  beginGroup(out)
  for (let i = 0; i < w.count; i++) {
    const o = i * 4
    const age = now - w.data[o + 3]
    if (age > WET_DRY_SEC || age < 0) continue
    const x = w.data[o], y = w.data[o + 1]
    pushGroundRect(out, x, y, 7.5, 5.5, w.data[o + 2], world.heightAt(x, y) + 0.03, WET, 0, FACE_DECAL)
    out.alpha[out.count - 1] = 1 - age / WET_DRY_SEC
  }
  endGroup(out)
  // Light pools of the headlights only at night (at dusk the daylight hides them).
  if (!look.headlights || look.towerLight <= 1) return
  beginGroup(out)
  for (let i = 0; i < vc.pools.length; i += 6) {
    const [x, y, heading, length, width, z] = vc.pools.slice(i, i + 6)
    pushGroundRect(out, x, y, width, length, heading, z + 0.03, POOL, 0, FACE_DECAL | FACE_EMISSIVE)
    out.alpha[out.count - 1] = 0.8
  }
  endGroup(out)
}

function buildVeils(vc: VehicleContext, out: FaceList): void {
  for (let i = 0; i < vc.puffs.length; i += 9) {
    const [x, y, z, sx, sy, sz, yaw, alpha, kind] = vc.puffs.slice(i, i + 9)
    beginGroup(out)
    const from = out.count
    frameReset(x, y, z, yaw)
    lbox(out, 0, 0, 0, sx, sy, sz, kind === 1 ? SPRAY : DUST)
    for (let f = from; f < out.count; f++) {
      out.flags[f] |= FACE_TRANSLUCENT
      out.alpha[f] = alpha
    }
    endGroup(out)
  }
}

/**
 * Inventory of the models: face count and drawn size of every vehicle kind, prop kind and a person, each built
 * alone at the origin (heading 0: x east = right, y north = forward). The `faces` command and the tests use it.
 */
import { PROP_KINDS, VEHICLE_KINDS } from '../scenario/schema.ts'
import type { PropKind, VehicleKind } from '../scenario/schema.ts'
import { createPerson, createVehicle } from '../world/actors.ts'
import { createRng } from '../world/rng.ts'
import type { Person, Vehicle } from '../world/types.ts'
import { pushPerson } from './people.ts'
import { pushProp } from './props.ts'
import { clearFaces, createCasters, createFaceList, frameReset } from './shapes.ts'
import type { FaceList } from './shapes.ts'
import { vehicleModel } from './vehicles.ts'
import type { VehicleContext } from './vehicles.ts'

export interface ModelInfo {
  faces: number
  /** Size of the bounding box of the faces: x (right), y (forward), z (up), meters. */
  size: [number, number, number]
  /** Lowest z of the faces. */
  minZ: number
}

function measure(list: FaceList): ModelInfo {
  let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity
  const v = list.verts
  for (let o = 0; o < list.count * 12; o += 3) {
    minX = Math.min(minX, v[o]); maxX = Math.max(maxX, v[o])
    minY = Math.min(minY, v[o + 1]); maxY = Math.max(maxY, v[o + 1])
    minZ = Math.min(minZ, v[o + 2]); maxZ = Math.max(maxZ, v[o + 2])
  }
  return { faces: list.count, size: [maxX - minX, maxY - minY, maxZ - minZ], minZ }
}

/** A vehicle of `kind` at the origin, standing (no travel), heading north. */
export function sampleVehicle(kind: VehicleKind, id = 7, overrides: Partial<Vehicle> = {}): Vehicle {
  const v = createVehicle({ id, kind, route: { points: [[0, 0]], loop: false, pauseSec: 0 }, speed: 0, heading: 0, whip: true, spray: true, bladeDown: true })
  return Object.assign(v, overrides)
}

/** Builds one vehicle into `out` (cleared first) and returns the context used. */
export function buildVehicle(v: Readonly<Vehicle>, out: FaceList, headlights = false, tick = 0): VehicleContext {
  clearFaces(out)
  const c: VehicleContext = { out, casters: createCasters(16), ground: 0, tick, halos: [], pools: [], puffs: [], headlights }
  frameReset(v.x, v.y, 0, v.heading)
  vehicleModel(c, v)
  return c
}

export function samplePerson(overrides: Partial<Person> = {}): Person {
  const p = createPerson({ id: 5, route: { points: [[0, 0]], loop: false, pauseSec: 0 }, speed: 0, heading: 0, helmet: true, vest: true, phone: false, role: 'worker' }, createRng(1))
  return Object.assign(p, overrides)
}

export function vehicleInfo(kind: VehicleKind): ModelInfo {
  const out = createFaceList(512)
  buildVehicle(sampleVehicle(kind), out)
  return measure(out)
}

export function propInfo(kind: PropKind): ModelInfo {
  const out = createFaceList(256)
  pushProp({ faces: out, casters: createCasters(8), towers: [], halos: [] }, { kind, x: 0, y: 0, rotationDeg: 0 }, 1)
  return measure(out)
}

export function personInfo(overrides: Partial<Person> = {}): ModelInfo {
  const out = createFaceList(256)
  pushPerson(out, createCasters(4), samplePerson(overrides), 0, 0)
  return measure(out)
}

/** Face counts of every model, for the `faces` command and the documentation. */
export function minimalFaceCounts(): { vehicles: Record<string, number>, props: Record<string, number>, person: Record<string, number> } {
  const vehicles: Record<string, number> = {}
  for (const k of VEHICLE_KINDS) vehicles[k] = vehicleInfo(k).faces
  const props: Record<string, number> = {}
  for (const k of PROP_KINDS) props[k] = propInfo(k).faces
  return {
    vehicles,
    props,
    person: {
      worker: personInfo().faces,
      flagger: personInfo({ role: 'flagger' }).faces,
      surveyor: personInfo({ role: 'surveyor' }).faces,
      rodman: personInfo({ role: 'rodman' }).faces,
    },
  }
}

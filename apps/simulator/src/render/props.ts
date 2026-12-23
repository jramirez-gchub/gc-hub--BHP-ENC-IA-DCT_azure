/**
 * Props of the work front (static): cones, delineators, barriers, wheel chocks, signs, light towers, office
 * containers, portable toilets, generators and boulders. Sizes from `06_investigacion_faena.md` sections 3.3 and 3.4.
 */
import type { PropConfig } from '../scenario/schema.ts'
import { TOWER_LAMP_Z } from './looks.ts'
import {
  BLUE_TOILET, CONCRETE, DARK, GLASS, LAMP, ORANGE, RED, REFLECTIVE, rockColor, scale, STEEL, STEEL_LIGHT, TYRE, WHITE,
} from './palette.ts'
import {
  beginGroup, castBox, endGroup, FACE_EMISSIVE, frameReset, framePitch, framePop, framePush, frameTranslate, lbox,
  lfrustum, lprismX, lprismY, OCT,
} from './shapes.ts'
import type { Casters, FaceList } from './shapes.ts'

/** Outer size of each prop (width x, depth y, height z) in meters: tests check the drawn size against it. */
export const PROP_DIMENSIONS: Readonly<Record<PropConfig['kind'], readonly [number, number, number]>> = {
  cone: [0.42, 0.42, 0.7],
  container: [3.1, 6.2, 2.75],
  light_tower: [2.4, 3.6, 9.0],
  sign: [1.2, 0.12, 2.45],
  speed_sign: [0.9, 0.1, 2.55],
  delineator: [0.36, 0.36, 1.15],
  barrier: [0.6, 3.0, 0.8],
  wheel_chock: [0.6, 0.9, 0.6],
  toilet: [1.25, 1.25, 2.35],
  generator: [1.2, 3.0, 2.3],
  boulder: [1.8, 1.8, 1.3],
}

export interface PropOutput {
  readonly faces: FaceList
  readonly casters: Casters
  /** Lamp heads of the light towers (x, y, z), for the lighting. */
  readonly towers: number[]
  /** Halos: x, y, z, radius, r, g, b per lamp. */
  readonly halos: number[]
}

const BARRIER = [-0.3, 0, 0.3, 0, 0.3, 0.08, 0.1, 0.3, 0.075, 0.8, -0.075, 0.8, -0.1, 0.3, -0.3, 0.08]
const CHOCK = [-0.45, 0, 0.45, 0, -0.45, 0.6]

export function pushCone(out: FaceList, x: number, y: number, rot: number): void {
  frameReset(x, y, 0, rot)
  lbox(out, 0, 0, 0.02, 0.42, 0.42, 0.04, ORANGE, 0, 0, true)
  lfrustum(out, 0, 0, 0.04, 0.36, 0.15, 0.09, 6, ORANGE, 0, 0, 0)
  lfrustum(out, 0, 0, 0.36, 0.5, 0.09, 0.065, 6, REFLECTIVE, 0, 0, 0)
  lfrustum(out, 0, 0, 0.5, 0.7, 0.065, 0.02, 6, ORANGE, 0, 0, 2)
}

/** Adds one prop and its shadow casters. One group per prop. */
export function pushProp(o: PropOutput, prop: Readonly<PropConfig>, seed: number): void {
  const { faces: out, casters } = o
  const { x, y, rotationDeg: rot } = prop
  beginGroup(out)
  frameReset(x, y, 0, rot)
  switch (prop.kind) {
    case 'cone':
      pushCone(out, x, y, rot)
      break
    case 'delineator': {
      const c = prop.color ?? RED
      lbox(out, 0, 0, 0.04, 0.36, 0.36, 0.08, DARK, 0, 0, true)
      lbox(out, 0, 0, 0.35, 0.09, 0.09, 0.55, c, 0, 0, true)
      lbox(out, 0, 0, 0.72, 0.09, 0.09, 0.2, WHITE, 0, 0, true)
      lbox(out, 0, 0, 0.98, 0.09, 0.09, 0.32, c, 0, 0, true)
      castBox(casters, 0, 0, 0.57, 0.12, 0.12, 1.14, 0)
      break
    }
    case 'barrier':
      lprismY(out, -1.5, 1.5, BARRIER, 1, 1, 0, 0, prop.color ?? CONCRETE, 0, 0, 3)
      castBox(casters, 0, 0, 0.35, 0.45, 3.0, 0.7, 0)
      break
    case 'wheel_chock':
      lprismX(out, -0.3, 0.3, CHOCK, 1, 1, 0, 0, prop.color ?? [236, 190, 30], 0, 0, 3)
      break
    case 'sign': {
      lbox(out, 0, 0, 1.0, 0.1, 0.1, 2.0, STEEL, 0, 0, true)
      lbox(out, 0, 0.06, 2.0, 1.2, 0.06, 0.9, prop.color ?? [240, 205, 30])
      lbox(out, 0, 0.09, 2.0, 1.0, 0.02, 0.7, scale(prop.color ?? [240, 205, 30], 0.82))
      castBox(casters, 0, 0.06, 2.0, 1.2, 0.06, 0.9, 0)
      castBox(casters, 0, 0, 1.0, 0.1, 0.1, 2.0, 0)
      break
    }
    case 'speed_sign': {
      lbox(out, 0, 0, 1.05, 0.08, 0.08, 2.1, STEEL, 0, 0, true)
      lprismY(out, 0.03, 0.07, OCT, 0.45, 0.45, 0, 2.08, prop.color ?? RED)
      lprismY(out, 0.07, 0.09, OCT, 0.34, 0.34, 0, 2.08, WHITE)
      lbox(out, 0, 0.1, 2.08, 0.28, 0.01, 0.16, DARK)
      castBox(casters, 0, 0.05, 2.08, 0.9, 0.06, 0.9, 0)
      castBox(casters, 0, 0, 1.05, 0.08, 0.08, 2.1, 0)
      break
    }
    case 'container': {
      const c = prop.color ?? [200, 70, 50]
      lbox(out, 0, 0, 1.3, 2.44, 6.1, 2.6, c, 0, 0, true)
      lbox(out, 0, 0, 2.66, 2.54, 6.2, 0.12, scale(c, 0.85))
      lbox(out, 1.235, 1.6, 1.05, 0.04, 0.95, 2.0, scale(c, 0.7), 0, 0, true)
      lbox(out, 1.235, -0.6, 1.55, 0.04, 1.4, 0.9, GLASS)
      lbox(out, 1.235, -2.3, 1.55, 0.04, 1.0, 0.9, GLASS)
      lbox(out, -1.35, 0.4, 1.9, 0.3, 0.9, 0.6, STEEL_LIGHT)
      lbox(out, 1.52, 1.6, 0.12, 0.6, 1.2, 0.24, STEEL, 0, 0, true)
      castBox(casters, 0, 0, 1.35, 2.5, 6.2, 2.7, 0)
      break
    }
    case 'toilet': {
      const c = prop.color ?? BLUE_TOILET
      lbox(out, 0, 0, 1.12, 1.2, 1.2, 2.24, c, 0, 0, true)
      lbox(out, 0, 0, 2.3, 1.28, 1.28, 0.1, WHITE)
      lbox(out, 0, 0.615, 1.05, 0.8, 0.03, 1.9, scale(c, 0.8))
      castBox(casters, 0, 0, 1.15, 1.25, 1.25, 2.3, 0)
      break
    }
    case 'generator': {
      const c = prop.color ?? [220, 220, 214]
      lbox(out, 0, 0, 0.08, 1.3, 3.1, 0.16, DARK, 0, 0, true)
      lbox(out, 0, 0, 1.0, 1.2, 3.0, 1.65, c)
      lbox(out, 0.61, -0.6, 1.0, 0.03, 1.2, 1.0, STEEL_LIGHT)
      lbox(out, -0.3, -1.1, 2.05, 0.16, 0.16, 0.5, DARK)
      castBox(casters, 0, 0, 0.95, 1.2, 3.0, 1.85, 0)
      break
    }
    case 'boulder': {
      const c = prop.color ?? rockColor(x, y, 1, seed)
      lfrustum(out, 0, 0, -0.1, 0.8, 0.95, 0.55, 6, c, 0, 0, 2, 0.4)
      framePush()
      frameTranslate(0.2, -0.1, 0.7)
      framePitch(18)
      lfrustum(out, 0, 0, 0, 0.55, 0.55, 0.22, 5, scale(c, 1.06), 0, 0, 2, 1.1)
      framePop()
      castBox(casters, 0, 0, 0.6, 1.4, 1.4, 1.2, 0)
      break
    }
    case 'light_tower': {
      // Trailer, outriggers, telescopic mast and a head with 4 lamps tilted down.
      const c = prop.color ?? [236, 190, 30]
      lbox(out, 0, 0, 0.95, 1.3, 2.1, 1.25, c, 0, 0, true)
      lbox(out, 0, 0, 1.62, 1.36, 2.16, 0.1, scale(c, 0.85))
      lbox(out, 0, 1.55, 0.55, 0.12, 1.2, 0.12, DARK, 0, 0, true)
      for (const sx of [-0.7, 0.7]) lprismX(out, sx - 0.12, sx + 0.12, OCT, 0.3, 0.3, -0.2, 0.3, TYRE, 0, 0, sx > 0 ? 2 : 1)
      for (const [ox, oy] of [[-1.0, 0.8], [1.0, 0.8], [-1.0, -0.8], [1.0, -0.8]] as const) lbox(out, ox, oy, 0.25, 0.7, 0.1, 0.08, DARK, 0, 0, true)
      lbox(out, 0, -0.6, 4.6, 0.24, 0.24, 6.0, STEEL_LIGHT, 0, 0, true)
      lbox(out, 0, -0.6, 8.0, 0.16, 0.16, 1.2, STEEL_LIGHT, 0, 0, true)
      lbox(out, 0, -0.6, TOWER_LAMP_Z, 2.0, 0.12, 0.1, DARK)
      for (const [lx, lz] of [[-0.55, 0.32], [0.55, 0.32], [-0.55, -0.12], [0.55, -0.12]] as const) {
        framePush()
        frameTranslate(lx, -0.45, TOWER_LAMP_Z + lz)
        framePitch(-22)
        lbox(out, 0, 0, 0, 0.5, 0.14, 0.38, DARK)
        lbox(out, 0, 0.08, 0, 0.44, 0.03, 0.32, LAMP, 0, FACE_EMISSIVE)
        framePop()
      }
      const a = (rot * Math.PI) / 180
      // Lamp head in world coordinates (the head sits 0.6 m behind the trailer center).
      const hx = x - Math.sin(a) * 0.6, hy = y - Math.cos(a) * 0.6
      o.towers.push(hx, hy, TOWER_LAMP_Z)
      o.halos.push(hx + Math.sin(a) * 0.2, hy + Math.cos(a) * 0.2, TOWER_LAMP_Z + 0.1, 2.6, LAMP[0], LAMP[1], LAMP[2])
      castBox(casters, 0, 0, 0.95, 1.3, 2.1, 1.3, 0)
      castBox(casters, 0, -0.6, 4.6, 0.24, 0.24, 8.4, 0)
      castBox(casters, 0, -0.5, TOWER_LAMP_Z, 2.0, 0.4, 0.9, 0)
      break
    }
  }
  endGroup(out)
}

/** Light and color parameters of each ambient look. */
import type { LookName, Rgb } from '../scenario/schema.ts'

export interface LookParams {
  readonly ambient: number
  readonly diffuse: number
  /** Unit vector toward the sun (or the moon). */
  readonly sun: readonly [number, number, number]
  readonly fog: Rgb
  readonly skyTop: Rgb
  readonly skyHorizon: Rgb
  /** Color below the horizon where there is no terrain. */
  readonly groundFar: Rgb
  /** Strength of the light towers. 0 = off. */
  readonly towerLight: number
  /** Brightness factor of emissive faces (lamps). */
  readonly lampGlow: number
}

function unit(x: number, y: number, z: number): readonly [number, number, number] {
  const n = Math.hypot(x, y, z)
  return [x / n, y / n, z / n]
}

export const LOOKS: Readonly<Record<LookName, LookParams>> = {
  day: {
    ambient: 0.55, diffuse: 0.6, sun: unit(0.45, -0.35, 0.82),
    fog: [205, 200, 190], skyTop: [120, 165, 225], skyHorizon: [215, 215, 205], groundFar: [196, 176, 150],
    towerLight: 0, lampGlow: 0.9,
  },
  dusk: {
    ambient: 0.4, diffuse: 0.5, sun: unit(-0.8, -0.2, 0.25),
    fog: [170, 120, 105], skyTop: [60, 70, 130], skyHorizon: [235, 145, 95], groundFar: [150, 112, 95],
    towerLight: 0.45, lampGlow: 1.05,
  },
  night: {
    ambient: 0.17, diffuse: 0.1, sun: unit(-0.3, 0.4, 0.86),
    fog: [14, 16, 26], skyTop: [5, 7, 16], skyHorizon: [20, 24, 40], groundFar: [22, 22, 30],
    towerLight: 1.7, lampGlow: 1.15,
  },
  dust: {
    ambient: 0.6, diffuse: 0.35, sun: unit(0.45, -0.35, 0.82),
    fog: [200, 180, 150], skyTop: [190, 175, 150], skyHorizon: [205, 185, 155], groundFar: [200, 180, 150],
    towerLight: 0, lampGlow: 0.9,
  },
}

/** Warm color of the light towers, per channel. */
export const TOWER_TINT: Rgb = [1, 0.94, 0.8]
/** Distance (meters) at which a tower gives half its light. */
export const TOWER_RANGE_M = 20
/** Height of the lamp head of a light tower. */
export const TOWER_LAMP_Z = 9.2

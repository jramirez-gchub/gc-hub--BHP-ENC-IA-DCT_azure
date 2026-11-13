/** Light and color parameters of each ambient look. */
import type { LookName, Rgb } from '../scenario/schema.ts'

export interface LookParams {
  readonly ambient: number
  readonly diffuse: number
  /** Unit vector toward the sun (or the moon). */
  readonly sun: readonly [number, number, number]
  /** Color of the direct sun light, per channel (1 = white). */
  readonly sunTint: readonly [number, number, number]
  /** Color of the sky light (ambient), per channel. Faces that look up get more of it. */
  readonly skyTint: readonly [number, number, number]
  readonly fog: Rgb
  readonly skyTop: Rgb
  readonly skyHorizon: Rgb
  /** Color below the horizon where there is no terrain. */
  readonly groundFar: Rgb
  /** Color and strength of the glow around the sun in the sky. 0 = no glow. */
  readonly sunGlow: Rgb
  readonly sunGlowStrength: number
  /** Extra haze toward the sun color when the camera looks into the sun (backlight). */
  readonly glare: number
  /** Multiply factor of a ground pixel in the shadow of an actor or a prop, per channel. 1 = no shadow. */
  readonly shadow: readonly [number, number, number]
  /** Distant scenery uses this fraction of its distance for the fog (clear air at altitude). */
  readonly farFog: number
  /** Strength of the light towers. 0 = off. */
  readonly towerLight: number
  /** Brightness factor of emissive faces (lamps). */
  readonly lampGlow: number
  /** Strength of the halo drawn around lamps on the image. 0 = none. */
  readonly halo: number
  /** Headlights and their light pools on the ground. */
  readonly headlights: boolean
  /** World-anchored grain on the ground. Off at night: the dark ground hides it and the frame needs the time for lights. */
  readonly grain: boolean
}

function unit(x: number, y: number, z: number): readonly [number, number, number] {
  const n = Math.hypot(x, y, z)
  return [x / n, y / n, z / n]
}

export const LOOKS: Readonly<Record<LookName, LookParams>> = {
  day: {
    ambient: 0.54, diffuse: 0.66, sun: unit(0.45, -0.35, 0.82),
    sunTint: [1.04, 1.0, 0.94], skyTint: [0.96, 0.98, 1.06],
    fog: [200, 205, 212], skyTop: [62, 112, 196], skyHorizon: [196, 212, 228], groundFar: [190, 172, 150],
    sunGlow: [255, 250, 235], sunGlowStrength: 0.6, glare: 0.12,
    shadow: [0.5, 0.53, 0.62], farFog: 0.42,
    towerLight: 0, lampGlow: 0.9, halo: 0, headlights: false, grain: true,
  },
  dusk: {
    ambient: 0.34, diffuse: 0.72, sun: unit(-0.8, -0.2, 0.22),
    sunTint: [1.12, 0.78, 0.52], skyTint: [0.7, 0.78, 1.05],
    fog: [196, 140, 112], skyTop: [44, 56, 118], skyHorizon: [246, 160, 96], groundFar: [128, 92, 82],
    sunGlow: [255, 214, 150], sunGlowStrength: 1.5, glare: 0.5,
    shadow: [0.52, 0.52, 0.7], farFog: 0.5,
    towerLight: 0.6, lampGlow: 1.05, halo: 0.45, headlights: true, grain: true,
  },
  night: {
    ambient: 0.1, diffuse: 0.08, sun: unit(-0.3, 0.4, 0.86),
    sunTint: [0.8, 0.9, 1.15], skyTint: [0.75, 0.85, 1.2],
    fog: [10, 12, 22], skyTop: [3, 5, 14], skyHorizon: [16, 20, 38], groundFar: [12, 12, 18],
    sunGlow: [120, 130, 170], sunGlowStrength: 0.15, glare: 0,
    shadow: [1, 1, 1], farFog: 0.7,
    towerLight: 2.6, lampGlow: 1.2, halo: 1, headlights: true, grain: false,
  },
  dust: {
    ambient: 0.62, diffuse: 0.32, sun: unit(0.45, -0.35, 0.82),
    sunTint: [1.04, 0.98, 0.9], skyTint: [1.02, 0.98, 0.92],
    fog: [196, 172, 138], skyTop: [176, 160, 136], skyHorizon: [200, 180, 148], groundFar: [196, 174, 142],
    sunGlow: [240, 220, 180], sunGlowStrength: 0.5, glare: 0.05,
    shadow: [0.78, 0.78, 0.8], farFog: 1,
    towerLight: 0, lampGlow: 0.9, halo: 0.2, headlights: false, grain: true,
  },
}

/** Warm color of the light towers, per channel. */
export const TOWER_TINT: Rgb = [1, 0.93, 0.78]
/** Distance (meters) at which a tower gives a quarter of its light (squared falloff). */
export const TOWER_RANGE_M = 24
/** Height of the lamp head of a light tower. */
export const TOWER_LAMP_Z = 8.6

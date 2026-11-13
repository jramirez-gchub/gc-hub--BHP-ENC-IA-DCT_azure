/**
 * Colors of the work front and a seeded value noise for smooth color variation.
 * Colors follow `docs/simulador/06_investigacion_faena.md` section 5.1 (high Andes of northern Chile, no vegetation).
 */
import type { Rgb } from '../scenario/schema.ts'

export const OCHRE: Rgb = [204, 172, 130]
export const GREY_BROWN: Rgb = [172, 158, 140]
export const REDDISH: Rgb = [186, 132, 98]
export const PALE: Rgb = [216, 198, 166]
export const ROAD: Rgb = [158, 140, 118]
export const TRACK: Rgb = [136, 120, 101]
export const BERM: Rgb = [164, 128, 98]
export const WASTE: Rgb = [150, 112, 86]
export const ORE: Rgb = [118, 112, 104]
export const MUCK: Rgb = [132, 118, 104]
export const ROCK_GREY: Rgb = [128, 118, 108]
export const ROCK_OCHRE: Rgb = [172, 124, 88]
export const ROCK_PALE: Rgb = [196, 186, 166]
export const OXIDE: Rgb = [92, 124, 108]
export const MOUNTAIN_RED: Rgb = [150, 108, 92]
export const MOUNTAIN_VIOLET: Rgb = [124, 102, 112]
export const SNOW: Rgb = [226, 224, 228]

export const ORANGE: Rgb = [255, 112, 22]
export const WHITE: Rgb = [236, 236, 232]
export const SKIN: Rgb = [176, 140, 112]
export const DARK: Rgb = [34, 34, 37]
export const TYRE: Rgb = [30, 30, 32]
export const STEEL: Rgb = [92, 94, 98]
export const STEEL_LIGHT: Rgb = [150, 152, 156]
export const LAMP: Rgb = [255, 250, 225]
export const REFLECTIVE: Rgb = [228, 230, 226]
export const PHONE: Rgb = [20, 20, 24]
export const GLASS: Rgb = [46, 58, 70]
export const BEACON: Rgb = [255, 160, 0]
export const BEACON_OFF: Rgb = [140, 80, 10]
export const RED: Rgb = [200, 36, 30]
export const BLACK_RUBBER: Rgb = [24, 24, 26]
export const CONCRETE: Rgb = [196, 194, 188]
export const BLUE_TOILET: Rgb = [40, 96, 170]
export const HEADLIGHT: Rgb = [255, 248, 220]

export const scale = (c: Rgb, k: number): Rgb => [Math.min(255, c[0] * k), Math.min(255, c[1] * k), Math.min(255, c[2] * k)]
export const mix = (a: Rgb, b: Rgb, t: number): Rgb => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]
export const smoothstep = (a: number, b: number, x: number): number => {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)))
  return t * t * (3 - 2 * t)
}

/** Hash of a lattice point to [0, 1). */
function lattice(ix: number, iy: number, seed: number): number {
  let h = Math.imul(ix, 0x27d4eb2d) ^ Math.imul(iy, 0x165667b1) ^ Math.imul(seed | 0, 0x9e3779b1)
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d)
  h = Math.imul(h ^ (h >>> 13), 0x297a2d39)
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296
}

/** Smooth value noise in [0, 1) with a cell of 1 unit. */
export function valueNoise(x: number, y: number, seed: number): number {
  const ix = Math.floor(x), iy = Math.floor(y)
  const fx = x - ix, fy = y - iy
  const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy)
  const a = lattice(ix, iy, seed), b = lattice(ix + 1, iy, seed)
  const c = lattice(ix, iy + 1, seed), d = lattice(ix + 1, iy + 1, seed)
  return a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy
}

/** Two octaves of value noise, in [0, 1). */
export function fbm(x: number, y: number, seed: number): number {
  return valueNoise(x, y, seed) * 0.65 + valueNoise(x * 2.3 + 17.1, y * 2.3 - 9.4, seed + 1) * 0.35
}

/** Color of the platform ground at (x, y): ochre, grey and reddish patches, smooth over tens of meters. */
export function groundColor(x: number, y: number, seed: number): Rgb {
  const n1 = fbm(x / 70, y / 70, seed)
  const n2 = fbm(x / 38 + 50, y / 38 - 30, seed + 7)
  const n3 = valueNoise(x / 24, y / 24, seed + 13)
  let c = mix(OCHRE, GREY_BROWN, smoothstep(0.25, 0.8, n1) * 0.85)
  c = mix(c, REDDISH, 0.4 * smoothstep(0.55, 0.85, n2))
  c = mix(c, PALE, 0.25 * smoothstep(0.6, 0.9, n3))
  return scale(c, 0.97 + 0.06 * n3)
}

/** Rock color of a bench face: grey to ochre, with rare pale and greenish oxide patches. Changes slowly along the wall. */
export function rockColor(x: number, y: number, z: number, seed: number): Rgb {
  const n = fbm(x / 70 + z / 25, y / 70 - z / 30, seed + 21)
  const m = valueNoise(x / 28, y / 28 + z / 9, seed + 22)
  let c = mix(ROCK_GREY, ROCK_OCHRE, 0.25 + 0.5 * smoothstep(0.3, 0.75, n))
  c = mix(c, ROCK_PALE, 0.35 * smoothstep(0.78, 0.95, m))
  c = mix(c, OXIDE, 0.3 * smoothstep(0.9, 0.99, 1 - m))
  return c
}

/** Seeded pseudo-random numbers. The world and the renderer use only these (never the unseeded global one). */

/** Returns a number in [0, 1). */
export type Rng = () => number

/** Mulberry32: small, fast and good enough for scene variation. Not for security. */
export function createRng(seed: number): Rng {
  let s = seed >>> 0
  return () => {
    s = (s + 0x6d2b79f5) | 0
    let x = Math.imul(s ^ (s >>> 15), 1 | s)
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296
  }
}

/** Derives an independent seed for a named stream, so one stream does not shift another. */
export function deriveSeed(seed: number, stream: number): number {
  let h = Math.imul((seed >>> 0) ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(stream + 1, 0xc2b2ae35)
  h ^= h >>> 16
  h = Math.imul(h, 0x7feb352d)
  h ^= h >>> 15
  return h >>> 0
}

/** Stream numbers used by the world and the renderer. */
export const RNG_STREAM = {
  actors: 1,
  motion: 2,
  terrain: 3,
} as const

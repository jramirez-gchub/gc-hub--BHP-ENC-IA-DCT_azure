/**
 * Seeded random helpers of the history generator. Every collection and point draws from its own named stream
 * (`stream(seed, 'P-01', 'outages')`), so adding a collection or a draw in one stream does not reshuffle the others.
 */
import { createHash } from 'node:crypto'
import { createRng, deriveSeed } from '../world/rng.ts'
import type { Rng } from '../world/rng.ts'

/** FNV-1a 32-bit hash of a text. */
export function fnv1a(text: string): number {
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return h >>> 0
}

/** Independent generator for a named stream of the seed. */
export function stream(seed: number, ...name: string[]): Rng {
  return createRng(deriveSeed(seed, fnv1a(name.join('/'))))
}

export const between = (rng: Rng, lo: number, hi: number): number => lo + rng() * (hi - lo)
export const chance = (rng: Rng, p: number): boolean => rng() < p
export function pick<T>(rng: Rng, list: readonly T[]): T {
  if (list.length === 0) throw new RangeError('pick from an empty list')
  return list[Math.min(list.length - 1, Math.floor(rng() * list.length))] as T
}

/** Standard normal value (Box-Muller). Draws 2 numbers. */
export function gauss(rng: Rng): number {
  const u = Math.max(rng(), 1e-12)
  const v = rng()
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v)
}

/** Log-normal value with the given median and log-sigma. */
export function lognormal(rng: Rng, median: number, sigma: number): number {
  return Math.exp(Math.log(median) + sigma * gauss(rng))
}

/** Poisson value (Knuth). Good for the small means of this model (under 60). */
export function poisson(rng: Rng, mean: number): number {
  if (!(mean > 0)) return 0
  const limit = Math.exp(-mean)
  let k = 0
  let p = 1
  do {
    k++
    p *= rng()
  } while (p > limit)
  return k - 1
}

/**
 * Deterministic UUID with the version 4 layout, from a SHA-256 of the parts. Also gives a 32-bit seed from the
 * same digest (the per-finding seed of an evidence recipe). Not random: never use it for a secret.
 */
export function deterministicUuid(...parts: (string | number)[]): { uuid: string, seed: number } {
  const hex = createHash('sha256').update(parts.join('/')).digest('hex')
  const variant = ((parseInt(hex[16] ?? '0', 16) & 0x3) | 0x8).toString(16)
  const uuid = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`
  return { uuid, seed: parseInt(hex.slice(32, 40), 16) >>> 0 }
}

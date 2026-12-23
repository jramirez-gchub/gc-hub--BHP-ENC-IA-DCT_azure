/**
 * Ground height of the terrain relief: bench walls and ramps. The work platform is at z = 0.
 * Piles are not walkable; actors on a pile footprint stay at the platform height.
 * The renderer uses the same functions, so actors stand on the drawn surfaces.
 */
import type { TerrainConfig } from '../scenario/schema.ts'

const D2R = Math.PI / 180

export type BenchConfig = TerrainConfig['benches'][number]
export type RampConfig = TerrainConfig['ramps'][number]
export type PileConfig = TerrainConfig['piles'][number]

/** Horizontal run of one bench face. */
export function benchRun(b: BenchConfig): number {
  return b.height / Math.tan(b.faceAngleDeg * D2R)
}

/** Distance across the wall from the toe line of the lowest bench to the crest of the highest one. */
export function benchDepth(b: BenchConfig): number {
  return b.count * benchRun(b) + (b.count - 1) * b.bermWidth
}

/**
 * Height of a bench wall at a distance `s` across it (0 = toe of the lowest bench, positive into the wall).
 * The top level continues for `topDepth` meters, then the wall ends.
 */
export function benchProfile(b: BenchConfig, s: number): number {
  if (s <= 0) return 0
  const run = benchRun(b)
  const step = run + b.bermWidth
  const end = benchDepth(b) + b.topDepth
  if (s > end) return 0
  const k = Math.min(b.count - 1, Math.floor(s / step))
  const local = s - k * step
  if (local < run) return k * b.height + (local / run) * b.height
  return (k + 1) * b.height
}

/** Height of a bench wall at (x, y), or 0 outside it. */
export function benchHeightAt(b: BenchConfig, x: number, y: number): number {
  const dx = b.to[0] - b.from[0], dy = b.to[1] - b.from[1]
  const len = Math.hypot(dx, dy)
  if (len < 1e-6) return 0
  const ux = dx / len, uy = dy / len
  const px = x - b.from[0], py = y - b.from[1]
  const along = px * ux + py * uy
  if (along < 0 || along > len) return 0
  // Left of the direction from -> to: (-uy, ux).
  const s = -px * uy + py * ux
  return benchProfile(b, s)
}

/** Height of a ramp surface at (x, y), or null outside it. */
export function rampHeightAt(r: RampConfig, x: number, y: number): number | null {
  const dx = r.to[0] - r.from[0], dy = r.to[1] - r.from[1]
  const len2 = dx * dx + dy * dy
  if (len2 < 1e-9) return null
  const t = ((x - r.from[0]) * dx + (y - r.from[1]) * dy) / len2
  if (t < 0 || t > 1) return null
  const lateral = Math.abs((x - r.from[0]) * dy - (y - r.from[1]) * dx) / Math.sqrt(len2)
  if (lateral > r.width / 2) return null
  return r.fromZ + t * (r.toZ - r.fromZ)
}

/**
 * Height of a pile at (x, y), or 0 outside it. The pile is a stadium (a circle stretched by `length`) with the
 * slope of `slopeDeg` and a flat top; the drawing uses the same shape within a few percent.
 */
export function pileHeightAt(p: PileConfig, x: number, y: number): number {
  const a = p.rotationDeg * D2R
  const dx = x - p.x, dy = y - p.y
  // Local: u to the right, v forward (the long axis).
  const u = dx * Math.cos(a) - dy * Math.sin(a)
  const v = dx * Math.sin(a) + dy * Math.cos(a)
  const vv = Math.max(0, Math.abs(v) - p.length / 2)
  const d = Math.hypot(u, vv)
  const r = p.radius * 0.97
  if (d >= r) return 0
  const tan = Math.tan(p.slopeDeg * D2R)
  const h = Math.min(p.height, r * 0.9 * tan)
  return Math.min(h, (r - d) * tan)
}

/** Ground height at (x, y): a ramp surface when the point is on a ramp, else the bench level, a pile or the platform. */
export function groundHeight(terrain: TerrainConfig, x: number, y: number): number {
  let ramp = -1
  for (const r of terrain.ramps) {
    const h = rampHeightAt(r, x, y)
    if (h !== null && h > ramp) ramp = h
  }
  if (ramp >= 0) return ramp
  let z = 0
  for (const b of terrain.benches) {
    const h = benchHeightAt(b, x, y)
    if (h > z) z = h
  }
  for (const p of terrain.piles) {
    const h = pileHeightAt(p, x, y)
    if (h > z) z = h
  }
  return z
}

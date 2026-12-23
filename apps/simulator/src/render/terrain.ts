/**
 * Static terrain: platform ground, haul roads with tyre tracks, safety berms, bench walls, ramps, piles with the
 * angle of repose, scattered rocks and the scenery beyond the terrain (ground apron, ridges and a volcano).
 * Every part is a group of faces with a bounding sphere, so the renderer skips what a camera does not see.
 */
import type { Point2, Rgb, TerrainConfig } from '../scenario/schema.ts'
import type { Rng } from '../world/rng.ts'
import { benchRun } from '../world/terrain.ts'
import {
  BERM, GREY_BROWN, groundColor, mix, OCHRE, MOUNTAIN_RED, MOUNTAIN_VIOLET, MUCK, ORE, ROAD, rockColor, scale, SNOW, TRACK,
  valueNoise, WASTE,
} from './palette.ts'
import {
  beginGroup, endGroup, FACE_FAR, frameReset, framePitch, lfrustum, lprismY, pushFlat, pushFlatQuad, pushQuad,
  setLastTex,
} from './shapes.ts'
import type { Casters, FaceList } from './shapes.ts'

const D2R = Math.PI / 180
/** Ground tile: the grain gives the detail, so the tiles can be large. Near a light tower they are split in 4. */
export const TILE_M = 8
const CHUNK_M = 32
const REPOSE_DEG = 37

/** Texture kinds (see GRAIN in raster.ts). */
export const TEX_GROUND = 1
export const TEX_ROAD = 2
export const TEX_LOOSE = 3
export const TEX_BERM = 4

export interface TerrainContext {
  readonly faces: FaceList
  readonly rng: Rng
  readonly seed: number
  /** Lamp positions of the light towers: x, y, z per lamp. Ground near them gets finer tiles for the light pools. */
  readonly lamps: readonly number[]
  /** Camera positions (x, y, z per camera) when the scene is built: the ground near them gets finer tiles. */
  readonly cameras: readonly number[]
  readonly casters: Casters
}

// ---- platform ground ---------------------------------------------------------------------------

/** Ground tiles in chunks of 32 m. Tiles near a light tower are split in 4 so the pool of light is smooth. */
export function buildGround(ctx: TerrainContext, terrain: TerrainConfig): void {
  const { faces, rng, seed, lamps } = ctx
  const e = terrain.extent
  for (let cx = e.minX; cx < e.maxX; cx += CHUNK_M) {
    for (let cy = e.minY; cy < e.maxY; cy += CHUNK_M) {
      beginGroup(faces)
      for (let gx = cx; gx < Math.min(cx + CHUNK_M, e.maxX); gx += TILE_M) {
        for (let gy = cy; gy < Math.min(cy + CHUNK_M, e.maxY); gy += TILE_M) {
          const x1 = Math.min(gx + TILE_M, e.maxX), y1 = Math.min(gy + TILE_M, e.maxY)
          const jitter = 0.985 + rng() * 0.03
          // A tile under a road is hidden by it: skip it.
          if (underRoad(terrain, gx, gy, x1, y1)) continue
          // Smaller tiles near a light tower (smooth pool of light: 2 m) and near a camera (smooth fog: 4 m).
          const n = nearLamp(lamps, (gx + x1) / 2, (gy + y1) / 2, 30) ? 4 : nearLamp(ctx.cameras, (gx + x1) / 2, (gy + y1) / 2, 50) ? 2 : 1
          for (let i = 0; i < n; i++) {
            for (let j = 0; j < n; j++) {
              const a = gx + ((x1 - gx) * i) / n, c = gx + ((x1 - gx) * (i + 1)) / n
              const b = gy + ((y1 - gy) * j) / n, d = gy + ((y1 - gy) * (j + 1)) / n
              pushFlat(faces, a, b, c, d, 0, scale(groundColor((a + c) / 2, (b + d) / 2, seed), jitter))
              setLastTex(faces, TEX_GROUND)
            }
          }
        }
      }
      endGroup(faces)
    }
  }
}

/** True when the 4 corners of the tile are on one road, at least 0.5 m inside its edges. */
function underRoad(terrain: TerrainConfig, x0: number, y0: number, x1: number, y1: number): boolean {
  for (const road of terrain.roads) {
    const half = road.width / 2 - 0.5
    if (half <= 0) continue
    let inside = true
    for (const [x, y] of [[x0, y0], [x1, y0], [x1, y1], [x0, y1]] as const) {
      if (distToPolyline(x, y, road.points) > half) { inside = false; break }
    }
    if (inside) return true
  }
  return false
}

function distToPolyline(px: number, py: number, pts: readonly Point2[]): number {
  let best = Infinity
  for (let i = 0; i + 1 < pts.length; i++) {
    const a = pts[i], b = pts[i + 1]
    const vx = b[0] - a[0], vy = b[1] - a[1]
    const len2 = vx * vx + vy * vy
    const t = len2 > 0 ? Math.max(0, Math.min(1, ((px - a[0]) * vx + (py - a[1]) * vy) / len2)) : 0
    best = Math.min(best, Math.hypot(px - (a[0] + t * vx), py - (a[1] + t * vy)))
  }
  return best
}

function nearLamp(lamps: readonly number[], x: number, y: number, r: number): boolean {
  for (let i = 0; i < lamps.length; i += 3) {
    if (Math.hypot(lamps[i] - x, lamps[i + 1] - y) < r) return true
  }
  return false
}

// ---- roads -------------------------------------------------------------------------------------

/** Miter offsets of a polyline: unit normal (left) and miter scale per vertex. */
function miters(points: readonly Point2[]): { nx: number[], ny: number[], k: number[] } {
  const nx: number[] = [], ny: number[] = [], k: number[] = []
  const n = points.length
  for (let i = 0; i < n; i++) {
    const p = points[i]
    const a = points[Math.max(0, i - 1)], b = points[Math.min(n - 1, i + 1)]
    const prev = i > 0 ? unitLeft(a, p) : unitLeft(p, b)
    const next = i < n - 1 ? unitLeft(p, b) : prev
    let mx = prev[0] + next[0], my = prev[1] + next[1]
    const len = Math.hypot(mx, my) || 1
    mx /= len; my /= len
    const dot = Math.max(0.35, mx * next[0] + my * next[1])
    nx.push(mx); ny.push(my); k.push(1 / dot)
  }
  return { nx, ny, k }
}

function unitLeft(a: Point2, b: Point2): [number, number] {
  const dx = b[0] - a[0], dy = b[1] - a[1]
  const len = Math.hypot(dx, dy) || 1
  return [-dy / len, dx / len]
}

/**
 * Adds the strip between the offset curves `d0` and `d1` (meters to the left of the polyline) at height z,
 * in pieces of at most `piece` meters. One group per segment.
 */
function strip(ctx: TerrainContext, points: readonly Point2[], d0: number, d1: number, z: number, color: Rgb, tex: number, piece: number, vary: boolean): void {
  const { faces, seed } = ctx
  const m = miters(points)
  for (let i = 0; i + 1 < points.length; i++) {
    const a = points[i], b = points[i + 1]
    const ax0 = a[0] + m.nx[i] * m.k[i] * d0, ay0 = a[1] + m.ny[i] * m.k[i] * d0
    const ax1 = a[0] + m.nx[i] * m.k[i] * d1, ay1 = a[1] + m.ny[i] * m.k[i] * d1
    const bx0 = b[0] + m.nx[i + 1] * m.k[i + 1] * d0, by0 = b[1] + m.ny[i + 1] * m.k[i + 1] * d0
    const bx1 = b[0] + m.nx[i + 1] * m.k[i + 1] * d1, by1 = b[1] + m.ny[i + 1] * m.k[i + 1] * d1
    const len = Math.hypot(b[0] - a[0], b[1] - a[1])
    const n = Math.max(1, Math.ceil(len / piece))
    beginGroup(faces)
    for (let s = 0; s < n; s++) {
      const t0 = s / n, t1 = (s + 1) / n
      const p0x = ax0 + (bx0 - ax0) * t0, p0y = ay0 + (by0 - ay0) * t0
      const p1x = ax0 + (bx0 - ax0) * t1, p1y = ay0 + (by0 - ay0) * t1
      const q1x = ax1 + (bx1 - ax1) * t1, q1y = ay1 + (by1 - ay1) * t1
      const q0x = ax1 + (bx1 - ax1) * t0, q0y = ay1 + (by1 - ay1) * t0
      let c = color
      if (vary) {
        const mx = (p0x + q1x) / 2, my = (p0y + q1y) / 2
        c = scale(color, 0.97 + 0.06 * valueNoise(mx / 18, my / 18, seed + 31))
      }
      // Counter-clockwise seen from above whatever the side of d0 and d1.
      if (d1 > d0) pushFlatQuad(faces, p0x, p0y, p1x, p1y, q1x, q1y, q0x, q0y, z, c)
      else pushFlatQuad(faces, q0x, q0y, q1x, q1y, p1x, p1y, p0x, p0y, z, c)
      setLastTex(faces, tex)
    }
    endGroup(faces)
  }
}

/** Haul roads: compacted surface and darker tyre tracks, two per lane. Each road is a little above the previous one. */
export function buildRoads(ctx: TerrainContext, terrain: TerrainConfig): void {
  terrain.roads.forEach((road, k) => {
    const z = 0.012 + 0.006 * k
    const w = road.width
    strip(ctx, road.points, -w / 2, w / 2, z, ROAD, TEX_ROAD, 8, true)
    const lanes = w >= 14 ? [-w / 4, w / 4] : [0]
    const gauge = w >= 14 ? 3.0 : Math.min(1.0, w / 5)
    const tw = w >= 14 ? 1.3 : 0.45
    for (const lane of lanes) {
      for (const side of [-gauge, gauge]) {
        const c = lane + side
        strip(ctx, road.points, c - tw / 2, c + tw / 2, z + 0.004, TRACK, TEX_ROAD, 8, false)
      }
    }
  })
}

// ---- berms -------------------------------------------------------------------------------------

/**
 * Safety berms with a trapezoid section: `width` at the base and the slopes of loose material (angle of repose).
 * The height changes a little along the berm (like a berm pushed by a dozer); the faces stay continuous.
 */
export function buildBerms(ctx: TerrainContext, terrain: TerrainConfig): void {
  const { faces, seed } = ctx
  const t37 = Math.tan(REPOSE_DEG * D2R)
  terrain.berms.forEach((berm, k) => {
    const dx = berm.to[0] - berm.from[0], dy = berm.to[1] - berm.from[1]
    const len = Math.hypot(dx, dy)
    if (len < 0.5) return
    const ux = dx / len, uy = dy / len, nx = -uy, ny = ux
    const n = Math.max(1, Math.round(len / 5))
    const H: number[] = [], T: number[] = []
    for (let i = 0; i <= n; i++) {
      const h = berm.height * (0.9 + 0.2 * valueNoise((i * len) / n / 7, k * 3.7, seed + 41))
      H.push(h)
      T.push(Math.max(0.3, berm.width - (2 * h) / t37))
    }
    const half = berm.width / 2
    beginGroup(faces)
    for (let i = 0; i < n; i++) {
      const a0 = (i / n) * len, a1 = ((i + 1) / n) * len
      const x0 = berm.from[0] + ux * a0, y0 = berm.from[1] + uy * a0
      const x1 = berm.from[0] + ux * a1, y1 = berm.from[1] + uy * a1
      const h0 = H[i], h1 = H[i + 1], t0 = T[i] / 2, t1 = T[i + 1] / 2
      const color = scale(BERM, 0.94 + 0.12 * valueNoise(a0 / 9, k, seed + 43))
      const ox = (x0 + x1) / 2, oy = (y0 + y1) / 2, oz = Math.min(h0, h1) * 0.3
      pushQuad(faces, x0 - nx * t0, y0 - ny * t0, h0, x0 + nx * t0, y0 + ny * t0, h0, x1 + nx * t1, y1 + ny * t1, h1, x1 - nx * t1, y1 - ny * t1, h1, scale(color, 1.03), 0, 0, ox, oy, oz)
      faces.tex[faces.count - 1] = TEX_LOOSE
      for (const side of [-1, 1]) {
        pushQuad(faces, x0 + nx * half * side, y0 + ny * half * side, 0, x1 + nx * half * side, y1 + ny * half * side, 0,
          x1 + nx * t1 * side, y1 + ny * t1 * side, h1, x0 + nx * t0 * side, y0 + ny * t0 * side, h0, color, 0, 0, ox, oy, oz)
      }
    }
    // End caps.
    for (const [i, a] of [[0, 0], [n, len]] as const) {
      const x = berm.from[0] + ux * a, y = berm.from[1] + uy * a
      const h = H[i], t = T[i] / 2
      const ox = x + ux * (i === 0 ? 1 : -1), oy = y + uy * (i === 0 ? 1 : -1)
      pushQuad(faces, x - nx * half, y - ny * half, 0, x + nx * half, y + ny * half, 0, x + nx * t, y + ny * t, h, x - nx * t, y - ny * t, h, scale(BERM, 0.9), 0, 0, ox, oy, h * 0.3)
    }
    endGroup(faces)
  })
}

const TRAPEZOID = [-0.5, 0, 0.5, 0, 0.5, 1, -0.5, 1] as const

/** One piece of berm in the current frame: length along y, base and top widths, height. */
function bermPiece(faces: FaceList, length: number, base: number, top: number, h: number, color: Rgb): void {
  // Profile in (x, z): base corners, then top corners (scaled by the top width).
  const k = top / base
  const prof = [TRAPEZOID[0], TRAPEZOID[1], TRAPEZOID[2], TRAPEZOID[3], TRAPEZOID[4] * k, TRAPEZOID[5], TRAPEZOID[6] * k, TRAPEZOID[7]]
  const from = faces.count
  lprismY(faces, -length / 2, length / 2, prof, base, h, 0, 0, color, 0, 0, 3)
  // The top of the profile is the third side face: give it the loose-material grain.
  if (faces.count > from + 2) faces.tex[from + 2] = TEX_LOOSE
}

// ---- bench walls -------------------------------------------------------------------------------

/**
 * Bench walls: sloped faces in two strata, berms and the plateau, with end caps. Along the wall the toe and the
 * crest lines wander by about a meter (rock does not break straight); the faces are triangles, so they stay planar.
 */
export function buildBenches(ctx: TerrainContext, terrain: TerrainConfig): void {
  const { faces, seed } = ctx
  terrain.benches.forEach((b, wall) => {
    const dx = b.to[0] - b.from[0], dy = b.to[1] - b.from[1]
    const len = Math.hypot(dx, dy)
    if (len < 1) return
    const ux = dx / len, uy = dy / len
    // Into the wall (left of from -> to).
    const nx = -uy, ny = ux
    const run = benchRun(b)
    const step = run + b.bermWidth
    const crestTop = (b.count - 1) * step + run
    const end = crestTop + b.topDepth
    const pieces = Math.max(1, Math.ceil(len / 12))
    const P = (along: number, s: number): [number, number] => [b.from[0] + ux * along + nx * s, b.from[1] + uy * along + ny * s]
    // Offset (m) of line `line` of level k at the boundary i: 0 = toe, 1 = middle of the face, 2 = crest.
    const wander = (i: number, k: number, line: number): number => {
      if (i === 0 || i === pieces) return 0
      return (valueNoise(i * 0.83, k * 5 + line * 1.7 + wall * 11, seed + 51) - 0.5) * (line === 1 ? 1.6 : 2.2)
    }
    const shade = (i: number, k: number, band: number): number => 0.9 + 0.2 * valueNoise(i * 0.45 + band * 0.3, k * 2.1 + wall, seed + 53)
    for (let p = 0; p < pieces; p++) {
      const a0 = (p / pieces) * len, a1 = ((p + 1) / pieces) * len
      beginGroup(faces)
      for (let k = 0; k < b.count; k++) {
        const s0 = k * step, z0 = k * b.height, z1 = (k + 1) * b.height
        const zm = z0 + b.height * 0.45
        const toe0 = P(a0, s0 + wander(p, k, 0)), toe1 = P(a1, s0 + wander(p + 1, k, 0))
        const mid0 = P(a0, s0 + run * 0.45 + wander(p, k, 1)), mid1 = P(a1, s0 + run * 0.45 + wander(p + 1, k, 1))
        const cr0 = P(a0, s0 + run + wander(p, k, 2)), cr1 = P(a1, s0 + run + wander(p + 1, k, 2))
        const [ix, iy] = P((a0 + a1) / 2, s0 + run + 3)
        const iz = z0 + b.height * 0.1
        const base = rockColor((toe0[0] + toe1[0]) / 2, (toe0[1] + toe1[1]) / 2, z0, seed)
        const lower = scale(base, shade(p, k, 0) * 0.92), upper = scale(base, shade(p, k, 1))
        // Lower band (toe to middle) and upper band (middle to crest), two triangles each.
        pushTriIn(faces, toe0, z0, toe1, z0, mid1, zm, lower, ix, iy, iz)
        pushTriIn(faces, toe0, z0, mid1, zm, mid0, zm, scale(lower, 0.97), ix, iy, iz)
        pushTriIn(faces, mid0, zm, mid1, zm, cr1, z1, upper, ix, iy, iz)
        pushTriIn(faces, mid0, zm, cr1, z1, cr0, z1, scale(upper, 1.03), ix, iy, iz)
        // Berm (or the plateau after the last crest), in bands of at most 30 m across.
        const bermEnd = k < b.count - 1 ? (k + 1) * step : end
        const bands = Math.max(1, Math.ceil((bermEnd - (s0 + run)) / 30))
        for (let j = 0; j < bands; j++) {
          const sA = s0 + run + ((bermEnd - s0 - run) * j) / bands, sB = s0 + run + ((bermEnd - s0 - run) * (j + 1)) / bands
          // The first band starts at the wandering crest; the berm ends at the wandering toe of the next level.
          const g = j === 0 ? cr0 : P(a0, sA), h = j === 0 ? cr1 : P(a1, sA)
          const lastBand = j === bands - 1 && k < b.count - 1
          const i2 = lastBand ? P(a1, sB + wander(p + 1, k + 1, 0)) : P(a1, sB), j2 = lastBand ? P(a0, sB + wander(p, k + 1, 0)) : P(a0, sB)
          const c = k < b.count - 1 ? mix(BERM, base, 0.4) : groundColor((g[0] + i2[0]) / 2, (g[1] + i2[1]) / 2, seed + 5)
          pushQuad(faces, g[0], g[1], z1, h[0], h[1], z1, i2[0], i2[1], z1, j2[0], j2[1], z1, scale(c, 0.97), 0, 0, g[0], g[1], z1 - 1)
          setLastTex(faces, k < b.count - 1 ? TEX_BERM : TEX_GROUND)
        }
      }
      endGroup(faces)
    }
    // End caps: one slab per level at each end (a vertical staircase section).
    for (const [along, sign] of [[0, -1], [len, 1]] as const) {
      beginGroup(faces)
      for (let k = 0; k < b.count; k++) {
        const s0 = k * step
        const [ax, ay] = P(along, s0), [bx, by] = P(along, s0 + run), [cx, cy] = P(along, end), [ddx, ddy] = P(along, end)
        const z0 = k * b.height, z1 = (k + 1) * b.height
        const color = scale(rockColor(ax, ay, z1, seed), 0.9)
        const [ix, iy] = P(along - sign * 2, (s0 + end) / 2)
        pushQuad(faces, ax, ay, z0, bx, by, z1, cx, cy, z1, ddx, ddy, z0, color, 0, 0, ix, iy, (z0 + z1) / 2)
      }
      endGroup(faces)
    }
    // Spilled rocks along the toe of the lowest bench.
    scatterRocks(ctx, Math.round(len / 5), (u, v) => P(u * len, -1 - v * 7))
  })
}

function pushTriIn(faces: FaceList, a: [number, number], za: number, b: [number, number], zb: number, c: [number, number], zc: number, color: Rgb, ox: number, oy: number, oz: number): void {
  pushQuad(faces, a[0], a[1], za, b[0], b[1], zb, c[0], c[1], zc, c[0], c[1], zc, color, 0, 0, ox, oy, oz)
}

// ---- ramps -------------------------------------------------------------------------------------

/** Ramps: sloped surface with tyre tracks, embankment sides at the angle of repose and a berm on each edge. */
export function buildRamps(ctx: TerrainContext, terrain: TerrainConfig): void {
  const { faces, rng } = ctx
  const t37 = Math.tan(REPOSE_DEG * D2R)
  for (const r of terrain.ramps) {
    const dx = r.to[0] - r.from[0], dy = r.to[1] - r.from[1]
    const len = Math.hypot(dx, dy)
    if (len < 1) continue
    const ux = dx / len, uy = dy / len, nx = -uy, ny = ux
    const hw = r.width / 2
    const pieces = Math.max(1, Math.ceil(len / 10))
    const heading = (Math.atan2(dx, dy) * 180) / Math.PI
    const slopeDeg = (Math.atan2(r.toZ - r.fromZ, len) * 180) / Math.PI
    for (let p = 0; p < pieces; p++) {
      const t0 = p / pieces, t1 = (p + 1) / pieces
      const z0 = r.fromZ + (r.toZ - r.fromZ) * t0, z1 = r.fromZ + (r.toZ - r.fromZ) * t1
      const x0 = r.from[0] + dx * t0, y0 = r.from[1] + dy * t0, x1 = r.from[0] + dx * t1, y1 = r.from[1] + dy * t1
      beginGroup(faces)
      const c = scale(ROAD, 0.97 + rng() * 0.06)
      const below = (z0 + z1) / 2 - 1
      pushQuad(faces, x0 - nx * hw, y0 - ny * hw, z0 + 0.01, x1 - nx * hw, y1 - ny * hw, z1 + 0.01, x1 + nx * hw, y1 + ny * hw, z1 + 0.01, x0 + nx * hw, y0 + ny * hw, z0 + 0.01, c, 0, 0, (x0 + x1) / 2, (y0 + y1) / 2, below)
      for (const off of [-hw / 2 - 3, -hw / 2 + 3, hw / 2 - 3, hw / 2 + 3]) {
        const a = off - 0.65, b = off + 0.65
        pushQuad(faces, x0 + nx * a, y0 + ny * a, z0 + 0.03, x1 + nx * a, y1 + ny * a, z1 + 0.03, x1 + nx * b, y1 + ny * b, z1 + 0.03, x0 + nx * b, y0 + ny * b, z0 + 0.03, TRACK, 0, 0, (x0 + x1) / 2, (y0 + y1) / 2, below)
      }
      // Embankment sides down to the platform.
      for (const side of [-1, 1]) {
        const ex0 = x0 + nx * hw * side, ey0 = y0 + ny * hw * side, ex1 = x1 + nx * hw * side, ey1 = y1 + ny * hw * side
        const o0 = z0 / t37, o1 = z1 / t37
        if (z0 < 0.05 && z1 < 0.05) continue
        const col = scale(BERM, 0.9 + rng() * 0.08)
        const o0s = o0 * side, o1s = o1 * side
        pushQuad(faces, ex0, ey0, z0, ex0 + nx * o0s, ey0 + ny * o0s, 0, ex1 + nx * o1s, ey1 + ny * o1s, 0, ex1, ey1, z1, col, 0, 0, (x0 + x1) / 2, (y0 + y1) / 2, below * 0.5)
      }
      // Berms on both edges, following the slope.
      if (r.bermHeight > 0) {
        for (const side of [-1, 1]) {
          const bw = r.bermHeight * 2.4 + 0.5
          const mx = (x0 + x1) / 2 + nx * (hw - bw / 2) * side, my = (y0 + y1) / 2 + ny * (hw - bw / 2) * side
          frameReset(mx, my, (z0 + z1) / 2, heading)
          framePitch(slopeDeg)
          const h = r.bermHeight * (0.93 + rng() * 0.14)
          bermPiece(faces, len / pieces + 0.05, bw, Math.max(0.4, bw - (2 * h) / t37), h, scale(BERM, 0.93 + rng() * 0.12))
        }
      }
      endGroup(faces)
    }
    // End wall at the top when the ramp ends above the platform (a vertical cut of the fill).
    if (r.toZ > 0.05) {
      beginGroup(faces)
      const x1 = r.to[0], y1 = r.to[1]
      const o = r.toZ / t37
      pushQuad(faces, x1 - nx * hw, y1 - ny * hw, r.toZ, x1 - nx * (hw + o), y1 - ny * (hw + o), 0, x1 + nx * (hw + o), y1 + ny * (hw + o), 0, x1 + nx * hw, y1 + ny * hw, r.toZ, scale(BERM, 0.85), 0, 0, x1 - (dx / len) * 5, y1 - (dy / len) * 5, r.toZ * 0.3)
      endGroup(faces)
    }
  }
}

// ---- piles -------------------------------------------------------------------------------------

const PILE_SIDES = 12

/** Inward offset of a convex polygon (counter-clockwise) by d: intersection of the offset edge lines. */
function inset(xs: number[], ys: number[], d: number): { x: number[], y: number[] } {
  const n = xs.length
  const ox: number[] = [], oy: number[] = []
  for (let i = 0; i < n; i++) {
    const p = (i + n - 1) % n, q = (i + 1) % n
    // Inward normals of the edges p->i and i->q (left of a counter-clockwise edge).
    const e1x = xs[i] - xs[p], e1y = ys[i] - ys[p], e2x = xs[q] - xs[i], e2y = ys[q] - ys[i]
    const l1 = Math.hypot(e1x, e1y) || 1, l2 = Math.hypot(e2x, e2y) || 1
    const n1x = -e1y / l1, n1y = e1x / l1, n2x = -e2y / l2, n2y = e2x / l2
    let mx = n1x + n2x, my = n1y + n2y
    const ml = Math.hypot(mx, my) || 1
    mx /= ml; my /= ml
    const k = d / Math.max(0.3, mx * n1x + my * n1y)
    ox.push(xs[i] + mx * k)
    oy.push(ys[i] + my * k)
  }
  return { x: ox, y: oy }
}

/**
 * A pile of loose material: a 12-sided cone (or an elongated dump when `length` > 0) with sides at the angle of
 * repose, a flat top, a darker lower band and facets of slightly different colors.
 */
export function pushPile(ctx: TerrainContext, x: number, y: number, radius: number, height: number, length: number, rotationDeg: number, slopeDeg: number, base: Rgb): void {
  const { faces, rng } = ctx
  const a = rotationDeg * D2R
  const ca = Math.cos(a), sa = Math.sin(a)
  const xs: number[] = [], ys: number[] = []
  for (let i = 0; i < PILE_SIDES; i++) {
    const t = ((i + 0.5) / PILE_SIDES) * Math.PI * 2
    // Local: u to the right, v forward (stretched by the length); slightly irregular radius.
    const r = radius * (0.97 + rng() * 0.05)
    const u = Math.cos(t) * r
    const v = Math.sin(t) * r + (Math.sin(t) >= 0 ? length / 2 : -length / 2)
    xs.push(x + u * ca + v * sa)
    ys.push(y - u * sa + v * ca)
  }
  const inradius = radius * Math.cos(Math.PI / PILE_SIDES) * 0.94
  const tan = Math.tan(slopeDeg * D2R)
  const run = Math.min(height / tan, inradius * 0.9)
  const h = run * tan
  const mid = inset(xs, ys, run * 0.45)
  const top = inset(xs, ys, run)
  const zMid = h * 0.45
  beginGroup(faces)
  for (let i = 0; i < PILE_SIDES; i++) {
    const j = (i + 1) % PILE_SIDES
    const facet = 0.9 + rng() * 0.16
    pushQuad(faces, xs[i], ys[i], 0, xs[j], ys[j], 0, mid.x[j], mid.y[j], zMid, mid.x[i], mid.y[i], zMid, scale(base, 0.88 * facet), 0, 0, x, y, h * 0.2)
    pushQuad(faces, mid.x[i], mid.y[i], zMid, mid.x[j], mid.y[j], zMid, top.x[j], top.y[j], h, top.x[i], top.y[i], h, scale(base, facet), 0, 0, x, y, h * 0.2)
  }
  for (let i = 1; i + 1 < PILE_SIDES; i += 2) {
    const c = i + 2 < PILE_SIDES ? i + 2 : i + 1
    pushQuad(faces, top.x[0], top.y[0], h, top.x[i], top.y[i], h, top.x[i + 1], top.y[i + 1], h, top.x[c], top.y[c], h, scale(base, 1.02), 0, 0, x, y, h * 0.2)
    setLastTex(faces, TEX_LOOSE)
  }
  endGroup(faces)
  scatterRocks(ctx, Math.round((radius + length / 2) / 3), (u, v) => {
    const t = u * Math.PI * 2
    const r = radius * (1.02 + v * 0.25)
    const lu = Math.cos(t) * r, lv = Math.sin(t) * r + (Math.sin(t) >= 0 ? length / 2 : -length / 2)
    return [x + lu * ca + lv * sa, y - lu * sa + lv * ca]
  })
}

const MATERIAL: Readonly<Record<string, Rgb>> = { waste: WASTE, ore: ORE, muck: MUCK }

export function buildPiles(ctx: TerrainContext, terrain: TerrainConfig): void {
  for (const p of terrain.piles) pushPile(ctx, p.x, p.y, p.radius, p.height, p.length, p.rotationDeg, p.slopeDeg, MATERIAL[p.material] ?? WASTE)
  // Legacy random stockpiles: cones of random size inside the box.
  const { rng } = ctx
  for (const pile of terrain.stockpiles) {
    for (let i = 0; i < pile.count; i++) {
      const x = pile.minX + rng() * (pile.maxX - pile.minX)
      const y = pile.minY + rng() * (pile.maxY - pile.minY)
      const h = pile.maxHeight * (0.3 + rng() * 0.7)
      const radius = h / Math.tan(REPOSE_DEG * D2R) + 1 + rng() * 4
      pushPile(ctx, x, y, radius, h, rng() * radius, rng() * 180, 35 + rng() * 3, mix(WASTE, MUCK, rng()))
    }
  }
}

// ---- rocks -------------------------------------------------------------------------------------

/** Scatters `count` small rocks; `at(u, v)` maps two random numbers in [0, 1) to a ground point. */
function scatterRocks(ctx: TerrainContext, count: number, at: (u: number, v: number) => [number, number]): void {
  const { faces, rng, seed } = ctx
  if (count <= 0) return
  beginGroup(faces)
  for (let i = 0; i < count; i++) {
    const [x, y] = at(rng(), rng())
    const s = 0.35 + rng() * rng() * 1.3
    const yaw = rng() * 180
    const color = scale(rockColor(x, y, s * 3, seed), 0.85 + rng() * 0.2)
    frameReset(x, y, 0, yaw)
    framePitch((rng() - 0.5) * 30)
    // A tapered box reads as a rock at a distance.
    lboxTaper(faces, s, color)
  }
  endGroup(faces)
}

function lboxTaper(faces: FaceList, s: number, color: Rgb): void {
  lfrustum(faces, 0, 0, -0.15 * s, 0.55 * s, 0.62 * s, 0.32 * s, 5, color, 0, 0, 2, s)
}

// ---- scenery -----------------------------------------------------------------------------------

/**
 * Ground beyond the terrain: rectangular rings around the extent, slightly below the platform (no z-fighting
 * where they meet), then ridges in two rows and an optional volcano with a pale top.
 */
export function buildHorizon(ctx: TerrainContext, terrain: TerrainConfig): void {
  const horizon = terrain.horizon
  if (!horizon) return
  const { faces, rng, seed } = ctx
  const e = terrain.extent
  const cx = (e.minX + e.maxX) / 2, cy = (e.minY + e.maxY) / 2
  let x0 = e.minX, x1 = e.maxX, y0 = e.minY, y1 = e.maxY
  for (let ring = 0; ring < 6; ring++) {
    const grow = 60 * Math.pow(2.1, ring)
    const X0 = x0 - grow, X1 = x1 + grow, Y0 = y0 - grow, Y1 = y1 + grow
    const far = 0
    const segs = 6
    beginGroup(faces)
    for (let s = 0; s < segs; s++) {
      const ta = s / segs, tb = (s + 1) / segs
      // Four sides of the ring, each split in `segs` trapezoids.
      const quads: [number, number, number, number, number, number, number, number][] = [
        [x0 + (x1 - x0) * ta, y0, x0 + (x1 - x0) * tb, y0, X0 + (X1 - X0) * tb, Y0, X0 + (X1 - X0) * ta, Y0],
        [X0 + (X1 - X0) * ta, Y1, X0 + (X1 - X0) * tb, Y1, x0 + (x1 - x0) * tb, y1, x0 + (x1 - x0) * ta, y1],
        [X0, Y0 + (Y1 - Y0) * ta, x0, y0 + (y1 - y0) * ta, x0, y0 + (y1 - y0) * tb, X0, Y0 + (Y1 - Y0) * tb],
        [x1, y0 + (y1 - y0) * ta, X1, Y0 + (Y1 - Y0) * ta, X1, Y0 + (Y1 - Y0) * tb, x1, y0 + (y1 - y0) * tb],
      ]
      for (const q of quads) {
        const mx = (q[0] + q[4]) / 2, my = (q[1] + q[5]) / 2
        const c = mix(groundColor(mx, my, seed), mix(GREY_BROWN, OCHRE, 0.4), Math.min(0.7, 0.25 + ring * 0.12))
        // Counter-clockwise seen from above: the order above goes clockwise for some sides; fix by area sign.
        const area = (q[2] - q[0]) * (q[5] - q[1]) - (q[4] - q[0]) * (q[3] - q[1])
        if (area > 0) pushFlatQuad(faces, q[0], q[1], q[2], q[3], q[4], q[5], q[6], q[7], -0.06 * (ring + 1), c, 0, far)
        else pushFlatQuad(faces, q[6], q[7], q[4], q[5], q[2], q[3], q[0], q[1], -0.06 * (ring + 1), c, 0, far)
      }
    }
    endGroup(faces)
    x0 = X0; x1 = X1; y0 = Y0; y1 = Y1
  }
  if (horizon.mountains) {
    // Two rows of ridges: nearer and redder, farther, taller and more violet.
    for (const [count, dMin, dMax, hMin, hMax, tint] of [[16, 1100, 1500, 70, 190, 0.2], [14, 1700, 2400, 180, 420, 0.75]] as const) {
      for (let i = 0; i < count; i++) {
        const bearing = ((i + rng() * 0.7) / count) * 360
        const d = dMin + rng() * (dMax - dMin)
        const b = bearing * D2R
        const x = cx + Math.sin(b) * d, y = cy + Math.cos(b) * d
        const h = hMin + rng() * (hMax - hMin)
        const along = 500 + rng() * 700
        const slope = 14 + rng() * 12
        const color = scale(mix(MOUNTAIN_RED, MOUNTAIN_VIOLET, Math.min(1, tint + rng() * 0.3)), 0.92 + rng() * 0.14)
        ridge(faces, x, y, bearing + 90 + (rng() - 0.5) * 30, along, h, slope, color)
      }
    }
  }
  if (horizon.volcanoBearingDeg !== undefined) {
    const b = horizon.volcanoBearingDeg * D2R
    const d = 3200
    const x = cx + Math.sin(b) * d, y = cy + Math.cos(b) * d
    const h = 950, base = h / Math.tan(27 * D2R), cap = h * 0.8
    beginGroup(faces)
    lfrustumAt(faces, x, y, 0, cap, base, base * 0.24, MOUNTAIN_VIOLET)
    lfrustumAt(faces, x, y, cap, h, base * 0.24, base * 0.05, SNOW)
    endGroup(faces)
  }
}

function lfrustumAt(faces: FaceList, x: number, y: number, z0: number, z1: number, r0: number, r1: number, color: Rgb): void {
  frameReset(x, y, 0, 0)
  lfrustum(faces, 0, 0, z0, z1, r0, r1, 14, color, 0, FACE_FAR, 2)
}

/** A long ridge: two slopes that meet at a crest with a lower shoulder at each end, as a tent shape. */
function ridge(faces: FaceList, x: number, y: number, headingDeg: number, length: number, h: number, slopeDeg: number, color: Rgb): void {
  const a = headingDeg * D2R
  const fx = Math.sin(a), fy = Math.cos(a), rx = Math.cos(a), ry = -Math.sin(a)
  const half = length / 2
  const w = h / Math.tan(slopeDeg * D2R)
  const crest = half * 0.55
  const P = (u: number, v: number): [number, number] => [x + rx * u + fx * v, y + ry * u + fy * v]
  const [a0x, a0y] = P(-w, -half), [a1x, a1y] = P(-w, half), [b0x, b0y] = P(w, -half), [b1x, b1y] = P(w, half)
  const [c0x, c0y] = P(0, -crest), [c1x, c1y] = P(0, crest)
  const oz = h * 0.3
  beginGroup(faces)
  pushQuad(faces, a0x, a0y, 0, a1x, a1y, 0, c1x, c1y, h, c0x, c0y, h, scale(color, 0.97), 0, FACE_FAR, x, y, oz)
  pushQuad(faces, b1x, b1y, 0, b0x, b0y, 0, c0x, c0y, h, c1x, c1y, h, color, 0, FACE_FAR, x, y, oz)
  pushQuad(faces, a1x, a1y, 0, b1x, b1y, 0, c1x, c1y, h, c1x, c1y, h, scale(color, 0.94), 0, FACE_FAR, x, y, oz)
  pushQuad(faces, b0x, b0y, 0, a0x, a0y, 0, c0x, c0y, h, c0x, c0y, h, scale(color, 0.94), 0, FACE_FAR, x, y, oz)
  endGroup(faces)
}

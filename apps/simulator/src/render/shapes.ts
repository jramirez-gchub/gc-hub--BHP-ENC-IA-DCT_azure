/**
 * Geometry as flat typed arrays. A face is a convex planar quad with an outward normal,
 * a base color, an owner actor id (0 = no actor) and flags.
 */
import type { Rgb } from '../scenario/schema.ts'

const D2R = Math.PI / 180

/** The face ignores sun and ambient light (lamps). */
export const FACE_EMISSIVE = 1

export interface FaceList {
  count: number
  /** 12 numbers per face: 4 vertices (x, y, z) in counter-clockwise order seen from outside. */
  verts: Float64Array
  /** 3 numbers per face: unit normal. */
  normals: Float64Array
  /** 3 numbers per face: base color, 0 to 255. */
  colors: Float32Array
  /** 3 numbers per face: color after lighting, filled by `lightFaces`. */
  lit: Float32Array
  ids: Uint16Array
  flags: Uint8Array
}

export function createFaceList(capacity = 1024): FaceList {
  return {
    count: 0,
    verts: new Float64Array(capacity * 12),
    normals: new Float64Array(capacity * 3),
    colors: new Float32Array(capacity * 3),
    lit: new Float32Array(capacity * 3),
    ids: new Uint16Array(capacity),
    flags: new Uint8Array(capacity),
  }
}

export function clearFaces(list: FaceList): void {
  list.count = 0
}

function grow<T extends Float64Array | Float32Array | Uint16Array | Uint8Array>(a: T, size: number): T {
  const b = new (a.constructor as new (n: number) => T)(size)
  b.set(a)
  return b
}

function ensure(list: FaceList, extra: number): void {
  const need = list.count + extra
  const cap = list.ids.length
  if (need <= cap) return
  let next = cap * 2
  while (next < need) next *= 2
  list.verts = grow(list.verts, next * 12)
  list.normals = grow(list.normals, next * 3)
  list.colors = grow(list.colors, next * 3)
  list.lit = grow(list.lit, next * 3)
  list.ids = grow(list.ids, next)
  list.flags = grow(list.flags, next)
}

/** Adds one quad from 4 corners stored at offsets a, b, c, d (multiples of 3) of `pts`. */
function quadFrom(list: FaceList, pts: Float64Array, a: number, b: number, c: number, d: number, nx: number, ny: number, nz: number, color: Rgb, id: number, flags: number): void {
  const f = list.count++
  const v = list.verts
  const o = f * 12
  v[o] = pts[a]; v[o + 1] = pts[a + 1]; v[o + 2] = pts[a + 2]
  v[o + 3] = pts[b]; v[o + 4] = pts[b + 1]; v[o + 5] = pts[b + 2]
  v[o + 6] = pts[c]; v[o + 7] = pts[c + 1]; v[o + 8] = pts[c + 2]
  v[o + 9] = pts[d]; v[o + 10] = pts[d + 1]; v[o + 11] = pts[d + 2]
  const n = list.normals
  n[f * 3] = nx; n[f * 3 + 1] = ny; n[f * 3 + 2] = nz
  const col = list.colors
  col[f * 3] = color[0]; col[f * 3 + 1] = color[1]; col[f * 3 + 2] = color[2]
  list.ids[f] = id
  list.flags[f] = flags
}

const corners = new Float64Array(24)

/**
 * Adds an oriented box: center (cx, cy, cz), size sx (right) x sy (forward) x sz (up).
 * `yawDeg` turns the box (0 = forward points north, clockwise). `pitchDeg` tilts the forward axis up.
 */
export function pushBox(
  list: FaceList, cx: number, cy: number, cz: number, sx: number, sy: number, sz: number,
  yawDeg: number, color: Rgb, id = 0, pitchDeg = 0, flags = 0,
): void {
  ensure(list, 6)
  const a = yawDeg * D2R
  const b = pitchDeg * D2R
  const ca = Math.cos(a), sa = Math.sin(a), cb = Math.cos(b), sb = Math.sin(b)
  // Local axes: ux = right, uy = forward, uz = up.
  const uxx = ca, uxy = -sa, uxz = 0
  const uyx = sa * cb, uyy = ca * cb, uyz = sb
  const uzx = -sa * sb, uzy = -ca * sb, uzz = cb
  const hx = sx / 2, hy = sy / 2, hz = sz / 2
  // Corner k has signs i = bit 0, j = bit 1, k = bit 2 (0 -> -1, 1 -> +1).
  for (let k = 0; k < 8; k++) {
    const i = k & 1 ? hx : -hx
    const j = k & 2 ? hy : -hy
    const l = k & 4 ? hz : -hz
    corners[k * 3] = cx + i * uxx + j * uyx + l * uzx
    corners[k * 3 + 1] = cy + i * uxy + j * uyy + l * uzy
    corners[k * 3 + 2] = cz + i * uxz + j * uyz + l * uzz
  }
  const P = (i: number, j: number, k: number): number => ((i > 0 ? 1 : 0) | (j > 0 ? 2 : 0) | (k > 0 ? 4 : 0)) * 3
  quadFrom(list, corners, P(1, -1, -1), P(1, 1, -1), P(1, 1, 1), P(1, -1, 1), uxx, uxy, uxz, color, id, flags)
  quadFrom(list, corners, P(-1, 1, -1), P(-1, -1, -1), P(-1, -1, 1), P(-1, 1, 1), -uxx, -uxy, -uxz, color, id, flags)
  quadFrom(list, corners, P(1, 1, -1), P(-1, 1, -1), P(-1, 1, 1), P(1, 1, 1), uyx, uyy, uyz, color, id, flags)
  quadFrom(list, corners, P(-1, -1, -1), P(1, -1, -1), P(1, -1, 1), P(-1, -1, 1), -uyx, -uyy, -uyz, color, id, flags)
  quadFrom(list, corners, P(-1, -1, 1), P(1, -1, 1), P(1, 1, 1), P(-1, 1, 1), uzx, uzy, uzz, color, id, flags)
  quadFrom(list, corners, P(-1, 1, -1), P(1, 1, -1), P(1, -1, -1), P(-1, -1, -1), -uzx, -uzy, -uzz, color, id, flags)
}

const flat = new Float64Array(12)

/** Adds a horizontal rectangle facing up, centered at (cx, cy), turned by `yawDeg`, at height z. */
export function pushGroundRect(list: FaceList, cx: number, cy: number, sx: number, sy: number, yawDeg: number, z: number, color: Rgb, id = 0): void {
  ensure(list, 1)
  const a = yawDeg * D2R
  const ca = Math.cos(a), sa = Math.sin(a)
  const hx = sx / 2, hy = sy / 2
  const sxs = [-1, 1, 1, -1], sys = [-1, -1, 1, 1]
  for (let k = 0; k < 4; k++) {
    const i = sxs[k] * hx, j = sys[k] * hy
    flat[k * 3] = cx + i * ca + j * sa
    flat[k * 3 + 1] = cy - i * sa + j * ca
    flat[k * 3 + 2] = z
  }
  quadFrom(list, flat, 0, 3, 6, 9, 0, 0, 1, color, id, 0)
}

/** Adds an axis-aligned horizontal rectangle facing up. */
export function pushFlat(list: FaceList, x0: number, y0: number, x1: number, y1: number, z: number, color: Rgb, id = 0): void {
  ensure(list, 1)
  flat[0] = x0; flat[1] = y0; flat[2] = z
  flat[3] = x1; flat[4] = y0; flat[5] = z
  flat[6] = x1; flat[7] = y1; flat[8] = z
  flat[9] = x0; flat[10] = y1; flat[11] = z
  quadFrom(list, flat, 0, 3, 6, 9, 0, 0, 1, color, id, 0)
}

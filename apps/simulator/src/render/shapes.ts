/**
 * Geometry as flat typed arrays. A face is a convex planar polygon of 3 or 4 vertices (a triangle repeats its
 * last vertex) with an outward normal, a base color, an owner actor id (0 = no actor), flags and a texture kind.
 * Faces can be grouped; a group has a bounding sphere so the renderer can skip it when it is out of view.
 *
 * Models use a local frame (`frame*` functions): x to the right, y forward, z up. The `l*` primitives take
 * local coordinates. Nothing here allocates per face: the frame stack and the corner buffers are module state.
 */
import type { Rgb } from '../scenario/schema.ts'

const D2R = Math.PI / 180

/** The face ignores sun and ambient light (lamps). */
export const FACE_EMISSIVE = 1
/** Distant scenery: the fog uses a shorter distance (clear high-altitude air). */
export const FACE_FAR = 2
/** Decal: multiplies the color of the visible surface under it (shadow, wet ground, light pool). */
export const FACE_DECAL = 4
/** Translucent volume: blends its color over what is behind it (dust, water spray). Never writes depth or ids. */
export const FACE_TRANSLUCENT = 8
/** The decal belongs to the shadow batch: overlapping shadows darken a pixel once. */
export const FACE_SHADOW = 16

export interface FaceList {
  count: number
  /** 12 numbers per face: 4 vertices (x, y, z). Triangles repeat the third vertex. */
  verts: Float64Array
  /** 3 numbers per face: unit normal. */
  normals: Float64Array
  /** 3 numbers per face: base color, 0 to 255. Decals: multiply factor x 255. */
  colors: Float32Array
  /** 3 numbers per face: color after lighting, filled by `lightFaces`. */
  lit: Float32Array
  /** Opacity of a translucent face, or the strength of a decal, 0 to 1. */
  alpha: Float32Array
  ids: Uint16Array
  flags: Uint8Array
  /** Texture kind of a horizontal face (see `GRAIN` in raster.ts). 0 = flat color. */
  tex: Uint8Array
  groupCount: number
  /** 2 numbers per group: first face and end face (exclusive). */
  groups: Uint32Array
  /** 4 numbers per group: bounding sphere center and radius. */
  spheres: Float64Array
  /** First face of the group being built, or -1. */
  openGroup: number
}

export function createFaceList(capacity = 1024): FaceList {
  return {
    count: 0,
    verts: new Float64Array(capacity * 12),
    normals: new Float64Array(capacity * 3),
    colors: new Float32Array(capacity * 3),
    lit: new Float32Array(capacity * 3),
    alpha: new Float32Array(capacity),
    ids: new Uint16Array(capacity),
    flags: new Uint8Array(capacity),
    tex: new Uint8Array(capacity),
    groupCount: 0,
    groups: new Uint32Array(64 * 2),
    spheres: new Float64Array(64 * 4),
    openGroup: -1,
  }
}

export function clearFaces(list: FaceList): void {
  list.count = 0
  list.groupCount = 0
  list.openGroup = -1
}

function grow<T extends Float64Array | Float32Array | Uint32Array | Uint16Array | Uint8Array>(a: T, size: number): T {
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
  list.alpha = grow(list.alpha, next)
  list.ids = grow(list.ids, next)
  list.flags = grow(list.flags, next)
  list.tex = grow(list.tex, next)
}

// ---- groups --------------------------------------------------------------------------------------

/** Starts a group of faces. Groups do not nest: an open group is closed first. */
export function beginGroup(list: FaceList): void {
  if (list.openGroup >= 0) endGroup(list)
  list.openGroup = list.count
}

/** Closes the open group and computes its bounding sphere. An empty group is dropped. */
export function endGroup(list: FaceList): void {
  const start = list.openGroup
  list.openGroup = -1
  if (start < 0 || start >= list.count) return
  const end = list.count
  const v = list.verts
  let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity
  for (let o = start * 12, e = end * 12; o < e; o += 3) {
    const x = v[o], y = v[o + 1], z = v[o + 2]
    if (x < minX) minX = x
    if (x > maxX) maxX = x
    if (y < minY) minY = y
    if (y > maxY) maxY = y
    if (z < minZ) minZ = z
    if (z > maxZ) maxZ = z
  }
  const cx = (minX + maxX) / 2, cy = (minY + maxY) / 2, cz = (minZ + maxZ) / 2
  let r2 = 0
  for (let o = start * 12, e = end * 12; o < e; o += 3) {
    const dx = v[o] - cx, dy = v[o + 1] - cy, dz = v[o + 2] - cz
    const d2 = dx * dx + dy * dy + dz * dz
    if (d2 > r2) r2 = d2
  }
  const g = list.groupCount++
  if (list.groups.length < list.groupCount * 2) {
    list.groups = grow(list.groups, list.groups.length * 2)
    list.spheres = grow(list.spheres, list.spheres.length * 2)
  }
  list.groups[g * 2] = start
  list.groups[g * 2 + 1] = end
  list.spheres[g * 4] = cx
  list.spheres[g * 4 + 1] = cy
  list.spheres[g * 4 + 2] = cz
  list.spheres[g * 4 + 3] = Math.sqrt(r2)
}

// ---- raw faces -----------------------------------------------------------------------------------

function setFace(list: FaceList, f: number, nx: number, ny: number, nz: number, color: Rgb, id: number, flags: number): void {
  const n = list.normals
  n[f * 3] = nx; n[f * 3 + 1] = ny; n[f * 3 + 2] = nz
  const col = list.colors
  col[f * 3] = color[0]; col[f * 3 + 1] = color[1]; col[f * 3 + 2] = color[2]
  list.ids[f] = id
  list.flags[f] = flags
  list.tex[f] = 0
  list.alpha[f] = 1
}

/** Adds one quad from 4 corners stored at offsets a, b, c, d (multiples of 3) of `pts`, with a known normal. */
function quadFrom(list: FaceList, pts: Float64Array, a: number, b: number, c: number, d: number, nx: number, ny: number, nz: number, color: Rgb, id: number, flags: number): void {
  const f = list.count++
  const v = list.verts
  const o = f * 12
  v[o] = pts[a]; v[o + 1] = pts[a + 1]; v[o + 2] = pts[a + 2]
  v[o + 3] = pts[b]; v[o + 4] = pts[b + 1]; v[o + 5] = pts[b + 2]
  v[o + 6] = pts[c]; v[o + 7] = pts[c + 1]; v[o + 8] = pts[c + 2]
  v[o + 9] = pts[d]; v[o + 10] = pts[d + 1]; v[o + 11] = pts[d + 2]
  setFace(list, f, nx, ny, nz, color, id, flags)
}

const NW = new Float64Array(3)

/** Adds the Newell term of the edge p -> q to NW. */
function newell(pts: Float64Array, p: number, q: number): void {
  NW[0] += (pts[p + 1] - pts[q + 1]) * (pts[p + 2] + pts[q + 2])
  NW[1] += (pts[p + 2] - pts[q + 2]) * (pts[p] + pts[q])
  NW[2] += (pts[p] - pts[q]) * (pts[p + 1] + pts[q + 1])
}

/**
 * Adds a planar convex quad (or a triangle when c and d are the same point) from world points of `pts`.
 * The normal comes from the vertex order (Newell). When (ox, oy, oz) is finite it is a point inside the solid:
 * a normal that points to it is flipped, so the caller does not need to care about the winding.
 */
function polyFrom(list: FaceList, pts: Float64Array, a: number, b: number, c: number, d: number, ox: number, oy: number, oz: number, color: Rgb, id: number, flags: number): void {
  newell(pts, a, b)
  newell(pts, b, c)
  newell(pts, c, d)
  newell(pts, d, a)
  let nx = NW[0], ny = NW[1], nz = NW[2]
  NW[0] = 0; NW[1] = 0; NW[2] = 0
  const len = Math.hypot(nx, ny, nz)
  if (len < 1e-12) return // degenerate (zero area)
  nx /= len; ny /= len; nz /= len
  ensure(list, 1)
  if (Number.isFinite(ox) && nx * (pts[a] - ox) + ny * (pts[a + 1] - oy) + nz * (pts[a + 2] - oz) < 0) {
    // Flip the normal and the order: the vertices stay counter-clockwise seen from outside.
    quadFrom(list, pts, a, d, c, b, -nx, -ny, -nz, color, id, flags)
    return
  }
  quadFrom(list, pts, a, b, c, d, nx, ny, nz, color, id, flags)
}

/** Sets the texture kind of the last face added. */
export function setLastTex(list: FaceList, tex: number): void {
  if (list.count > 0) list.tex[list.count - 1] = tex
}

/** Sets flags and alpha of the faces [from, count). */
export function markFaces(list: FaceList, from: number, flags: number, alpha = 1): void {
  for (let f = from; f < list.count; f++) {
    list.flags[f] |= flags
    list.alpha[f] = alpha
  }
}

// ---- world-space primitives ---------------------------------------------------------------------

/**
 * Adds an oriented box: center (cx, cy, cz), size sx (right) x sy (forward) x sz (up).
 * `yawDeg` turns the box (0 = forward points north, clockwise). `pitchDeg` tilts the forward axis up.
 */
export function pushBox(
  list: FaceList, cx: number, cy: number, cz: number, sx: number, sy: number, sz: number,
  yawDeg: number, color: Rgb, id = 0, pitchDeg = 0, flags = 0,
): void {
  frameReset(cx, cy, cz, yawDeg)
  if (pitchDeg !== 0) framePitch(pitchDeg)
  lbox(list, 0, 0, 0, sx, sy, sz, color, id, flags)
}

const flat = new Float64Array(12)

/** Adds a horizontal rectangle facing up, centered at (cx, cy), turned by `yawDeg`, at height z. */
export function pushGroundRect(list: FaceList, cx: number, cy: number, sx: number, sy: number, yawDeg: number, z: number, color: Rgb, id = 0, flags = 0): void {
  ensure(list, 1)
  const a = yawDeg * D2R
  const ca = Math.cos(a), sa = Math.sin(a)
  const hx = sx / 2, hy = sy / 2
  for (let k = 0; k < 4; k++) {
    const i = (k === 1 || k === 2 ? 1 : -1) * hx, j = (k >= 2 ? 1 : -1) * hy
    flat[k * 3] = cx + i * ca + j * sa
    flat[k * 3 + 1] = cy - i * sa + j * ca
    flat[k * 3 + 2] = z
  }
  quadFrom(list, flat, 0, 3, 6, 9, 0, 0, 1, color, id, flags)
}

/** Adds an axis-aligned horizontal rectangle facing up. */
export function pushFlat(list: FaceList, x0: number, y0: number, x1: number, y1: number, z: number, color: Rgb, id = 0, flags = 0): void {
  ensure(list, 1)
  flat[0] = x0; flat[1] = y0; flat[2] = z
  flat[3] = x1; flat[4] = y0; flat[5] = z
  flat[6] = x1; flat[7] = y1; flat[8] = z
  flat[9] = x0; flat[10] = y1; flat[11] = z
  quadFrom(list, flat, 0, 3, 6, 9, 0, 0, 1, color, id, flags)
}

/** Adds a horizontal quad facing up from 4 world points (x, y) in counter-clockwise order, at height z. */
export function pushFlatQuad(
  list: FaceList, x0: number, y0: number, x1: number, y1: number, x2: number, y2: number, x3: number, y3: number,
  z: number, color: Rgb, id = 0, flags = 0,
): void {
  ensure(list, 1)
  flat[0] = x0; flat[1] = y0; flat[2] = z
  flat[3] = x1; flat[4] = y1; flat[5] = z
  flat[6] = x2; flat[7] = y2; flat[8] = z
  flat[9] = x3; flat[10] = y3; flat[11] = z
  quadFrom(list, flat, 0, 3, 6, 9, 0, 0, 1, color, id, flags)
}

/**
 * Adds a planar convex quad from 4 world points. The normal comes from the order (counter-clockwise seen from
 * the front), or, when (ox, oy, oz) is given, it points away from that point (a point inside the solid).
 */
export function pushQuad(
  list: FaceList, x0: number, y0: number, z0: number, x1: number, y1: number, z1: number,
  x2: number, y2: number, z2: number, x3: number, y3: number, z3: number, color: Rgb, id = 0, flags = 0,
  ox = Number.NaN, oy = 0, oz = 0,
): void {
  flat[0] = x0; flat[1] = y0; flat[2] = z0
  flat[3] = x1; flat[4] = y1; flat[5] = z1
  flat[6] = x2; flat[7] = y2; flat[8] = z2
  flat[9] = x3; flat[10] = y3; flat[11] = z3
  polyFrom(list, flat, 0, 3, 6, 9, ox, oy, oz, color, id, flags)
}

/** Adds a triangle from 3 world points (counter-clockwise seen from the front). */
export function pushTri(
  list: FaceList, x0: number, y0: number, z0: number, x1: number, y1: number, z1: number,
  x2: number, y2: number, z2: number, color: Rgb, id = 0, flags = 0,
): void {
  pushQuad(list, x0, y0, z0, x1, y1, z1, x2, y2, z2, x2, y2, z2, color, id, flags)
}

// ---- local frame ---------------------------------------------------------------------------------

const STACK = 16
// Per frame: origin (3), right (3), forward (3), up (3).
const FR = new Float64Array(STACK * 12)
let fp = 0

/** Sets the frame: origin (x, y, z) in the world, forward turned by `yawDeg` from north (clockwise). */
export function frameReset(x: number, y: number, z: number, yawDeg: number): void {
  fp = 0
  const a = yawDeg * D2R
  const ca = Math.cos(a), sa = Math.sin(a)
  FR[0] = x; FR[1] = y; FR[2] = z
  FR[3] = ca; FR[4] = -sa; FR[5] = 0
  FR[6] = sa; FR[7] = ca; FR[8] = 0
  FR[9] = 0; FR[10] = 0; FR[11] = 1
}

/** Saves the current frame. Pair each push with a pop. */
export function framePush(): void {
  if (fp + 1 >= STACK) throw new RangeError('frame stack overflow')
  FR.copyWithin((fp + 1) * 12, fp * 12, fp * 12 + 12)
  fp++
}

export function framePop(): void {
  if (fp === 0) throw new RangeError('frame stack underflow')
  fp--
}

/** Moves the origin by local (dx, dy, dz). */
export function frameTranslate(dx: number, dy: number, dz: number): void {
  const o = fp * 12
  FR[o] += dx * FR[o + 3] + dy * FR[o + 6] + dz * FR[o + 9]
  FR[o + 1] += dx * FR[o + 4] + dy * FR[o + 7] + dz * FR[o + 10]
  FR[o + 2] += dx * FR[o + 5] + dy * FR[o + 8] + dz * FR[o + 11]
}

/** Turns about the local up axis, clockwise seen from above (like a heading). */
export function frameYaw(deg: number): void {
  const o = fp * 12
  const a = deg * D2R, c = Math.cos(a), s = Math.sin(a)
  for (let k = 0; k < 3; k++) {
    const r = FR[o + 3 + k], f = FR[o + 6 + k]
    FR[o + 3 + k] = r * c - f * s
    FR[o + 6 + k] = f * c + r * s
  }
}

/** Turns about the local right axis. Positive raises the forward axis. */
export function framePitch(deg: number): void {
  const o = fp * 12
  const a = deg * D2R, c = Math.cos(a), s = Math.sin(a)
  for (let k = 0; k < 3; k++) {
    const f = FR[o + 6 + k], u = FR[o + 9 + k]
    FR[o + 6 + k] = f * c + u * s
    FR[o + 9 + k] = u * c - f * s
  }
}

/** Turns about the local forward axis. Positive lowers the right side. */
export function frameRoll(deg: number): void {
  const o = fp * 12
  const a = deg * D2R, c = Math.cos(a), s = Math.sin(a)
  for (let k = 0; k < 3; k++) {
    const r = FR[o + 3 + k], u = FR[o + 9 + k]
    FR[o + 3 + k] = r * c - u * s
    FR[o + 9 + k] = u * c + r * s
  }
}

/** World position of a local point, written to `out` at offset `at`. */
function toWorld(out: Float64Array, at: number, x: number, y: number, z: number): void {
  const o = fp * 12
  out[at] = FR[o] + x * FR[o + 3] + y * FR[o + 6] + z * FR[o + 9]
  out[at + 1] = FR[o + 1] + x * FR[o + 4] + y * FR[o + 7] + z * FR[o + 10]
  out[at + 2] = FR[o + 2] + x * FR[o + 5] + y * FR[o + 8] + z * FR[o + 11]
}

/** World position of a local point. Allocation-free variant for callers: reads `frameOut` after the call. */
export const frameOut = new Float64Array(3)
export function frameToWorld(x: number, y: number, z: number): void {
  toWorld(frameOut, 0, x, y, z)
}

// ---- local primitives ----------------------------------------------------------------------------

const H = new Float64Array(24)

/** Emits the 6 faces of the hexahedron stored in H (corner k: bit 0 = +x, bit 1 = +y, bit 2 = +z). */
function emitHex(list: FaceList, color: Rgb, id: number, flags: number, skipBottom: boolean): void {
  let ox = 0, oy = 0, oz = 0
  for (let k = 0; k < 8; k++) { ox += H[k * 3]; oy += H[k * 3 + 1]; oz += H[k * 3 + 2] }
  ox /= 8; oy /= 8; oz /= 8
  ensure(list, 6)
  polyFrom(list, H, 1 * 3, 3 * 3, 7 * 3, 5 * 3, ox, oy, oz, color, id, flags) // +x
  polyFrom(list, H, 2 * 3, 0, 4 * 3, 6 * 3, ox, oy, oz, color, id, flags) // -x
  polyFrom(list, H, 3 * 3, 2 * 3, 6 * 3, 7 * 3, ox, oy, oz, color, id, flags) // +y
  polyFrom(list, H, 0, 1 * 3, 5 * 3, 4 * 3, ox, oy, oz, color, id, flags) // -y
  polyFrom(list, H, 4 * 3, 5 * 3, 7 * 3, 6 * 3, ox, oy, oz, color, id, flags) // +z
  if (!skipBottom) polyFrom(list, H, 2 * 3, 3 * 3, 1 * 3, 0, ox, oy, oz, color, id, flags) // -z
}

/** Local axis-aligned box centered at (x, y, z) with size (sx, sy, sz). The normals are the frame axes. */
export function lbox(list: FaceList, x: number, y: number, z: number, sx: number, sy: number, sz: number, color: Rgb, id = 0, flags = 0, skipBottom = false): void {
  const hx = sx / 2, hy = sy / 2, hz = sz / 2
  for (let k = 0; k < 8; k++) {
    toWorld(H, k * 3, x + (k & 1 ? hx : -hx), y + (k & 2 ? hy : -hy), z + (k & 4 ? hz : -hz))
  }
  ensure(list, 6)
  const o = fp * 12
  const rx = FR[o + 3], ry = FR[o + 4], rz = FR[o + 5]
  const fx = FR[o + 6], fy = FR[o + 7], fz = FR[o + 8]
  const ux = FR[o + 9], uy = FR[o + 10], uz = FR[o + 11]
  quadFrom(list, H, 1 * 3, 3 * 3, 7 * 3, 5 * 3, rx, ry, rz, color, id, flags)
  quadFrom(list, H, 2 * 3, 0, 4 * 3, 6 * 3, -rx, -ry, -rz, color, id, flags)
  quadFrom(list, H, 3 * 3, 2 * 3, 6 * 3, 7 * 3, fx, fy, fz, color, id, flags)
  quadFrom(list, H, 0, 1 * 3, 5 * 3, 4 * 3, -fx, -fy, -fz, color, id, flags)
  quadFrom(list, H, 4 * 3, 5 * 3, 7 * 3, 6 * 3, ux, uy, uz, color, id, flags)
  if (!skipBottom) quadFrom(list, H, 2 * 3, 3 * 3, 1 * 3, 0, -ux, -uy, -uz, color, id, flags)
}

/**
 * Local tapered box: bottom rectangle (sx0 x sy0) at z0 and top rectangle (sx1 x sy1) at z1, both centered on
 * (x, y) except the top, which is shifted by (dx, dy). The sides stay planar because the edges stay parallel.
 */
export function ltaper(
  list: FaceList, x: number, y: number, z0: number, z1: number, sx0: number, sy0: number, sx1: number, sy1: number,
  color: Rgb, id = 0, flags = 0, dx = 0, dy = 0, skipBottom = false,
): void {
  for (let k = 0; k < 8; k++) {
    const top = (k & 4) !== 0
    const hx = (top ? sx1 : sx0) / 2, hy = (top ? sy1 : sy0) / 2
    toWorld(H, k * 3, x + (top ? dx : 0) + (k & 1 ? hx : -hx), y + (top ? dy : 0) + (k & 2 ? hy : -hy), top ? z1 : z0)
  }
  emitHex(list, color, id, flags, skipBottom)
}

const P = new Float64Array(2 * 3 * 16)

/**
 * Local prism: a convex profile in the (y, z) plane (pairs in `prof`, any winding), scaled by (sy, sz) and moved
 * by (oy, oz), extruded along x from x0 to x1. Up to 16 profile points. `caps`: bit 0 = cap at x0, bit 1 = at x1.
 */
export function lprismX(
  list: FaceList, x0: number, x1: number, prof: readonly number[], sy: number, sz: number, oy: number, oz: number,
  color: Rgb, id = 0, flags = 0, caps = 3,
): void {
  const n = prof.length >> 1
  let cy = 0, cz = 0
  for (let i = 0; i < n; i++) {
    const y = oy + prof[i * 2] * sy, z = oz + prof[i * 2 + 1] * sz
    cy += y; cz += z
    toWorld(P, i * 3, x0, y, z)
    toWorld(P, (n + i) * 3, x1, y, z)
  }
  emitPrism(list, n, (x0 + x1) / 2, cy / n, cz / n, 0, color, id, flags, caps)
}

/** Local prism with a convex profile in the (x, z) plane, extruded along y from y0 to y1. */
export function lprismY(
  list: FaceList, y0: number, y1: number, prof: readonly number[], sx: number, sz: number, ox: number, oz: number,
  color: Rgb, id = 0, flags = 0, caps = 3,
): void {
  const n = prof.length >> 1
  let cx = 0, cz = 0
  for (let i = 0; i < n; i++) {
    const x = ox + prof[i * 2] * sx, z = oz + prof[i * 2 + 1] * sz
    cx += x; cz += z
    toWorld(P, i * 3, x, y0, z)
    toWorld(P, (n + i) * 3, x, y1, z)
  }
  emitPrism(list, n, cx / n, (y0 + y1) / 2, cz / n, 1, color, id, flags, caps)
}

/** Local prism with a convex profile in the (x, y) plane, extruded along z from z0 to z1 (an upright column). */
export function lprismZ(
  list: FaceList, z0: number, z1: number, prof: readonly number[], sx: number, sy: number, ox: number, oy: number,
  color: Rgb, id = 0, flags = 0, caps = 2,
): void {
  const n = prof.length >> 1
  let cx = 0, cy = 0
  for (let i = 0; i < n; i++) {
    const x = ox + prof[i * 2] * sx, y = oy + prof[i * 2 + 1] * sy
    cx += x; cy += y
    toWorld(P, i * 3, x, y, z0)
    toWorld(P, (n + i) * 3, x, y, z1)
  }
  emitPrism(list, n, cx / n, cy / n, (z0 + z1) / 2, 2, color, id, flags, caps)
}

/** Emits the sides and caps of the prism stored in P: points 0..n-1 at one end, n..2n-1 at the other. */
function emitPrism(list: FaceList, n: number, lx: number, ly: number, lz: number, _axis: number, color: Rgb, id: number, flags: number, caps: number): void {
  // The local centroid of the solid, in world space, decides the outward side of every face.
  toWorld(Q, 0, lx, ly, lz)
  const ox = Q[0], oy = Q[1], oz = Q[2]
  ensure(list, n + n)
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n
    polyFrom(list, P, i * 3, j * 3, (n + j) * 3, (n + i) * 3, ox, oy, oz, color, id, flags)
  }
  for (let side = 0; side < 2; side++) {
    if (!(caps & (1 << side))) continue
    const base = side * n
    // Fan of quads (0, i, i+1, i+2) over a convex polygon; a last triangle when needed.
    for (let i = 1; i + 1 < n; i += 2) {
      const c = i + 2 < n ? i + 2 : i + 1
      polyFrom(list, P, base * 3, (base + i) * 3, (base + i + 1) * 3, (base + c) * 3, ox, oy, oz, color, id, flags)
    }
  }
}

const Q = new Float64Array(3)

/** Unit regular polygons (pairs), first vertex at angle 0 on the first axis, counter-clockwise. */
function regular(n: number, phase = 0): readonly number[] {
  const out: number[] = []
  for (let i = 0; i < n; i++) {
    const a = phase + (i / n) * Math.PI * 2
    out.push(Math.cos(a), Math.sin(a))
  }
  return out
}

/** Unit hexagon and octagon (radius 1), flat side down for the octagon. */
export const HEX = regular(6, Math.PI / 6)
export const OCT = regular(8, Math.PI / 8)

/**
 * Local upright frustum with a regular n-gon section: radius r0 at z0, r1 at z1 (r1 = 0 gives a pyramid).
 * `caps`: bit 0 = bottom, bit 1 = top.
 */
export function lfrustum(
  list: FaceList, x: number, y: number, z0: number, z1: number, r0: number, r1: number, sides: number,
  color: Rgb, id = 0, flags = 0, caps = 2, phase = 0,
): void {
  const n = Math.max(3, Math.min(16, sides | 0))
  for (let i = 0; i < n; i++) {
    const a = phase + (i / n) * Math.PI * 2
    const c = Math.cos(a), s = Math.sin(a)
    toWorld(P, i * 3, x + c * r0, y + s * r0, z0)
    toWorld(P, (n + i) * 3, x + c * Math.max(r1, 1e-4), y + s * Math.max(r1, 1e-4), z1)
  }
  emitPrism(list, n, x, y, (z0 + z1) / 2, 2, color, id, flags, r1 > 1e-3 ? caps : caps & 1)
}

// ---- shadow casters ------------------------------------------------------------------------------

/** Boxes that cast shadows: 8 world corners and the ground height under them, per caster. */
export interface Casters {
  count: number
  corners: Float64Array
  ground: Float64Array
}

export function createCasters(capacity = 256): Casters {
  return { count: 0, corners: new Float64Array(capacity * 24), ground: new Float64Array(capacity) }
}

/** Adds a local box of the current frame as a shadow caster standing on the ground at height `groundZ`. */
export function castBox(c: Casters, x: number, y: number, z: number, sx: number, sy: number, sz: number, groundZ: number): void {
  if ((c.count + 1) * 24 > c.corners.length) {
    c.corners = grow(c.corners, c.corners.length * 2)
    c.ground = grow(c.ground, c.ground.length * 2)
  }
  const hx = sx / 2, hy = sy / 2, hz = sz / 2
  const base = c.count * 24
  for (let k = 0; k < 8; k++) toWorld(c.corners, base + k * 3, x + (k & 1 ? hx : -hx), y + (k & 2 ? hy : -hy), z + (k & 4 ? hz : -hz))
  c.ground[c.count] = groundZ
  c.count++
}

const SX = new Float64Array(8), SY = new Float64Array(8)
const HULL = new Int32Array(9)

/**
 * Projects every caster onto its ground plane and adds the convex hull as decal faces. With `lamp` (x, y, z) the
 * light is a point (a light tower) that reaches `range` meters; otherwise `dir` is the unit vector toward the sun.
 * `color` is the multiply factor x 255 for a point light; sun shadows use the look factor (FACE_SHADOW).
 */
export function projectCasters(
  c: Casters, out: FaceList, dir: readonly [number, number, number] | null, lamps: Float64Array | null, range: number,
  strength: number, color: Rgb,
): void {
  if (strength <= 0) return
  if (dir && dir[2] < 0.08) return
  for (let k = 0; k < c.count; k++) {
    const base = k * 24
    const zg = c.ground[k]
    let lx = 0, ly = 0, lz = 0, alpha = strength
    if (!dir) {
      if (!lamps) return
      // Nearest lamp in range, by the horizontal distance to the first corner.
      let best = range * range
      let found = -1
      for (let i = 0; i < lamps.length; i += 3) {
        const dx = lamps[i] - c.corners[base], dy = lamps[i + 1] - c.corners[base + 1]
        const d2 = dx * dx + dy * dy
        if (d2 < best) { best = d2; found = i }
      }
      if (found < 0) continue
      lx = lamps[found]; ly = lamps[found + 1]; lz = lamps[found + 2]
      alpha = strength * (1 - best / (range * range))
    }
    if (!dir) {
      // A lamp only casts the shadows of low casters (persons, light vehicles): the shadow of a tall truck would
      // cover a large part of the image for a small gain.
      let top = 0
      for (let i = 0; i < 8; i++) top = Math.max(top, c.corners[base + i * 3 + 2] - zg)
      if (top > 3.2) continue
    }
    let n = 0
    for (let i = 0; i < 8; i++) {
      const x = c.corners[base + i * 3], y = c.corners[base + i * 3 + 1], z = c.corners[base + i * 3 + 2]
      if (dir) {
        const t = (z - zg) / dir[2]
        SX[n] = x - dir[0] * t
        SY[n] = y - dir[1] * t
        n++
      } else {
        if (z >= lz - 0.3) continue
        // Long shadows are cut at 1.8 times the distance from the lamp.
        const t = Math.min(1.8, (lz - zg) / (lz - z))
        SX[n] = lx + (x - lx) * t
        SY[n] = ly + (y - ly) * t
        n++
      }
    }
    if (n < 3) continue
    const h = hull(n)
    if (h < 3) continue
    const zd = zg + 0.03
    const flags = FACE_DECAL | (dir ? FACE_SHADOW : 0)
    for (let i = 1; i + 1 < h; i += 2) {
      const a = HULL[0], b = HULL[i], d = HULL[i + 1], e = HULL[i + 2 < h ? i + 2 : i + 1]
      pushFlatQuad(out, SX[a], SY[a], SX[b], SY[b], SX[d], SY[d], SX[e], SY[e], zd, color, 0, flags)
      out.alpha[out.count - 1] = alpha
    }
  }
}

/** Gift wrapping over SX/SY [0, n). Writes the hull indices, counter-clockwise, to HULL and returns their count. */
function hull(n: number): number {
  let start = 0
  for (let i = 1; i < n; i++) if (SX[i] < SX[start] || (SX[i] === SX[start] && SY[i] < SY[start])) start = i
  let h = 0
  let p = start
  do {
    HULL[h++] = p
    let q = (p + 1) % n
    for (let r = 0; r < n; r++) {
      const cross = (SX[q] - SX[p]) * (SY[r] - SY[p]) - (SY[q] - SY[p]) * (SX[r] - SX[p])
      if (cross < 0 || (cross === 0 && (SX[r] - SX[p]) ** 2 + (SY[r] - SY[p]) ** 2 > (SX[q] - SX[p]) ** 2 + (SY[q] - SY[p]) ** 2)) q = r
    }
    p = q
  } while (p !== start && h < 8)
  return h
}

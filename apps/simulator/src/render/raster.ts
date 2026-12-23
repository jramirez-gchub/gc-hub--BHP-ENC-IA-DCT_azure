/**
 * Software z-buffer rasterizer. Scanline triangles, 1/z depth, flat color per face with sun, sky light, light
 * towers and distance fog. Writes color, depth and actor id per pixel. No allocation per face.
 *
 * Passes of one frame:
 *   1. Sky gradient with the sun glow; depth and ids cleared.
 *   2. Opaque faces (static scene, then actors). Groups out of the view are skipped. Horizontal ground faces near
 *      the camera get a world-anchored grain: the hash of the world cell, so a ground point keeps its color when
 *      the camera pans or tilts.
 *   3. Decals on the visible surface: shadows, wet road, light pools. They test the height of the surface, never
 *      write depth or ids, and overlapping shadows darken a pixel once.
 *   4. Translucent volumes (dust, spray): blended over what is behind them. No depth, no ids.
 *   5. Lamp halos, then the OSD.
 */
import type { LookName } from '../scenario/schema.ts'
import type { World } from '../world/world.ts'
import { formatOsdTime } from '../world/clock.ts'
import { cameraView, NEAR_PLANE, panoramaViews } from './camera.ts'
import type { CameraPose, CameraView } from './camera.ts'
import { LOOKS, TOWER_RANGE_M, TOWER_TINT } from './looks.ts'
import type { LookParams } from './looks.ts'
import { buildDynamicScene, buildStaticDecals, buildStaticScene, createDynamicScene } from './models.ts'
import type { DynamicScene, StaticScene } from './models.ts'
import { drawOsd } from './osd.ts'
import { FACE_DECAL, FACE_EMISSIVE, FACE_FAR, FACE_SHADOW, FACE_TRANSLUCENT, createFaceList } from './shapes.ts'
import type { FaceList } from './shapes.ts'
import { createRenderTarget, packRgb } from './target.ts'
import type { RenderTarget } from './target.ts'

/**
 * Grain of the texture kinds: smallest fine cell (m) and amplitude (+- fraction). The coarse octave of the
 * pattern is 4 x 4 fine cells. The fine cell of a face is the smallest power-of-two multiple of the base cell that covers at
 * least GRAIN_TARGET_PX pixels at the distance of the face; the face keeps it while the camera pans or tilts.
 */
export const GRAIN: readonly (readonly [number, number])[] = [
  [0, 0],
  [0.03, 0.07], // 1: platform gravel
  [0.03, 0.055], // 2: compacted road
  [0.06, 0.1], // 3: loose material (piles, berm tops)
  [0.06, 0.08], // 4: bench berm
]
/** Target size of a fine grain cell on the image, and the largest fine cell (beyond it the face is flat). */
const GRAIN_TARGET_PX = 1.7
const GRAIN_MAX_CELL_M = 0.17
/** The decal shows on a surface within this height (m) of the decal plane. */
const DECAL_TOL_M = 0.14

// Current target, set by `bindTarget`. Module state keeps the inner loops free of property lookups.
let W = 0
let H = 0
let PX: Uint32Array = new Uint32Array(0)
let ZB: Float32Array = new Float32Array(0)
let IDB: Uint16Array = new Uint16Array(0)
let IDBOX: Int32Array = new Int32Array(5)
/**
 * Farthest depth (1/z) of each row when the row is fully covered, else 0. Computed on demand for distant scenery:
 * a row of a mountain behind the pit wall is skipped instead of being tested pixel by pixel.
 */
let ROWMIN: Float32Array = new Float32Array(0)
let ROWDONE: Uint8Array = new Uint8Array(0)
let FAR_MAX_IZ = 0
/** Stamp per pixel: a decal batch marks the pixels it changed. Shared by every target (renders are sequential). */
let ST: Uint8Array = new Uint8Array(0)
let STAMP = 0

// Current view.
let VPX = 0, VPY = 0, VPZ = 0, VRX = 0, VRY = 0, VUX = 0, VUY = 0, VUZ = 0, VFX = 0, VFY = 0, VFZ = 0
let VF = 1, VCX = 0, VCY = 0

// Current face.
const M_FLAT = 0, M_TEX = 1, M_DECAL = 2, M_VEIL = 3, M_LIGHT = 4, M_FAR = 5
let MODE = M_FLAT
let COLOR = 0
let ID = 0
const PAL = new Uint32Array(8)
let TEXH = 0, INV1 = 0
let KR = 256, KG = 256, KB = 256
let DZ = 0
let USE_STAMP = false
let AR = 0, AG = 0, AB = 0, AL = 0

// Current fog and glare of the frame.
let FOG_R = 0, FOG_G = 0, FOG_B = 0
let INV_VIS = 0
let FAR_FOG = 1
let SHADOW_R = 128, SHADOW_G = 128, SHADOW_B = 128
let GRAIN_ON = true

const cxs = new Float64Array(8), cys = new Float64Array(8), czs = new Float64Array(8)
const sxs = new Float64Array(8), sys = new Float64Array(8), izs = new Float64Array(8)
const tx = new Float64Array(8), ty = new Float64Array(8), tz = new Float64Array(8)

function bindTarget(target: RenderTarget): void {
  W = target.width
  H = target.height
  PX = target.px
  ZB = target.zbuf
  IDB = target.ids
  IDBOX = target.idBox
  if (ST.length < W * H) {
    ST = new Uint8Array(W * H)
    STAMP = 0
  }
  if (ROWMIN.length < H) {
    ROWMIN = new Float32Array(H)
    ROWDONE = new Uint8Array(H)
  }
  ROWDONE.fill(0, 0, H)
}

/** Fills ROWMIN for the rows [y0, y1] not computed yet in this frame. */
function coverRows(y0: number, y1: number): void {
  const zb = ZB, w = W
  for (let y = Math.max(0, y0); y <= y1 && y < H; y++) {
    if (ROWDONE[y]) continue
    ROWDONE[y] = 1
    let min = Infinity
    for (let i = y * w, e = i + w; i < e; i++) {
      const z = zb[i]
      if (z < min) {
        min = z
        if (z <= 0) break
      }
    }
    ROWMIN[y] = min
  }
}

function bindView(v: CameraView): void {
  VPX = v.px; VPY = v.py; VPZ = v.pz
  VRX = v.rx; VRY = v.ry
  VUX = v.ux; VUY = v.uy; VUZ = v.uz
  VFX = v.fx; VFY = v.fy; VFZ = v.fz
  VF = v.focal; VCX = v.cx; VCY = v.cy
}

/** Starts a new decal batch: pixels changed by an earlier batch can change again. */
function nextStamp(): void {
  STAMP++
  if (STAMP > 255) {
    ST.fill(0)
    STAMP = 1
  }
}

/** Grain pattern: 256 x 256 fine cells, each the sum of a fine and a coarse (4 x 4 cells) random level, 0 to 6. */
const GRAIN_TABLE = (() => {
  const t = new Uint8Array(256 * 256)
  const h = (x: number, y: number, k: number): number => {
    let v = Math.imul(x, 0x27d4eb2d) ^ Math.imul(y, 0x165667b1) ^ Math.imul(k, 0x9e3779b1)
    v = Math.imul(v ^ (v >>> 15), 0x2c1b3c6d)
    v = Math.imul(v ^ (v >>> 13), 0x297a2d39)
    return (v ^ (v >>> 16)) >>> 30
  }
  for (let y = 0; y < 256; y++) for (let x = 0; x < 256; x++) t[y * 256 + x] = h(x, y, 1) + h(x >> 2, y >> 2, 2)
  return t
})()

/** Inverse slope dx/dy of the screen edge a -> b (0 for a horizontal edge). */
function slope(a: number, b: number): number {
  const dy = sys[b] - sys[a]
  return dy > 1e-12 ? (sxs[b] - sxs[a]) / dy : 0
}

/**
 * Scan conversion of the convex polygon (sxs, sys, izs)[0..m): one span per row, whatever the number of
 * vertices. 1/z is affine in screen space: iz = oz + A (x - ox) + B (y - oy).
 */
function poly(m: number): void {
  let A = 0, B = 0, found = false
  for (let k = 1; k + 1 < m; k++) {
    const x1 = sxs[k] - sxs[0], y1 = sys[k] - sys[0], z1 = izs[k] - izs[0]
    const x2 = sxs[k + 1] - sxs[0], y2 = sys[k + 1] - sys[0], z2 = izs[k + 1] - izs[0]
    const det = x1 * y2 - x2 * y1
    if (det > 1e-9 || det < -1e-9) {
      A = (z1 * y2 - z2 * y1) / det
      B = (x1 * z2 - x2 * z1) / det
      found = true
      break
    }
  }
  if (!found) return
  const ox = sxs[0], oy = sys[0], oz = izs[0]
  let top = 0, bot = 0
  for (let i = 1; i < m; i++) {
    if (sys[i] < sys[top]) top = i
    if (sys[i] > sys[bot]) bot = i
  }
  const ys = Math.max(0, Math.ceil(sys[top] - 0.5))
  const ye = Math.min(H - 1, Math.ceil(sys[bot] - 0.5) - 1)
  if (ys > ye) return
  // Two chains from the top vertex to the bottom one: forward (l) and backward (r).
  let la = top, lb = top + 1 === m ? 0 : top + 1
  let ra = top, rb = top === 0 ? m - 1 : top - 1
  let lk = slope(la, lb)
  let rk = slope(ra, rb)
  const w = W, mode = MODE, id = ID
  for (let y = ys; y <= ye; y++) {
    const yc = y + 0.5
    while (sys[lb] < yc && lb !== bot) { la = lb; lb = lb + 1 === m ? 0 : lb + 1; lk = slope(la, lb) }
    while (sys[rb] < yc && rb !== bot) { ra = rb; rb = rb === 0 ? m - 1 : rb - 1; rk = slope(ra, rb) }
    const xa = sxs[la] + (yc - sys[la]) * lk
    const xb = sxs[ra] + (yc - sys[ra]) * rk
    const xl = xa < xb ? xa : xb, xr = xa < xb ? xb : xa
    const xs = Math.max(0, Math.ceil(xl - 0.5))
    const xe = Math.min(w - 1, Math.ceil(xr - 0.5) - 1)
    if (xs > xe) continue
    // Distant scenery: skip a row that nearer surfaces already cover completely.
    if (mode === M_FAR && ROWMIN[y] > FAR_MAX_IZ) continue
    const iz = oz + A * (xs + 0.5 - ox) + B * (yc - oy)
    const start = y * w + xs, end = y * w + xe
    if (mode === M_FLAT || mode === M_FAR) spanFlat(start, end, iz, A, id)
    else if (mode === M_TEX) spanTex(start, end, iz, A, id, xs, yc)
    else if (mode === M_VEIL) spanVeil(start, end, iz, A)
    else spanDecal(start, end, yc, mode)
    if (id !== 0 && mode <= M_TEX) {
      if (xs < IDBOX[1]) IDBOX[1] = xs
      if (xe > IDBOX[3]) IDBOX[3] = xe
      if (y < IDBOX[2]) IDBOX[2] = y
      if (y > IDBOX[4]) IDBOX[4] = y
    }
  }
}

function spanFlat(start: number, end: number, iz: number, A: number, id: number): void {
  const px = PX, zb = ZB, idb = IDB, color = COLOR
  for (let i = start; i <= end; i++, iz += A) {
    if (iz > zb[i]) { zb[i] = iz; px[i] = color; idb[i] = id }
  }
}

/**
 * Textured span. The ray through the pixel center meets the plane z = TEXH; along a row (no roll) the hit point
 * moves linearly with x, so the world position needs no division per pixel. The grain level comes from a table
 * indexed by the world cell.
 */
function spanTex(start: number, end: number, iz: number, A: number, id: number, xs: number, yc: number): void {
  const px = PX, zb = ZB, idb = IDB, pal = PAL, table = GRAIN_TABLE, inv = INV1
  const dyc = (VCY - yc) / VF
  const t = (TEXH - VPZ) / (VUZ * dyc + VFZ)
  const kx = (xs + 0.5 - VCX) / VF
  let u = (VPX + t * (VRX * kx + VUX * dyc + VFX)) * inv
  let v = (VPY + t * (VRY * kx + VUY * dyc + VFY)) * inv
  const du = ((t * VRX) / VF) * inv, dv = ((t * VRY) / VF) * inv
  for (let i = start; i <= end; i++, iz += A, u += du, v += dv) {
    if (iz > zb[i]) {
      zb[i] = iz
      idb[i] = id
      px[i] = pal[table[((Math.floor(v) & 255) << 8) | (Math.floor(u) & 255)]]
    }
  }
}

function spanVeil(start: number, end: number, iz: number, A: number): void {
  const px = PX, zb = ZB, al = AL, cr = AR, cg = AG, cb = AB
  for (let i = start; i <= end; i++, iz += A) {
    if (iz > zb[i]) {
      const p = px[i]
      const r = p & 255, g = (p >>> 8) & 255, b = (p >>> 16) & 255
      px[i] = (0xff000000 | ((b + (((cb - b) * al) >> 8)) << 16) | ((g + (((cg - g) * al) >> 8)) << 8) | (r + (((cr - r) * al) >> 8))) >>> 0
    }
  }
}

/**
 * Decal span: changes the pixels whose visible surface is within DECAL_TOL_M of the decal plane. Along a row the
 * ray meets the plane z = DZ +- tol at a fixed depth, so the test is a 1/z band with no division per pixel.
 */
function spanDecal(start: number, end: number, yc: number, mode: number): void {
  // Height change of the ray per unit of depth along this row.
  const dzr = VUZ * ((VCY - yc) / VF) + VFZ
  const a = DZ + DECAL_TOL_M - VPZ, b = DZ - DECAL_TOL_M - VPZ
  // The camera must be clearly above (or below) the band and the ray must go toward it.
  if (a * b <= 0 || dzr === 0) return
  const i1 = dzr / a, i2 = dzr / b
  if (i1 <= 0 || i2 <= 0) return
  const lo = i1 < i2 ? i1 : i2, hi = i1 < i2 ? i2 : i1
  const px = PX, zb = ZB, st = ST, stamp = STAMP, useStamp = USE_STAMP
  const kr = KR, kg = KG, kb = KB, ar = AR, ag = AG, ab = AB, light = mode !== M_DECAL
  for (let i = start; i <= end; i++) {
    const z = zb[i]
    if (z < lo || z > hi) continue
    if (useStamp) {
      if (st[i] === stamp) continue
      st[i] = stamp
    }
    const p = px[i]
    let r = p & 255, g = (p >>> 8) & 255, bl = (p >>> 16) & 255
    if (light) {
      r += ar; g += ag; bl += ab
      if (r > 255) r = 255
      if (g > 255) g = 255
      if (bl > 255) bl = 255
    } else {
      r = (r * kr) >> 8; g = (g * kg) >> 8; bl = (bl * kb) >> 8
      if (r > 255) r = 255
      if (g > 255) g = 255
      if (bl > 255) bl = 255
    }
    px[i] = (0xff000000 | (bl << 16) | (g << 8) | r) >>> 0
  }
}

const clamp255 = (v: number): number => (v > 255 ? 255 : v < 0 ? 0 : v)

function drawFace(faces: FaceList, f: number, v: CameraView): void {
  const vs = faces.verts, ns = faces.normals
  const o = f * 12
  const nx = ns[f * 3], ny = ns[f * 3 + 1], nz = ns[f * 3 + 2]
  // Back face: the camera is behind the plane of the face.
  if (nx * (vs[o] - v.px) + ny * (vs[o + 1] - v.py) + nz * (vs[o + 2] - v.pz) >= 0) return
  let behind = 0, mx = 0, my = 0, mz = 0
  for (let i = 0; i < 4; i++) {
    const dx = vs[o + i * 3] - v.px, dy = vs[o + i * 3 + 1] - v.py, dz = vs[o + i * 3 + 2] - v.pz
    cxs[i] = dx * v.rx + dy * v.ry + dz * v.rz
    cys[i] = dx * v.ux + dy * v.uy + dz * v.uz
    czs[i] = dx * v.fx + dy * v.fy + dz * v.fz
    if (czs[i] < NEAR_PLANE) behind++
    mx += dx; my += dy; mz += dz
  }
  if (behind === 4) return
  let m = 4
  if (behind > 0) {
    // Sutherland-Hodgman against the near plane. A quad gives at most 5 vertices.
    m = 0
    for (let i = 0; i < 4; i++) {
      const j = (i + 1) & 3
      const ai = czs[i] >= NEAR_PLANE, aj = czs[j] >= NEAR_PLANE
      if (ai) { tx[m] = cxs[i]; ty[m] = cys[i]; tz[m] = czs[i]; m++ }
      if (ai !== aj) {
        const k = (NEAR_PLANE - czs[i]) / (czs[j] - czs[i])
        tx[m] = cxs[i] + k * (cxs[j] - cxs[i]); ty[m] = cys[i] + k * (cys[j] - cys[i]); tz[m] = NEAR_PLANE; m++
      }
    }
    for (let i = 0; i < m; i++) { cxs[i] = tx[i]; cys[i] = ty[i]; czs[i] = tz[i] }
  }
  let minx = Infinity, maxx = -Infinity, miny = Infinity, maxy = -Infinity
  const F = v.focal, cx = v.cx, cy = v.cy
  for (let i = 0; i < m; i++) {
    const iz = 1 / czs[i]
    izs[i] = iz
    const x = cx + F * cxs[i] * iz, y = cy - F * cys[i] * iz
    sxs[i] = x; sys[i] = y
    if (x < minx) minx = x
    if (x > maxx) maxx = x
    if (y < miny) miny = y
    if (y > maxy) maxy = y
  }
  if (maxx < 0 || minx >= W || maxy < 0 || miny >= H) return
  const flags = faces.flags[f]
  // Fog by the distance to the face center: it does not change when the camera pans or tilts.
  const dist = Math.sqrt(mx * mx + my * my + mz * mz) / 4
  const fog = 1 - Math.exp(-(flags & FACE_FAR ? dist * FAR_FOG : dist) * INV_VIS)
  const keep = 1 - fog
  const lit = faces.lit
  const k3 = f * 3
  ID = faces.ids[f]
  if (flags & FACE_DECAL) {
    // The decal plane is the face plane (decals are horizontal).
    DZ = vs[o + 2]
    const a = faces.alpha[f] * keep
    if (flags & FACE_EMISSIVE) {
      MODE = M_LIGHT
      AR = Math.round(faces.colors[k3] * a); AG = Math.round(faces.colors[k3 + 1] * a); AB = Math.round(faces.colors[k3 + 2] * a)
      USE_STAMP = false
    } else {
      MODE = M_DECAL
      const sr = flags & FACE_SHADOW ? SHADOW_R : faces.colors[k3] * (256 / 255)
      const sg = flags & FACE_SHADOW ? SHADOW_G : faces.colors[k3 + 1] * (256 / 255)
      const sb = flags & FACE_SHADOW ? SHADOW_B : faces.colors[k3 + 2] * (256 / 255)
      KR = Math.round(256 + (sr - 256) * a); KG = Math.round(256 + (sg - 256) * a); KB = Math.round(256 + (sb - 256) * a)
      USE_STAMP = true
    }
  } else if (flags & FACE_TRANSLUCENT) {
    MODE = M_VEIL
    AR = clamp255(lit[k3] * keep + FOG_R * fog) | 0
    AG = clamp255(lit[k3 + 1] * keep + FOG_G * fog) | 0
    AB = clamp255(lit[k3 + 2] * keep + FOG_B * fog) | 0
    AL = Math.round(faces.alpha[f] * 256 * (0.35 + 0.65 * keep))
  } else {
    const r = lit[k3] * keep + FOG_R * fog, g = lit[k3 + 1] * keep + FOG_G * fog, b = lit[k3 + 2] * keep + FOG_B * fog
    MODE = M_FLAT
    COLOR = packRgb(clamp255(r), clamp255(g), clamp255(b))
    if (flags & FACE_FAR) {
      MODE = M_FAR
      let maxIz = 0
      for (let i = 0; i < m; i++) if (izs[i] > maxIz) maxIz = izs[i]
      FAR_MAX_IZ = maxIz
      coverRows(Math.floor(miny), Math.ceil(maxy))
    }
    const tex = faces.tex[f]
    if (tex !== 0 && GRAIN_ON && nz > 0.995) {
      const gr = GRAIN[tex]
      // The distance from the camera to the face does not change with pan or tilt, so a ground point keeps its
      // color while the camera moves. Only a zoom (or a camera move) changes the level of a face.
      const d = Math.max(1, dist)
      let cell = gr[0]
      while ((F * cell) / d < GRAIN_TARGET_PX && cell <= GRAIN_MAX_CELL_M) cell *= 2
      if (cell <= GRAIN_MAX_CELL_M) {
        MODE = M_TEX
        TEXH = vs[o + 2]
        INV1 = 1 / cell
        // Fade the grain out over the last level: no hard edge between textured and flat faces.
        const fade = Math.min(1, ((GRAIN_MAX_CELL_M - cell) / GRAIN_MAX_CELL_M) * 2.5 + 0.2)
        const amp = (gr[1] * keep * fade) / 3
        for (let k = 0; k < 7; k++) {
          const s = amp * (k - 3)
          PAL[k] = packRgb(clamp255(r + lit[k3] * s), clamp255(g + lit[k3 + 1] * s), clamp255(b + lit[k3 + 2] * s))
        }
      }
    }
  }
  poly(m)
}

/**
 * Computes the lit color of faces [from, to): sky light (more on faces that look up) + sun (Lambert) + light
 * towers, per face. `towers` holds x, y, z per lamp. Emissive faces use their base color times the lamp glow.
 */
export function lightFaces(faces: FaceList, look: LookParams, towers: Float64Array, from = 0, to = faces.count): void {
  const { verts: vs, normals: ns, colors: cs, lit, flags } = faces
  const [sx, sy, sz] = look.sun
  const [str, stg, stb] = look.sunTint
  const [kr, kg, kb] = look.skyTint
  const nTowers = look.towerLight > 0 ? towers.length / 3 : 0
  const r2 = TOWER_RANGE_M * TOWER_RANGE_M
  for (let f = from; f < to; f++) {
    const k = f * 3
    if (flags[f] & FACE_EMISSIVE) {
      lit[k] = Math.min(255, cs[k] * look.lampGlow)
      lit[k + 1] = Math.min(255, cs[k + 1] * look.lampGlow)
      lit[k + 2] = Math.min(255, cs[k + 2] * look.lampGlow)
      continue
    }
    const nx = ns[k], ny = ns[k + 1], nz = ns[k + 2]
    const amb = look.ambient * (0.78 + 0.22 * nz)
    const sun = look.diffuse * Math.max(0, nx * sx + ny * sy + nz * sz)
    let t = 0
    if (nTowers > 0) {
      const o = f * 12
      const mx = (vs[o] + vs[o + 3] + vs[o + 6] + vs[o + 9]) / 4
      const my = (vs[o + 1] + vs[o + 4] + vs[o + 7] + vs[o + 10]) / 4
      const mz = (vs[o + 2] + vs[o + 5] + vs[o + 8] + vs[o + 11]) / 4
      for (let i = 0; i < nTowers; i++) {
        const dx = towers[i * 3] - mx, dy = towers[i * 3 + 1] - my, dz = towers[i * 3 + 2] - mz
        const d2 = dx * dx + dy * dy + dz * dz
        const d = Math.sqrt(d2) || 1
        const lambert = Math.max(0, (nx * dx + ny * dy + nz * dz) / d)
        // Squared falloff: a pool of light around the tower and almost dark beyond it.
        const k = r2 / (r2 + d2)
        t += k * k * (0.25 + 0.75 * lambert)
      }
      t *= look.towerLight
    }
    // Soft limit of the light near a lamp: the color keeps its hue instead of clipping to yellow-white.
    const tl = t / (1 + 0.45 * t)
    lit[k] = Math.min(255, cs[k] * (amb * kr + sun * str + tl * TOWER_TINT[0]))
    lit[k + 1] = Math.min(255, cs[k + 1] * (amb * kg + sun * stg + tl * TOWER_TINT[1]))
    lit[k + 2] = Math.min(255, cs[k + 2] * (amb * kb + sun * stb + tl * TOWER_TINT[2]))
  }
}

/** Fills the color buffer with the sky (gradient and sun glow) above the horizon and far ground below it; clears depth and ids. */
export function clearTarget(target: RenderTarget, view: CameraView, look: LookParams): void {
  const { width, height, px } = target
  target.zbuf.fill(0)
  // Ids are non-zero only inside the box of the last frame.
  const box = target.idBox
  if (box[0] === 1) {
    if (box[1] <= box[3]) for (let y = box[2]; y <= box[4]; y++) target.ids.fill(0, y * width + box[1], y * width + box[3] + 1)
  } else {
    target.ids.fill(0)
  }
  box[0] = 1; box[1] = width; box[2] = height; box[3] = -1; box[4] = -1
  const hy = view.horizonY
  const top = look.skyTop, hor = look.skyHorizon, far = look.groundFar
  const ground = packRgb(far[0], far[1], far[2])
  for (let y = 0; y < height; y++) {
    let color = ground
    if (y + 0.5 < hy) {
      // Deep blue high up, pale near the horizon: the curve keeps the pale band thin.
      const k = Math.max(0, Math.min(1, (hy - y - 0.5) / (height * 0.8)))
      const c = Math.sqrt(k)
      color = packRgb(hor[0] + (top[0] - hor[0]) * c, hor[1] + (top[1] - hor[1]) * c, hor[2] + (top[2] - hor[2]) * c)
    }
    px.fill(color, y * width, (y + 1) * width)
  }
  paintSun(target, view, look)
}

/** Sun disc and glow on the sky rows. Only the box around the sun is touched. */
function paintSun(target: RenderTarget, view: CameraView, look: LookParams): void {
  if (look.sunGlowStrength <= 0) return
  const [sx, sy, sz] = look.sun
  const fz = sx * view.fx + sy * view.fy + sz * view.fz
  if (fz < 0.05) return
  const scx = view.cx + (view.focal * (sx * view.rx + sy * view.ry + sz * view.rz)) / fz
  const scy = view.cy - (view.focal * (sx * view.ux + sy * view.uy + sz * view.uz)) / fz
  const F = view.focal
  const radius = F * 0.32
  const x0 = Math.max(0, Math.floor(scx - radius)), x1 = Math.min(target.width - 1, Math.ceil(scx + radius))
  const y0 = Math.max(0, Math.floor(scy - radius)), y1 = Math.min(target.height - 1, Math.ceil(Math.min(scy + radius, view.horizonY)))
  if (x0 > x1 || y0 > y1) return
  const px = target.px, w = target.width
  const [gr, gg, gb] = look.sunGlow
  const S = look.sunGlowStrength
  const edge = 0.7 / (1 + 0.1024 * 900) + 0.3 / (1 + 0.1024 * 30)
  const disc2 = 0.0075 * 0.0075
  const invF2 = 1 / (F * F)
  for (let y = y0; y <= y1; y++) {
    const dy = y + 0.5 - scy
    for (let x = x0, i = y * w + x0; x <= x1; x++, i++) {
      const dx = x + 0.5 - scx
      const d2 = (dx * dx + dy * dy) * invF2
      let g = S * (0.7 / (1 + d2 * 900) + 0.3 / (1 + d2 * 30) - edge)
      if (g <= 0.004) continue
      if (d2 < disc2) g = 4
      const p = px[i]
      const r = (p & 255) + gr * g, gg2 = ((p >>> 8) & 255) + gg * g, b = ((p >>> 16) & 255) + gb * g
      px[i] = packRgb(r > 255 ? 255 : r, gg2 > 255 ? 255 : gg2, b > 255 ? 255 : b)
    }
  }
}

function setFrameFog(look: LookParams, view: CameraView, fogColor: readonly number[], visibilityM: number): void {
  INV_VIS = 1 / Math.max(1, visibilityM)
  FAR_FOG = look.farFog
  // Backlight: looking into the sun adds haze of the sun color.
  const [sx, sy, sz] = look.sun
  const toward = Math.max(0, sx * view.fx + sy * view.fy + sz * view.fz)
  const g = look.glare * toward * toward * toward
  FOG_R = fogColor[0] + (look.sunGlow[0] - fogColor[0]) * Math.min(1, g * 1.5)
  FOG_G = fogColor[1] + (look.sunGlow[1] - fogColor[1]) * Math.min(1, g * 1.5)
  FOG_B = fogColor[2] + (look.sunGlow[2] - fogColor[2]) * Math.min(1, g * 1.5)
  INV_VIS *= 1 + g * 3
  SHADOW_R = look.shadow[0] * 256; SHADOW_G = look.shadow[1] * 256; SHADOW_B = look.shadow[2] * 256
  GRAIN_ON = look.grain
}

/**
 * Draws the faces of `faces` whose `lit` colors are ready. Nearer faces win; draw order does not matter for
 * opaque faces. Groups whose bounding sphere is out of the view are skipped.
 */
export function rasterizeFaces(target: RenderTarget, view: CameraView, faces: FaceList, fogColor: readonly number[], visibilityM: number, look: LookParams = LOOKS.day): void {
  bindTarget(target)
  bindView(view)
  setFrameFog(look, view, fogColor, visibilityM)
  // Each call is one decal batch.
  nextStamp()
  drawList(faces, view)
}

/** True when the bounding sphere of group k of `faces` may be in the view. Fills VIS_KEY with its nearest distance. */
let VIS_KEY = 0
function groupVisible(faces: FaceList, k: number, view: CameraView, tanH: number, tanV: number, nH: number, nV: number): boolean {
  const s = faces.spheres
  const dx = s[k * 4] - view.px, dy = s[k * 4 + 1] - view.py, dz = s[k * 4 + 2] - view.pz, r = s[k * 4 + 3]
  const z = dx * view.fx + dy * view.fy + dz * view.fz
  if (z < NEAR_PLANE - r) return false
  const x = dx * view.rx + dy * view.ry + dz * view.rz
  const y = dx * view.ux + dy * view.uy + dz * view.uz
  if (x - z * tanH > r * nH || -x - z * tanH > r * nH || y - z * tanV > r * nV || -y - z * tanV > r * nV) return false
  VIS_KEY = Math.max(0, Math.sqrt(dx * dx + dy * dy + dz * dz) - r)
  return true
}

function drawList(faces: FaceList, view: CameraView): void {
  if (faces.groupCount === 0) {
    for (let f = 0, n = faces.count; f < n; f++) drawFace(faces, f, view)
    return
  }
  const tanH = W / 2 / view.focal, tanV = H / 2 / view.focal
  const nH = Math.sqrt(1 + tanH * tanH), nV = Math.sqrt(1 + tanV * tanV)
  const g = faces.groups
  for (let k = 0; k < faces.groupCount; k++) {
    if (!groupVisible(faces, k, view, tanH, tanV, nH, nV)) continue
    for (let f = g[k * 2], e = g[k * 2 + 1]; f < e; f++) drawFace(faces, f, view)
  }
}

const MAX_SORTED_GROUPS = 4096
let ORDER = new Float64Array(1024)

/**
 * Draws the opaque lists front to back by group: a far surface hidden by a nearer one is rejected by the depth
 * test instead of being shaded and then overwritten. Lists without groups, or with too many, are drawn in order.
 */
function drawOpaque(lists: readonly FaceList[], view: CameraView): void {
  if (lists.some(l => l.groupCount === 0 || l.groupCount >= MAX_SORTED_GROUPS)) {
    for (const l of lists) drawList(l, view)
    return
  }
  const tanH = W / 2 / view.focal, tanV = H / 2 / view.focal
  const nH = Math.sqrt(1 + tanH * tanH), nV = Math.sqrt(1 + tanV * tanV)
  let total = 0
  for (const l of lists) total += l.groupCount
  if (ORDER.length < total) ORDER = new Float64Array(total * 2)
  let n = 0
  for (let li = 0; li < lists.length; li++) {
    const l = lists[li]
    for (let k = 0; k < l.groupCount; k++) {
      if (!groupVisible(l, k, view, tanH, tanV, nH, nV)) continue
      // Key: distance in 1/16 m, then the list and the group (exact integers in a double).
      ORDER[n++] = Math.floor(VIS_KEY * 16) * (MAX_SORTED_GROUPS * 8) + li * MAX_SORTED_GROUPS + k
    }
  }
  const order = ORDER.subarray(0, n)
  order.sort()
  for (let i = 0; i < n; i++) {
    const ref = order[i] % (MAX_SORTED_GROUPS * 8)
    const l = lists[Math.floor(ref / MAX_SORTED_GROUPS)]
    const k = ref % MAX_SORTED_GROUPS
    for (let f = l.groups[k * 2], e = l.groups[k * 2 + 1]; f < e; f++) drawFace(l, f, view)
  }
}

/** Halo around lamps: additive glow, hidden when the lamp is behind something. */
function drawHalos(target: RenderTarget, view: CameraView, points: Float64Array, count: number, strength: number): void {
  if (strength <= 0) return
  const { px, zbuf, width, height } = target
  for (let k = 0; k < count; k++) {
    const o = k * 7
    const dx = points[o] - view.px, dy = points[o + 1] - view.py, dz = points[o + 2] - view.pz
    const depth = dx * view.fx + dy * view.fy + dz * view.fz
    if (depth < 1) continue
    const sx = view.cx + (view.focal * (dx * view.rx + dy * view.ry + dz * view.rz)) / depth
    const sy = view.cy - (view.focal * (dx * view.ux + dy * view.uy + dz * view.uz)) / depth
    const r = Math.min(70, (view.focal * points[o + 3]) / depth)
    if (r < 1.5 || sx < -r || sy < -r || sx > width + r || sy > height + r) continue
    const cxp = Math.floor(sx), cyp = Math.floor(sy)
    if (cxp >= 0 && cyp >= 0 && cxp < width && cyp < height && zbuf[cyp * width + cxp] > (1 / depth) * 1.03) continue
    const cr = points[o + 4] * strength, cg = points[o + 5] * strength, cb = points[o + 6] * strength
    const x0 = Math.max(0, Math.floor(sx - r)), x1 = Math.min(width - 1, Math.ceil(sx + r))
    const y0 = Math.max(0, Math.floor(sy - r)), y1 = Math.min(height - 1, Math.ceil(sy + r))
    const inv = 1 / (r * r)
    for (let y = y0; y <= y1; y++) {
      const ey = y + 0.5 - sy
      for (let x = x0, i = y * width + x0; x <= x1; x++, i++) {
        const ex = x + 0.5 - sx
        const d = 1 - (ex * ex + ey * ey) * inv
        if (d <= 0) continue
        const a = d * d
        const p = px[i]
        const nr = (p & 255) + cr * a, ng = ((p >>> 8) & 255) + cg * a, nb = ((p >>> 16) & 255) + cb * a
        px[i] = packRgb(nr > 255 ? 255 : nr, ng > 255 ? 255 : ng, nb > 255 ? 255 : nb)
      }
    }
  }
}

interface SceneCache {
  readonly scene: StaticScene
  litLook: LookName | null
  readonly staticDecals: FaceList
  readonly dynamic: DynamicScene
  dynamicRevision: number
  dynamicLook: LookName | null
}

const caches = new WeakMap<World, SceneCache>()
const OPAQUE: FaceList[] = [createFaceList(1), createFaceList(1)]

function sceneFor(world: World): SceneCache {
  let cache = caches.get(world)
  if (!cache) {
    cache = {
      scene: buildStaticScene(world), litLook: null, staticDecals: createFaceList(256),
      dynamic: createDynamicScene(), dynamicRevision: -1, dynamicLook: null,
    }
    caches.set(world, cache)
  }
  const lookName = world.look.name
  const look = LOOKS[lookName]
  if (cache.litLook !== lookName) {
    lightFaces(cache.scene.faces, look, cache.scene.towers)
    buildStaticDecals(world, cache.scene, look, cache.staticDecals)
    cache.litLook = lookName
  }
  if (cache.dynamicRevision !== world.revision || cache.dynamicLook !== lookName) {
    const d = cache.dynamic
    buildDynamicScene(world, cache.scene, look, d)
    lightFaces(d.faces, look, cache.scene.towers)
    lightFaces(d.veils, look, cache.scene.towers)
    cache.dynamicRevision = world.revision
    cache.dynamicLook = lookName
  }
  return cache
}

/** Faces of the static scene and of the actors (for measurements and tests). */
export function sceneFaceCounts(world: World): { static: number, dynamic: number, decals: number, veils: number } {
  const c = sceneFor(world)
  return { static: c.scene.faces.count, dynamic: c.dynamic.faces.count, decals: c.dynamic.decals.count + c.staticDecals.count, veils: c.dynamic.veils.count }
}

export interface RenderOptions {
  /** Draw the camera label, the simulated time and the word SIMULADO. Default true. */
  osd?: boolean
}

/**
 * Renders the view of a world camera into `target`: color, depth and actor ids.
 * Static geometry is built once per world; actor geometry once per world revision.
 */
export function renderCamera(world: World, cameraId: string, target: RenderTarget, options: RenderOptions = {}): void {
  const cam = world.getCamera(cameraId)
  if (!cam) throw new RangeError('camera not found')
  renderPose(world, cam, cam.label, target, options)
}

/**
 * Renders the world from any pose (for example a free view that is not a world camera). `label` is the text
 * of the OSD. It uses the same scene cache and code path as `renderCamera`.
 */
export function renderPose(world: World, pose: CameraPose, label: string, target: RenderTarget, options: RenderOptions = {}): void {
  if (pose.projection === 'panorama') {
    renderPanorama(world, pose, label, target, options)
    return
  }
  renderView(world, cameraView(pose, target.width, target.height), label, target, options)
}

/** Scratch targets of the halves of a panorama, by size. */
const halfTargets = new Map<string, RenderTarget>()
function halfTarget(width: number, height: number): RenderTarget {
  const key = `${width}x${height}`
  let t = halfTargets.get(key)
  if (t === undefined) {
    if (halfTargets.size >= 8) halfTargets.clear()
    t = createRenderTarget(width, height)
    halfTargets.set(key, t)
  }
  return t
}

/**
 * Panorama: each half is a normal pinhole render into a scratch target; its rows are copied into its columns of
 * `target`. The id buffer is copied too, so annotations work. A person on the seam has the same id on both
 * sides of it, so `annotate` returns one wide box (rows are scanned across the seam).
 */
function renderPanorama(world: World, pose: CameraPose, label: string, target: RenderTarget, options: RenderOptions): void {
  const { width, height } = target
  const box = target.idBox
  box[0] = 1; box[1] = width; box[2] = height; box[3] = -1; box[4] = -1
  for (const half of panoramaViews(pose, width, height)) {
    const part = halfTarget(half.width, height)
    renderView(world, half.view, label, part, { osd: false })
    for (let y = 0; y < height; y++) {
      const s = y * half.width, d = y * width + half.x0
      target.px.set(part.px.subarray(s, s + half.width), d)
      target.ids.set(part.ids.subarray(s, s + half.width), d)
      target.zbuf.set(part.zbuf.subarray(s, s + half.width), d)
    }
    const b = part.idBox
    if (b[0] === 1 && b[1] <= b[3]) {
      box[1] = Math.min(box[1], b[1] + half.x0); box[3] = Math.max(box[3], b[3] + half.x0)
      box[2] = Math.min(box[2], b[2]); box[4] = Math.max(box[4], b[4])
    }
  }
  if (options.osd ?? true) drawOsd(target, label, formatOsdTime(world.clock, world.timeSec))
}

function renderView(world: World, view: CameraView, label: string, target: RenderTarget, options: RenderOptions): void {
  const cache = sceneFor(world)
  const look = LOOKS[world.look.name]
  clearTarget(target, view, look)
  bindTarget(target)
  bindView(view)
  setFrameFog(look, view, look.fog, world.look.visibilityM)
  OPAQUE[0] = cache.scene.faces
  OPAQUE[1] = cache.dynamic.faces
  drawOpaque(OPAQUE, view)
  // Shadows of the props and of the actors share one stamp: a pixel in two shadows darkens once.
  nextStamp()
  drawList(cache.staticDecals, view)
  drawList(cache.dynamic.decals, view)
  nextStamp()
  drawList(cache.dynamic.marks, view)
  drawList(cache.dynamic.veils, view)
  drawHalos(target, view, cache.scene.halos, cache.scene.haloCount, look.halo)
  drawHalos(target, view, cache.dynamic.halos, cache.dynamic.haloCount, look.halo)
  if (options.osd ?? true) drawOsd(target, label, formatOsdTime(world.clock, world.timeSec))
}

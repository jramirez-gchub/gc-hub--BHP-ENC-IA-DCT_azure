/**
 * Software z-buffer rasterizer. Scanline triangles, 1/z depth, flat color per face with sun, ambient,
 * light towers and distance fog. Writes color, depth and actor id per pixel. No allocation per face.
 */
import type { LookName } from '../scenario/schema.ts'
import type { World } from '../world/world.ts'
import { formatOsdTime } from '../world/clock.ts'
import { cameraView, NEAR_PLANE } from './camera.ts'
import type { CameraPose, CameraView } from './camera.ts'
import { LOOKS, TOWER_RANGE_M, TOWER_TINT } from './looks.ts'
import type { LookParams } from './looks.ts'
import { buildDynamicFaces, buildStaticScene } from './models.ts'
import type { StaticScene } from './models.ts'
import { drawOsd } from './osd.ts'
import { createFaceList, FACE_EMISSIVE } from './shapes.ts'
import type { FaceList } from './shapes.ts'
import { packRgb } from './target.ts'
import type { RenderTarget } from './target.ts'

// Current target, set by `rasterizeFaces`. Module state keeps the inner loops free of property lookups.
let W = 0
let H = 0
let PX: Uint32Array = new Uint32Array(0)
let ZB: Float32Array = new Float32Array(0)
let IDB: Uint16Array = new Uint16Array(0)

const cxs = new Float64Array(8), cys = new Float64Array(8), czs = new Float64Array(8)
const sxs = new Float64Array(8), sys = new Float64Array(8), izs = new Float64Array(8)
const tx = new Float64Array(8), ty = new Float64Array(8), tz = new Float64Array(8)

function tri(
  x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, x2: number, y2: number, z2: number,
  color: number, id: number,
): void {
  const det = (x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0)
  if (det > -1e-9 && det < 1e-9) return
  // 1/z is affine in screen space: iz = oz + A (x - ox) + B (y - oy).
  const A = ((z1 - z0) * (y2 - y0) - (z2 - z0) * (y1 - y0)) / det
  const B = ((x1 - x0) * (z2 - z0) - (x2 - x0) * (z1 - z0)) / det
  const ox = x0, oy = y0, oz = z0
  let t0: number
  if (y0 > y1) { t0 = x0; x0 = x1; x1 = t0; t0 = y0; y0 = y1; y1 = t0 }
  if (y1 > y2) { t0 = x1; x1 = x2; x2 = t0; t0 = y1; y1 = y2; y2 = t0 }
  if (y0 > y1) { t0 = x0; x0 = x1; x1 = t0; t0 = y0; y0 = y1; y1 = t0 }
  const ys = Math.max(0, Math.ceil(y0 - 0.5))
  const ye = Math.min(H - 1, Math.ceil(y2 - 0.5) - 1)
  const dLong = y2 - y0 > 1e-9 ? (x2 - x0) / (y2 - y0) : 0
  const dTop = y1 - y0 > 1e-9 ? (x1 - x0) / (y1 - y0) : 0
  const dBot = y2 - y1 > 1e-9 ? (x2 - x1) / (y2 - y1) : 0
  const px = PX, zb = ZB, idb = IDB, w = W
  for (let y = ys; y <= ye; y++) {
    const yc = y + 0.5
    const xa = x0 + (yc - y0) * dLong
    const xb = yc < y1 ? x0 + (yc - y0) * dTop : x1 + (yc - y1) * dBot
    const xl = xa < xb ? xa : xb, xr = xa < xb ? xb : xa
    const xs = Math.max(0, Math.ceil(xl - 0.5))
    const xe = Math.min(w - 1, Math.ceil(xr - 0.5) - 1)
    if (xs > xe) continue
    let iz = oz + A * (xs + 0.5 - ox) + B * (yc - oy)
    for (let i = y * w + xs, end = y * w + xe; i <= end; i++, iz += A) {
      if (iz > zb[i]) { zb[i] = iz; px[i] = color; idb[i] = id }
    }
  }
}

function drawFace(faces: FaceList, f: number, v: CameraView, fogColor: readonly number[], invVis: number): void {
  const vs = faces.verts, ns = faces.normals
  const o = f * 12
  const nx = ns[f * 3], ny = ns[f * 3 + 1], nz = ns[f * 3 + 2]
  // Back face: the camera is behind the plane of the face.
  if (nx * (vs[o] - v.px) + ny * (vs[o + 1] - v.py) + nz * (vs[o + 2] - v.pz) >= 0) return
  let behind = 0, zsum = 0
  for (let i = 0; i < 4; i++) {
    const dx = vs[o + i * 3] - v.px, dy = vs[o + i * 3 + 1] - v.py, dz = vs[o + i * 3 + 2] - v.pz
    cxs[i] = dx * v.rx + dy * v.ry + dz * v.rz
    cys[i] = dx * v.ux + dy * v.uy + dz * v.uz
    czs[i] = dx * v.fx + dy * v.fy + dz * v.fz
    if (czs[i] < NEAR_PLANE) behind++
    zsum += czs[i]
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
  const fog = 1 - Math.exp(-Math.max(0, zsum / 4) * invVis)
  const keep = 1 - fog
  const lit = faces.lit
  const color = packRgb(
    Math.min(255, lit[f * 3] * keep + fogColor[0] * fog),
    Math.min(255, lit[f * 3 + 1] * keep + fogColor[1] * fog),
    Math.min(255, lit[f * 3 + 2] * keep + fogColor[2] * fog),
  )
  const id = faces.ids[f]
  for (let i = 1; i < m - 1; i++) tri(sxs[0], sys[0], izs[0], sxs[i], sys[i], izs[i], sxs[i + 1], sys[i + 1], izs[i + 1], color, id)
}

/**
 * Computes the lit color of faces [from, to): ambient + sun (Lambert) + light towers, per face.
 * `towers` holds x, y, z per lamp. Emissive faces use their base color times the look lamp glow.
 */
export function lightFaces(faces: FaceList, look: LookParams, towers: Float64Array, from = 0, to = faces.count): void {
  const { verts: vs, normals: ns, colors: cs, lit, flags } = faces
  const [sx, sy, sz] = look.sun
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
    const l = look.ambient + look.diffuse * Math.max(0, nx * sx + ny * sy + nz * sz)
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
        t += (r2 / (r2 + d2)) * (0.3 + 0.7 * lambert)
      }
      t *= look.towerLight
    }
    lit[k] = Math.min(255, cs[k] * (l + t * TOWER_TINT[0]))
    lit[k + 1] = Math.min(255, cs[k + 1] * (l + t * TOWER_TINT[1]))
    lit[k + 2] = Math.min(255, cs[k + 2] * (l + t * TOWER_TINT[2]))
  }
}

/** Fills the color buffer with sky above the horizon and far ground below it; clears depth and ids. */
export function clearTarget(target: RenderTarget, view: CameraView, look: LookParams): void {
  const { width, height, px } = target
  target.zbuf.fill(0)
  target.ids.fill(0)
  const hy = view.horizonY
  const top = look.skyTop, hor = look.skyHorizon, far = look.groundFar
  const ground = packRgb(far[0], far[1], far[2])
  for (let y = 0; y < height; y++) {
    let color = ground
    if (y + 0.5 < hy) {
      // Gradient over one image height above the horizon.
      const k = Math.max(0, Math.min(1, 1 - (hy - y - 0.5) / height))
      color = packRgb(top[0] + (hor[0] - top[0]) * k, top[1] + (hor[1] - top[1]) * k, top[2] + (hor[2] - top[2]) * k)
    }
    px.fill(color, y * width, (y + 1) * width)
  }
}

/** Draws faces [0, count) whose `lit` colors are ready. Nearer faces win; draw order does not matter. */
export function rasterizeFaces(target: RenderTarget, view: CameraView, faces: FaceList, fogColor: readonly number[], visibilityM: number): void {
  W = target.width
  H = target.height
  PX = target.px
  ZB = target.zbuf
  IDB = target.ids
  const invVis = 1 / Math.max(1, visibilityM)
  for (let f = 0, n = faces.count; f < n; f++) drawFace(faces, f, view, fogColor, invVis)
}

interface SceneCache {
  readonly scene: StaticScene
  litLook: LookName | null
  readonly dynamic: FaceList
  dynamicRevision: number
  dynamicLook: LookName | null
}

const caches = new WeakMap<World, SceneCache>()

function sceneFor(world: World): SceneCache {
  let cache = caches.get(world)
  if (!cache) {
    cache = { scene: buildStaticScene(world), litLook: null, dynamic: createFaceList(2048), dynamicRevision: -1, dynamicLook: null }
    caches.set(world, cache)
  }
  const lookName = world.look.name
  const look = LOOKS[lookName]
  if (cache.litLook !== lookName) {
    lightFaces(cache.scene.faces, look, cache.scene.towers)
    cache.litLook = lookName
  }
  if (cache.dynamicRevision !== world.revision || cache.dynamicLook !== lookName) {
    buildDynamicFaces(world, cache.dynamic)
    lightFaces(cache.dynamic, look, cache.scene.towers)
    cache.dynamicRevision = world.revision
    cache.dynamicLook = lookName
  }
  return cache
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
  const cache = sceneFor(world)
  const look = LOOKS[world.look.name]
  const view = cameraView(pose, target.width, target.height)
  clearTarget(target, view, look)
  rasterizeFaces(target, view, cache.scene.faces, look.fog, world.look.visibilityM)
  rasterizeFaces(target, view, cache.dynamic, look.fog, world.look.visibilityM)
  if (options.osd ?? true) drawOsd(target, label, formatOsdTime(world.clock, world.timeSec))
}

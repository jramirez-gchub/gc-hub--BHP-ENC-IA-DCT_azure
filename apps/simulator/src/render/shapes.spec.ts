import { describe, expect, it } from 'vitest'
import { cameraView } from './camera.ts'
import { LOOKS } from './looks.ts'
import { clearTarget, lightFaces, rasterizeFaces } from './raster.ts'
import {
  castBox, createCasters, createFaceList, FACE_DECAL, FACE_SHADOW, FACE_TRANSLUCENT, frameReset, framePitch, frameYaw,
  HEX, lbox, lfrustum, lprismX, lprismY, lprismZ, ltaper, OCT, projectCasters, pushFlat,
} from './shapes.ts'
import type { FaceList } from './shapes.ts'
import { createRenderTarget } from './target.ts'
import type { RenderTarget } from './target.ts'

const day = LOOKS.day
const WEDGE = [0, 0, 1, 0, 0, 1]

/** Every primitive, built around (0, 10, 1) in a turned and tilted frame, with id 9. */
const PRIMITIVES: Readonly<Record<string, (f: FaceList) => void>> = {
  box: f => lbox(f, 0, 0, 0, 2, 3, 1.5, [200, 50, 50], 9),
  taper: f => ltaper(f, 0, 0, -0.8, 0.8, 2.4, 3, 1, 1.4, [200, 50, 50], 9, 0, 0, 0.3),
  wedge: f => lprismX(f, -1, 1, WEDGE, 2, 1.5, -1, -0.7, [200, 50, 50], 9),
  wheel: f => lprismX(f, -0.5, 0.5, OCT, 1, 1, 0, 0, [30, 30, 30], 9),
  tank: f => lprismY(f, -1.5, 1.5, OCT, 1.2, 0.8, 0, 0, [220, 220, 220], 9),
  column: f => lprismZ(f, -1, 1, HEX, 0.8, 0.8, 0, 0, [90, 90, 90], 9, 0, 3),
  cone: f => lfrustum(f, 0, 0, -1, 1, 1.2, 0, 8, [255, 112, 22], 9, 0, 3),
  frustum: f => lfrustum(f, 0, 0, -1, 1, 1.2, 0.5, 12, [150, 112, 86], 9, 0, 3),
}

function build(name: string): FaceList {
  const f = createFaceList(4)
  frameReset(0, 10, 1, 25)
  framePitch(10)
  frameYaw(15)
  PRIMITIVES[name](f)
  return f
}

function centroid(f: FaceList): [number, number, number] {
  let x = 0, y = 0, z = 0
  for (let o = 0; o < f.count * 12; o += 3) { x += f.verts[o]; y += f.verts[o + 1]; z += f.verts[o + 2] }
  const n = f.count * 4
  return [x / n, y / n, z / n]
}

function draw(target: RenderTarget, faces: FaceList, pose = { x: 0, y: 0, height: 1, pan: 0, tilt: 0, hfov: 60 }): void {
  const view = cameraView(pose, target.width, target.height)
  lightFaces(faces, day, new Float64Array(0))
  clearTarget(target, view, day)
  rasterizeFaces(target, view, faces, day.fog, 900)
}

describe('primitives', () => {
  it.each(Object.keys(PRIMITIVES))('%s: planar faces, unit normals pointing out, winding that agrees with the normal', name => {
    const f = build(name)
    expect(f.count).toBeGreaterThanOrEqual(4)
    const [cx, cy, cz] = centroid(f)
    for (let k = 0; k < f.count; k++) {
      const v = f.verts.subarray(k * 12, k * 12 + 12)
      const [nx, ny, nz] = f.normals.subarray(k * 3, k * 3 + 3)
      expect(Math.hypot(nx, ny, nz)).toBeCloseTo(1, 9)
      // Planar: every vertex is on the plane of the first one.
      for (let i = 1; i < 4; i++) {
        expect(Math.abs(nx * (v[i * 3] - v[0]) + ny * (v[i * 3 + 1] - v[1]) + nz * (v[i * 3 + 2] - v[2]))).toBeLessThan(1e-9)
      }
      // Outward: from the center of the solid to the face center along the normal.
      const fx = (v[0] + v[3] + v[6] + v[9]) / 4, fy = (v[1] + v[4] + v[7] + v[10]) / 4, fz = (v[2] + v[5] + v[8] + v[11]) / 4
      expect(nx * (fx - cx) + ny * (fy - cy) + nz * (fz - cz)).toBeGreaterThan(0)
      // Counter-clockwise seen from outside: the Newell normal of the vertex order has the same direction.
      let ax = 0, ay = 0, az = 0
      for (let i = 0; i < 4; i++) {
        const p = i * 3, q = ((i + 1) & 3) * 3
        ax += (v[p + 1] - v[q + 1]) * (v[p + 2] + v[q + 2])
        ay += (v[p + 2] - v[q + 2]) * (v[p] + v[q])
        az += (v[p] - v[q]) * (v[p + 1] + v[q + 1])
      }
      expect(ax * nx + ay * ny + az * nz).toBeGreaterThan(0)
    }
  })

  it.each(Object.keys(PRIMITIVES))('%s: writes its id where it is seen and nothing outside its projected box', name => {
    const f = build(name)
    const t = createRenderTarget(160, 120)
    draw(t, f)
    let n = 0, minX = 999, maxX = -1
    for (let i = 0; i < t.ids.length; i++) {
      if (t.ids[i] !== 9) {
        expect(t.ids[i]).toBe(0)
        continue
      }
      n++
      minX = Math.min(minX, i % 160)
      maxX = Math.max(maxX, i % 160)
    }
    expect(n).toBeGreaterThan(50)
    // The solid is about 10 m ahead, near the image center.
    expect(minX).toBeGreaterThan(30)
    expect(maxX).toBeLessThan(130)
    // The id box kept by the renderer covers every id pixel.
    expect(t.idBox[0]).toBe(1)
    expect(t.idBox[1]).toBeLessThanOrEqual(minX)
    expect(t.idBox[3]).toBeGreaterThanOrEqual(maxX)
  })

  it.each(Object.keys(PRIMITIVES))('%s: survives the near plane and the image edges', name => {
    const f = build(name)
    const t = createRenderTarget(64, 48)
    // Camera inside or right next to the solid, looking across it.
    expect(() => draw(t, f, { x: 0.3, y: 9.6, height: 1.1, pan: 70, tilt: 20, hfov: 120 })).not.toThrow()
    for (const z of t.zbuf) expect(Number.isFinite(z)).toBe(true)
  })

  it('culls a face that looks away from the camera', () => {
    const f = createFaceList(1)
    pushFlat(f, -5, 5, 5, 15, 2, [255, 0, 0], 4)
    // The flat faces up and the camera is below it.
    const t = createRenderTarget(64, 48)
    draw(t, f)
    expect(t.ids.includes(4)).toBe(false)
  })
})

describe('decals and translucent faces', () => {
  function ground(): FaceList {
    const f = createFaceList(4)
    pushFlat(f, -20, 0, 20, 60, 0, [190, 160, 120])
    lbox(f, 0, 0, 0, 1, 1, 1, [0, 0, 0])
    return f
  }

  it('a shadow darkens the ground and never writes depth or ids', () => {
    const pose = { x: 0, y: 0, height: 4, pan: 0, tilt: 15, hfov: 60 }
    const a = createRenderTarget(160, 120)
    draw(a, ground(), pose)
    const ids = Uint16Array.from(a.ids), z = Float32Array.from(a.zbuf), px = Uint32Array.from(a.px)
    const casters = createCasters(1)
    frameReset(0, 15, 0, 0)
    castBox(casters, 0, 0, 1.5, 2, 2, 3, 0)
    const decals = createFaceList(4)
    projectCasters(casters, decals, day.sun, null, 0, 1, [0, 0, 0])
    expect(decals.count).toBeGreaterThan(0)
    for (let k = 0; k < decals.count; k++) expect(decals.flags[k] & (FACE_DECAL | FACE_SHADOW)).toBe(FACE_DECAL | FACE_SHADOW)
    const view = cameraView(pose, 160, 120)
    rasterizeFaces(a, view, decals, day.fog, 900, day)
    expect(a.ids).toEqual(ids)
    expect(a.zbuf).toEqual(z)
    let darker = 0
    for (let i = 0; i < px.length; i++) if (a.px[i] !== px[i]) { darker++; expect(a.px[i] & 255).toBeLessThan(px[i] & 255) }
    expect(darker).toBeGreaterThan(20)
  })

  it('overlapping shadows of one batch darken a pixel once', () => {
    const pose = { x: 0, y: 0, height: 4, pan: 0, tilt: 15, hfov: 60 }
    const casters = createCasters(2)
    frameReset(0, 15, 0, 0)
    castBox(casters, 0, 0, 1, 1, 1, 2, 0)
    const one = createFaceList(4), two = createFaceList(4)
    projectCasters(casters, one, day.sun, null, 0, 1, [0, 0, 0])
    castBox(casters, 0, 0, 1, 1, 1, 2, 0)
    projectCasters(casters, two, day.sun, null, 0, 1, [0, 0, 0])
    const a = createRenderTarget(160, 120), b = createRenderTarget(160, 120)
    draw(a, ground(), pose)
    draw(b, ground(), pose)
    const view = cameraView(pose, 160, 120)
    rasterizeFaces(a, view, one, day.fog, 900, day)
    rasterizeFaces(b, view, two, day.fog, 900, day)
    expect(b.px).toEqual(a.px)
  })

  it('a translucent puff blends over the scene without depth or ids', () => {
    const pose = { x: 0, y: 0, height: 2, pan: 0, tilt: 5, hfov: 60 }
    const a = createRenderTarget(160, 120)
    draw(a, ground(), pose)
    const ids = Uint16Array.from(a.ids), z = Float32Array.from(a.zbuf), px = Uint32Array.from(a.px)
    const veil = createFaceList(6)
    frameReset(0, 12, 1.5, 0)
    lbox(veil, 0, 0, 0, 4, 4, 3, [255, 255, 255], 5)
    for (let k = 0; k < veil.count; k++) { veil.flags[k] |= FACE_TRANSLUCENT; veil.alpha[k] = 0.5 }
    lightFaces(veil, day, new Float64Array(0))
    rasterizeFaces(a, cameraView(pose, 160, 120), veil, day.fog, 900, day)
    expect(a.ids).toEqual(ids)
    expect(a.zbuf).toEqual(z)
    expect(a.px).not.toEqual(px)
  })
})

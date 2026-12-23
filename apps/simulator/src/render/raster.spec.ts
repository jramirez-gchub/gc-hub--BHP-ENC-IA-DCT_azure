import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { minimalScenario } from '../testing/fixtures.ts'
import { World } from '../world/world.ts'
import { cameraView, NEAR_PLANE } from './camera.ts'
import { LOOKS } from './looks.ts'
import { clearTarget, lightFaces, rasterizeFaces, renderCamera } from './raster.ts'
import { createFaceList, pushBox, pushFlat } from './shapes.ts'
import type { FaceList } from './shapes.ts'
import { createRenderTarget } from './target.ts'
import type { RenderTarget } from './target.ts'

const day = LOOKS.day
const sha = (a: Uint8Array | Uint16Array): string => createHash('sha256').update(a).digest('hex')

function draw(target: RenderTarget, faces: FaceList, pose = { x: 0, y: 0, height: 1, pan: 0, tilt: 0, hfov: 60 }): void {
  const view = cameraView(pose, target.width, target.height)
  lightFaces(faces, day, new Float64Array(0))
  clearTarget(target, view, day)
  rasterizeFaces(target, view, faces, day.fog, 900)
}

describe('rasterizer', () => {
  it('keeps the nearer box in front, whatever the draw order', () => {
    const near = (f: FaceList) => pushBox(f, 0, 10, 1, 2, 2, 2, 0, [255, 0, 0], 1)
    const far = (f: FaceList) => pushBox(f, 0, 20, 1, 6, 6, 6, 0, [0, 0, 255], 2)
    const a = createFaceList(4), b = createFaceList(4)
    near(a); far(a)
    far(b); near(b)
    const ta = createRenderTarget(160, 90), tb = createRenderTarget(160, 90)
    draw(ta, a)
    draw(tb, b)
    const center = 45 * 160 + 80
    expect(ta.ids[center]).toBe(1)
    expect(ta.ids[center - 20]).toBe(2) // only the far box at this column
    expect(sha(ta.rgba)).toBe(sha(tb.rgba))
    expect(sha(ta.ids)).toBe(sha(tb.ids))
  })

  it('clips faces that cross the near plane without drawing outside the image', () => {
    const faces = createFaceList(4)
    pushFlat(faces, -50, -50, 50, 50, 0, [180, 160, 120]) // ground under and behind the camera
    pushBox(faces, 1.2, 0, 1, 1, 4, 3, 0, [200, 0, 0], 7) // box beside the camera, crossing its plane
    pushBox(faces, 0, 0.1, 1, 0.1, 0.1, 0.1, 0, [0, 200, 0], 8) // box entirely closer than the near plane
    const t = createRenderTarget(64, 48)
    expect(() => draw(t, faces)).not.toThrow()
    let drawn = 0
    for (let i = 0; i < t.zbuf.length; i++) {
      const z = t.zbuf[i]
      expect(Number.isFinite(z)).toBe(true)
      expect(z).toBeLessThanOrEqual(1 / NEAR_PLANE + 1e-3)
      if (z > 0) drawn++
    }
    expect(drawn).toBeGreaterThan(0)
    expect(t.ids.includes(8)).toBe(false)
    expect(t.ids.includes(7)).toBe(true)
    // Bottom row is ground (or the box); the top row is sky.
    expect(t.zbuf[47 * 64 + 10]).toBeGreaterThan(0)
    expect(t.zbuf[0]).toBe(0)
  })

  it('survives extreme coordinates', () => {
    const faces = createFaceList(4)
    pushBox(faces, 1e6, 3, 1, 1e5, 1, 1, 0, [10, 20, 30], 3)
    pushBox(faces, 0, 1e6, -1e5, 1, 1, 1, 45, [10, 20, 30], 4)
    const t = createRenderTarget(32, 24)
    expect(() => draw(t, faces)).not.toThrow()
    expect(t.rgba.length).toBe(32 * 24 * 4)
  })
})

describe('renderCamera', () => {
  it('draws the OSD on the color buffer only', () => {
    const world = new World(minimalScenario({
      persons: [{ id: 1, route: { points: [[0, 6]] } }],
    }), 1)
    const a = createRenderTarget(320, 180), b = createRenderTarget(320, 180)
    renderCamera(world, 'cam', a, { osd: true })
    renderCamera(world, 'cam', b, { osd: false })
    expect(sha(a.ids)).toBe(sha(b.ids))
    expect(sha(a.rgba)).not.toBe(sha(b.rgba))
    // Below the strip the images are equal.
    const below = 40 * 320 * 4
    expect(sha(a.rgba.subarray(below))).toBe(sha(b.rgba.subarray(below)))
    expect(a.ids.includes(1)).toBe(true)
  })

  it('throws for an unknown camera', () => {
    const world = new World(minimalScenario(), 1)
    expect(() => renderCamera(world, 'nope', createRenderTarget(8, 8))).toThrow(RangeError)
  })

  it('brightens faces near a light tower at night', () => {
    const scenario = minimalScenario({ props: [{ kind: 'light_tower', x: 6, y: 20 }], look: { name: 'night' } })
    const lit = new World(scenario, 1)
    const dark = new World(minimalScenario({ look: { name: 'night' } }), 1)
    const ta = createRenderTarget(160, 90), tb = createRenderTarget(160, 90)
    renderCamera(lit, 'cam', ta, { osd: false })
    renderCamera(dark, 'cam', tb, { osd: false })
    const lum = (t: RenderTarget): number => {
      let s = 0
      for (let i = 0; i < t.rgba.length; i += 4) s += t.rgba[i] + t.rgba[i + 1] + t.rgba[i + 2]
      return s
    }
    expect(lum(ta)).toBeGreaterThan(lum(tb) * 1.2)
  })
})

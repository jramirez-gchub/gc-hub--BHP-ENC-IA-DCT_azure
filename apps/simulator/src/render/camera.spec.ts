import { describe, expect, it } from 'vitest'
import { cameraView, NEAR_PLANE, panoramaViews, projectPanorama, projectPoint, projectWithPose } from './camera.ts'

describe('camera projection', () => {
  const pose = { x: 0, y: 0, height: 6, pan: 0, tilt: 0, hfov: 90 }
  const view = cameraView(pose, 1280, 720)

  it('projects a point on the optical axis to the image center', () => {
    const p = projectPoint(view, 0, 10, 6)
    expect(p?.sx).toBeCloseTo(640)
    expect(p?.sy).toBeCloseTo(360)
    expect(p?.depth).toBeCloseTo(10)
  })

  it('maps the edge of a 90 degree field of view to the image border', () => {
    expect(projectPoint(view, 10, 10, 6)?.sx).toBeCloseTo(1280)
    expect(projectPoint(view, -10, 10, 6)?.sx).toBeCloseTo(0)
    // Square pixels: 1 m up at 10 m is 64 px with a focal of 640 px.
    expect(projectPoint(view, 0, 10, 7)?.sy).toBeCloseTo(360 - 64)
  })

  it('applies pan (clockwise from north) and tilt (positive down)', () => {
    const east = cameraView({ ...pose, pan: 90 }, 1280, 720)
    expect(projectPoint(east, 10, 0, 6)?.sx).toBeCloseTo(640)
    const down = cameraView({ ...pose, tilt: 45 }, 1280, 720)
    const ground = projectPoint(down, 0, 6, 0)
    expect(ground?.sx).toBeCloseTo(640)
    expect(ground?.sy).toBeCloseTo(360)
    expect(down.horizonY).toBeCloseTo(360 - 640)
  })

  it('rejects points behind the near plane', () => {
    expect(projectPoint(view, 0, NEAR_PLANE / 2, 6)).toBeNull()
    expect(projectPoint(view, 0, -5, 6)).toBeNull()
  })
})

describe('panorama projection', () => {
  const pose = { x: 0, y: 0, height: 6, pan: 0, tilt: 0, hfov: 180, projection: 'panorama' as const }
  const deg = Math.PI / 180

  it('splits the field of view into two halves of hfov / 2, yawed hfov / 4 each way', () => {
    const [left, right] = panoramaViews(pose, 1280, 720)
    expect([left.x0, left.width, right.x0, right.width]).toEqual([0, 640, 640, 640])
    // Each half is a 90 degree pinhole view: the focal is half its width.
    expect(left.view.focal).toBeCloseTo(320)
    expect(left.view.fx).toBeCloseTo(-Math.SQRT1_2)
    expect(right.view.fx).toBeCloseTo(Math.SQRT1_2)
  })

  it('puts the pan bearing on the seam and a point at +80 degrees in the right half', () => {
    expect(projectPanorama(pose, 1280, 720, 0, 10, 6)?.sx).toBeCloseTo(640)
    const at80 = projectPanorama(pose, 1280, 720, 10 * Math.sin(80 * deg), 10 * Math.cos(80 * deg), 6)
    // 35 degrees from the right view axis: sx = 640 + 320 + 320 * tan(35 deg).
    expect(at80?.sx).toBeCloseTo(960 + 320 * Math.tan(35 * deg), 6)
    expect(at80?.sx).toBeGreaterThan(640)
    const atMinus80 = projectPanorama(pose, 1280, 720, -10 * Math.sin(80 * deg), 10 * Math.cos(80 * deg), 6)
    expect(atMinus80?.sx).toBeCloseTo(1280 - (960 + 320 * Math.tan(35 * deg)), 6)
    expect(atMinus80?.sx).toBeLessThan(640)
  })

  it('follows the pan and matches the pinhole math for a pinhole pose', () => {
    expect(projectPanorama({ ...pose, pan: 90 }, 1280, 720, 10, 0, 6)?.sx).toBeCloseTo(640)
    const plain = { x: 0, y: 0, height: 6, pan: 0, tilt: 0, hfov: 90 }
    expect(projectWithPose(plain, 1280, 720, 5, 10, 5)).toEqual(projectPoint(cameraView(plain, 1280, 720), 5, 10, 5))
  })
})

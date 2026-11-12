import { describe, expect, it } from 'vitest'
import { cameraView, NEAR_PLANE, projectPoint } from './camera.ts'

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

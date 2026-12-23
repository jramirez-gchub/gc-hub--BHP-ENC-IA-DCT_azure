import { describe, expect, it } from 'vitest'
import { minimalScenario, testCamera } from '../testing/fixtures.ts'
import { World } from '../world/world.ts'
import { annotate } from './annotate.ts'
import { cameraView, projectPoint } from './camera.ts'
import { renderCamera } from './raster.ts'
import { createRenderTarget } from './target.ts'

describe('annotate', () => {
  it('gives the bbox and visible pixels of a person', () => {
    const world = new World(minimalScenario({
      cameras: [testCamera({ height: 1 })],
      persons: [{ id: 3, route: { points: [[0, 10]] }, heading: 180 }],
    }), 1)
    const t = createRenderTarget(320, 240)
    renderCamera(world, 'cam', t)
    const boxes = annotate(t)
    expect(boxes).toHaveLength(1)
    const box = boxes[0]
    if (!box) throw new Error('no box')
    expect(box.id).toBe(3)
    const count = t.ids.reduce((n, id) => n + (id === 3 ? 1 : 0), 0)
    expect(box.visiblePx).toBe(count)
    const view = cameraView({ x: 0, y: 0, height: 1, pan: 0, tilt: 0, hfov: 60 }, 320, 240)
    const top = projectPoint(view, 0, 10 - 0.15, 1.81)
    const feet = projectPoint(view, 0, 10 - 0.15, 0)
    if (!top || !feet) throw new Error('person is not in front of the camera')
    const [x, y, w, h] = box.bbox
    expect(Math.abs(y - top.sy)).toBeLessThan(3)
    expect(Math.abs(y + h - feet.sy)).toBeLessThan(3)
    expect(x).toBeLessThan(160)
    expect(x + w).toBeGreaterThan(160)
    expect(w).toBeLessThan(h)
  })

  it('reports no visible pixels for a person fully behind a truck', () => {
    const base = {
      cameras: [testCamera({ height: 4, tilt: 5 })],
      persons: [{ id: 1, route: { points: [[0, 20]] as [number, number][] } }],
    }
    const truck = { id: 2, kind: 'haul_truck' as const, route: { points: [[0, 10]] as [number, number][] }, heading: 90 }
    const t = createRenderTarget(320, 240)

    renderCamera(new World(minimalScenario(base), 1), 'cam', t)
    expect(annotate(t).find(b => b.id === 1)?.visiblePx ?? 0).toBeGreaterThan(50)

    renderCamera(new World(minimalScenario({ ...base, vehicles: [truck] }), 1), 'cam', t)
    const boxes = annotate(t)
    expect(boxes.find(b => b.id === 1)).toBeUndefined()
    expect(boxes.find(b => b.id === 2)?.visiblePx ?? 0).toBeGreaterThan(1000)
  })
})

import { describe, expect, it } from 'vitest'
import { minimalScenario, testCamera } from '../testing/fixtures.ts'
import { World } from '../world/world.ts'
import { annotate } from './annotate.ts'
import { projectPanorama } from './camera.ts'
import { renderCamera } from './raster.ts'
import { createRenderTarget } from './target.ts'

const fixed = { panMin: 0, panMax: 0, tiltMin: 5, tiltMax: 5, hfovMin: 180, hfovMax: 180 }
const pano = (persons: { id: number, x: number, y: number }[]) => new World(minimalScenario({
  cameras: [testCamera({ id: 'pano', height: 4, tilt: 5, hfov: 180, limits: fixed, role: 'panoramic', projection: 'panorama' })],
  persons: persons.map(p => ({ id: p.id, route: { points: [[p.x, p.y]] as [number, number][] }, heading: 180 })),
}), 1)

describe('panorama camera', () => {
  it('renders a person in each half with ids and boxes in the right columns', () => {
    const world = pano([{ id: 1, x: -8, y: 12 }, { id: 2, x: 8, y: 12 }])
    const t = createRenderTarget(640, 360)
    renderCamera(world, 'pano', t)
    const boxes = annotate(t)
    expect(boxes.map(b => b.id)).toEqual([1, 2])
    const [a, b] = boxes
    if (!a || !b) throw new Error('missing box')
    expect(a.bbox[0] + a.bbox[2]).toBeLessThanOrEqual(320)
    expect(b.bbox[0]).toBeGreaterThanOrEqual(320)
    // The box matches the projection of the person within a few pixels.
    const foot = projectPanorama({ x: 0, y: 0, height: 4, pan: 0, tilt: 5, hfov: 180 }, 640, 360, 8 - 0.15, 12, 0)
    expect(foot).not.toBeNull()
    expect(Math.abs((b.bbox[0] + b.bbox[2] / 2) - (foot?.sx ?? 0))).toBeLessThan(12)
  })

  it('draws a person on the seam as one box across both halves', () => {
    const world = pano([{ id: 5, x: 0, y: 6 }])
    const t = createRenderTarget(640, 360)
    renderCamera(world, 'pano', t)
    const boxes = annotate(t)
    expect(boxes).toHaveLength(1)
    const [x, , w] = boxes[0]?.bbox ?? [0, 0, 0, 0]
    expect(x).toBeLessThan(320)
    expect(x + w).toBeGreaterThan(320)
  })

  it('leaves no stale ids when the next frame has no person', () => {
    const t = createRenderTarget(640, 360)
    renderCamera(pano([{ id: 1, x: 8, y: 12 }]), 'pano', t)
    expect(annotate(t)).toHaveLength(1)
    renderCamera(pano([]), 'pano', t)
    expect(annotate(t)).toEqual([])
  })

  it('does not change the pinhole render: same frame with the explicit default fields', () => {
    const base = { cameras: [testCamera({ height: 4, tilt: 5 })], persons: [{ id: 1, route: { points: [[0, 12]] as [number, number][] } }] }
    const a = createRenderTarget(320, 180), b = createRenderTarget(320, 180)
    renderCamera(new World(minimalScenario(base), 1), 'cam', a)
    renderCamera(new World(minimalScenario({ ...base, cameras: [testCamera({ height: 4, tilt: 5, role: 'ptz', projection: 'pinhole' })] }), 1), 'cam', b)
    expect(Buffer.from(a.rgba).equals(Buffer.from(b.rgba))).toBe(true)
  })

  it('refuses PTZ moves on a panoramic camera', () => {
    const world = pano([])
    expect(() => world.ptzAbsolute('pano', { pan: 10 })).toThrow('no PTZ')
    expect(() => world.ptzContinuous('pano', { panVel: 1 }, 1)).toThrow('no PTZ')
  })

  it('rejects a patch that leaves the camera invalid for its projection or role', () => {
    const pinhole = new World(minimalScenario({ cameras: [testCamera()] }), 1)
    expect(() => pinhole.updateCamera('cam', { limits: { panMin: -90, panMax: 40, tiltMin: -10, tiltMax: 45, hfovMin: 10, hfovMax: 180 } })).toThrow('invalid camera patch')
    const panoramic = pano([])
    expect(() => panoramic.updateCamera('pano', { limits: { ...fixed, panMax: 30 } })).toThrow('invalid camera patch')
    // A valid patch still applies.
    panoramic.updateCamera('pano', { label: 'NEW' })
    expect(panoramic.getCamera('pano')?.label).toBe('NEW')
  })
})

import { describe, expect, it } from 'vitest'
import { clampZoom, focusOn, FOCUS_SHARE, panBy, ZOOM_MAX, ZOOM_RESET, zoomAt, zoomPercent } from './tower-evidence-zoom'

describe('clampZoom', () => {
  it('keeps the scale inside the limits and the image over the whole viewport', () => {
    expect(clampZoom({ scale: 0.2, x: 0.5, y: -3 })).toEqual({ scale: 1, x: 0, y: 0 })
    expect(clampZoom({ scale: 99, x: 1, y: -99 })).toEqual({ scale: ZOOM_MAX, x: 0, y: 1 - ZOOM_MAX })
    expect(clampZoom({ scale: 2, x: -0.4, y: -1 })).toEqual({ scale: 2, x: -0.4, y: -1 })
  })

  it.each([Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY])('gives the reset value for %s', (bad) => {
    expect(clampZoom({ scale: bad, x: bad, y: bad })).toEqual(ZOOM_RESET)
  })
})

describe('zoomAt', () => {
  it('keeps the point under the cursor in place', () => {
    const before = { scale: 2, x: -0.5, y: -0.25 }
    const px = 0.3
    const py = 0.6
    const after = zoomAt(before, 4, px, py)
    // The image point under (px, py) is the same before and after.
    expect((px - after.x) / after.scale).toBeCloseTo((px - before.x) / before.scale, 10)
    expect((py - after.y) / after.scale).toBeCloseTo((py - before.y) / before.scale, 10)
    expect(after.scale).toBe(4)
  })

  it('zooms on the centre by default and returns to the reset value at scale 1', () => {
    expect(zoomAt(ZOOM_RESET, 2)).toEqual({ scale: 2, x: -0.5, y: -0.5 })
    expect(zoomAt({ scale: 4, x: -2.2, y: -0.1 }, 1)).toEqual(ZOOM_RESET)
  })

  it('never passes the limits and never shows an empty border', () => {
    expect(zoomAt(ZOOM_RESET, 100, 0, 0)).toEqual({ scale: ZOOM_MAX, x: 0, y: 0 })
    expect(zoomAt(ZOOM_RESET, 100, 1, 1)).toEqual({ scale: ZOOM_MAX, x: 1 - ZOOM_MAX, y: 1 - ZOOM_MAX })
    expect(zoomAt({ scale: 2, x: -1, y: -1 }, 0.1)).toEqual(ZOOM_RESET)
    expect(zoomAt({ scale: 2, x: -1, y: -1 }, Number.NaN)).toEqual({ scale: 2, x: -1, y: -1 })
  })
})

describe('panBy', () => {
  it('moves the image and stops at its edges', () => {
    expect(panBy({ scale: 2, x: -0.5, y: -0.5 }, 0.2, -0.1)).toEqual({ scale: 2, x: -0.3, y: -0.6 })
    expect(panBy({ scale: 2, x: -0.5, y: -0.5 }, 5, -5)).toEqual({ scale: 2, x: 0, y: -1 })
    expect(panBy(ZOOM_RESET, 0.3, 0.3)).toEqual(ZOOM_RESET)
  })
})

describe('focusOn', () => {
  it('puts a small box at the centre, enlarged to a share of the viewport', () => {
    const bbox = [0.4, 0.5, 0.01, 0.05] as const
    const state = focusOn(bbox)
    expect(state.scale).toBeCloseTo(FOCUS_SHARE / 0.05, 10)
    // Centre of the box on the screen: the centre of the viewport.
    expect(state.x + (bbox[0] + bbox[2] / 2) * state.scale).toBeCloseTo(0.5, 10)
    expect(state.y + (bbox[1] + bbox[3] / 2) * state.scale).toBeCloseTo(0.5, 10)
  })

  it('keeps a box near a corner inside the viewport', () => {
    const bbox = [0.98, 0.0, 0.02, 0.04] as const
    const state = focusOn(bbox)
    expect(state.x).toBeCloseTo(1 - state.scale, 10)
    expect(state.y).toBe(0)
    const left = state.x + bbox[0] * state.scale
    const right = state.x + (bbox[0] + bbox[2]) * state.scale
    expect(left).toBeGreaterThanOrEqual(0)
    expect(right).toBeLessThanOrEqual(1 + 1e-9)
  })

  it('does not enlarge a box that is larger than the share, and limits a tiny box', () => {
    expect(focusOn([0.1, 0.1, 0.8, 0.8])).toEqual(ZOOM_RESET)
    expect(focusOn([0.5, 0.5, 0.001, 0.001]).scale).toBe(ZOOM_MAX)
    expect(focusOn([0.5, 0.5, 0, 0]).scale).toBe(ZOOM_MAX)
    expect(focusOn([Number.NaN, 2, -1, Number.POSITIVE_INFINITY]).scale).toBeGreaterThanOrEqual(1)
  })
})

describe('zoomPercent', () => {
  it('formats the level', () => {
    expect(zoomPercent(ZOOM_RESET)).toBe('100 %')
    expect(zoomPercent({ scale: 2.25, x: 0, y: 0 })).toBe('225 %')
    expect(zoomPercent({ scale: 50, x: 0, y: 0 })).toBe('800 %')
  })
})

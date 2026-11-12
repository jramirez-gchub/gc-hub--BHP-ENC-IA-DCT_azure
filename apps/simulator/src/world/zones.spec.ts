import { describe, expect, it } from 'vitest'
import type { Point2 } from '../scenario/schema.ts'
import { circlePolygon, pointInPolygon, pointInZone, zoneFromConfig, zonesAt } from './zones.ts'

describe('zones', () => {
  const square: Point2[] = [[0, 0], [10, 0], [10, 10], [0, 10]]
  const ell: Point2[] = [[0, 0], [10, 0], [10, 4], [4, 4], [4, 10], [0, 10]]

  it('finds points inside and outside a square', () => {
    expect(pointInPolygon(square, 5, 5)).toBe(true)
    expect(pointInPolygon(square, 11, 5)).toBe(false)
    expect(pointInPolygon(square, -0.1, 5)).toBe(false)
  })

  it('handles a concave polygon', () => {
    expect(pointInPolygon(ell, 2, 8)).toBe(true)
    expect(pointInPolygon(ell, 8, 2)).toBe(true)
    expect(pointInPolygon(ell, 8, 8)).toBe(false)
  })

  it('approximates a circle zone', () => {
    const zone = zoneFromConfig({ id: 'z', kind: 'exclusion', circle: { x: 22, y: 92, radius: 16, sides: 16 }, cones: true, label: undefined, polygon: undefined })
    expect(zone.polygon).toHaveLength(16)
    expect(pointInZone(zone, 22, 92)).toBe(true)
    expect(pointInZone(zone, 22 + 15, 92)).toBe(true)
    expect(pointInZone(zone, 22 + 17, 92)).toBe(false)
    expect(circlePolygon(0, 0, 1, 4)[0]?.[1]).toBeCloseTo(1)
  })

  it('lists the zones that contain a point', () => {
    const a = { id: 'a', polygon: square }
    const b = { id: 'b', polygon: ell }
    expect(zonesAt([a, b], 2, 8).map(z => z.id)).toEqual(['a', 'b'])
    expect(zonesAt([a, b], 8, 8).map(z => z.id)).toEqual(['a'])
    expect(zonesAt([a, b], 20, 20)).toEqual([])
  })
})

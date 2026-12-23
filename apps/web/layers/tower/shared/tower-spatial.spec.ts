import { describe, expect, it } from 'vitest'
import { fromPlan, labelAnchor, planSize, polygonPoints, sectorPath, spatialQuerySchema, timeBins, timelineStepMs, toPlan } from './tower-spatial'

const extent = { xMin: -50, xMax: 50, yMin: -50, yMax: 50 }

describe('spatialQuerySchema', () => {
  it('needs a valid point id', () => {
    expect(spatialQuerySchema.safeParse({}).success).toBe(false)
    expect(spatialQuerySchema.safeParse({ pointId: 'P-1' }).success).toBe(false)
    expect(spatialQuerySchema.parse({ pointId: 'P-01' })).toEqual({ pointId: 'P-01', shift: 'all' })
  })

  it('rejects unknown fields and a list of points', () => {
    expect(spatialQuerySchema.safeParse({ pointId: 'P-01', personId: 'x' }).success).toBe(false)
    expect(spatialQuerySchema.safeParse({ pointId: 'P-01', pointIds: 'P-02' }).success).toBe(false)
  })

  it('applies the custom range rules', () => {
    expect(spatialQuerySchema.safeParse({ pointId: 'P-01', period: 'custom' }).success).toBe(false)
    expect(spatialQuerySchema.safeParse({ pointId: 'P-01', period: 'custom', from: '2026-12-01T00:00:00Z', to: '2027-02-10T00:00:00Z' }).success).toBe(false)
    expect(spatialQuerySchema.safeParse({ pointId: 'P-01', zoneIds: 'Z-P01-ACC,Z-P01-EXC' }).success).toBe(true)
  })
})

describe('plan geometry', () => {
  it('maps meters to plan units with north up', () => {
    expect(planSize(extent)).toEqual({ width: 600, height: 600 })
    expect(toPlan(extent, 0, 0)).toEqual([300, 300])
    expect(toPlan(extent, -50, 50)).toEqual([0, 0])
    expect(toPlan(extent, 50, -50)).toEqual([600, 600])
  })

  it('maps plan units back to meters, rounded and inside the plan', () => {
    expect(fromPlan(extent, 300, 300)).toEqual([0, 0])
    expect(fromPlan(extent, 123.4, 0)).toEqual([-29.4, 50])
    expect(fromPlan(extent, 900, -50)).toEqual([50, 50])
  })

  it('builds polygon points and the label anchor', () => {
    const polygon: [number, number][] = [[-45, 30], [-10, 32], [-8, 0], [-44, -2]]
    expect(polygonPoints(extent, polygon)).toBe('30,120 240,108 252,300 36,312')
    expect(labelAnchor(extent, polygon)).toEqual([30, 108])
  })

  it('draws the field of view counterclockwise from pan - fov/2 to pan + fov/2', () => {
    // Camera to the north (90°), 60° wide, 60 m range.
    expect(sectorPath(extent, { x: 0, y: 0 }, { panDeg: 90, fovDeg: 60, rangeM: 60 })).toBe('M300 300L480 -11.8A360 360 0 0 0 120 -11.8Z')
    expect(sectorPath(extent, { x: 0, y: 0 }, { panDeg: 0, fovDeg: 200, rangeM: 10 })).toContain('A60 60 0 1 0')
  })
})

describe('timeline', () => {
  it('counts events per interval and ignores events outside the period', () => {
    expect(timeBins([0, 10, 49, 50, 99, 100, 150, -1], 0, 100, 2)).toEqual([3, 3])
    expect(timeBins([5], 10, 10, 4)).toEqual([0, 0, 0, 0])
  })

  it('uses 15 min up to 36 h and 1 h for longer periods', () => {
    expect(timelineStepMs(0, 12 * 3_600_000)).toBe(900_000)
    expect(timelineStepMs(0, 7 * 86_400_000)).toBe(3_600_000)
  })
})

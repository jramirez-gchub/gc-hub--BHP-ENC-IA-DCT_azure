import { describe, expect, it } from 'vitest'
import { hasOccupancy, OCCUPANCY_MAX_ALPHA, OCCUPANCY_MIN_ALPHA, occupancyScale } from './tower-occupancy'

describe('occupancyScale', () => {
  it('gives the hottest cell the top opacity and an empty cell none', () => {
    const s = occupancyScale([0, 1, 100])
    expect(s.max).toBe(100)
    expect(s.total).toBe(101)
    expect(s.alpha[0]).toBe(0)
    expect(s.alpha[2]).toBeCloseTo(OCCUPANCY_MAX_ALPHA)
    expect(s.alpha[1]).toBeGreaterThan(OCCUPANCY_MIN_ALPHA)
    expect(s.alpha[1]).toBeLessThan(s.alpha[2]!)
  })
  it('uses the square root so a dense cell does not hide a quiet one', () => {
    const s = occupancyScale([25, 100])
    // sqrt(25 / 100) = 0.5: half way between the minimum and the maximum.
    expect(s.alpha[0]).toBeCloseTo(OCCUPANCY_MIN_ALPHA + (OCCUPANCY_MAX_ALPHA - OCCUPANCY_MIN_ALPHA) / 2)
  })
  it('is all zeros without people', () => {
    expect(occupancyScale([0, 0, 0])).toEqual({ max: 0, total: 0, alpha: [0, 0, 0] })
    expect(occupancyScale([])).toEqual({ max: 0, total: 0, alpha: [] })
  })
})

describe('hasOccupancy', () => {
  it('needs a grid of the right size with a person in it', () => {
    expect(hasOccupancy({ cols: 2, rows: 2, cells: [0, 0, 1, 0] })).toBe(true)
    expect(hasOccupancy({ cols: 2, rows: 2, cells: [0, 0, 0, 0] })).toBe(false)
    expect(hasOccupancy({ cols: 0, rows: 0, cells: [] })).toBe(false)
    expect(hasOccupancy({ cols: 2, rows: 2, cells: [1] })).toBe(false)
    expect(hasOccupancy(null)).toBe(false)
  })
})

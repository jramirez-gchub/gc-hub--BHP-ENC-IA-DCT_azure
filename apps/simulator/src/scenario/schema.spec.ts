import { describe, expect, it } from 'vitest'
import { minimalInput, p01Json, testCamera } from '../testing/fixtures.ts'
import { parseScenario, ScenarioError } from './load.ts'
import { scenarioSchema } from './schema.ts'

const ok = (input: unknown): boolean => scenarioSchema.safeParse(input).success

describe('scenario schema', () => {
  it('accepts the p01 scenario', () => {
    const s = parseScenario(p01Json())
    expect(s.persons.length).toBeGreaterThanOrEqual(8)
    expect(s.persons.length).toBeLessThanOrEqual(12)
    expect(s.cameras).toHaveLength(5)
    expect(s.persons.every(p => p.helmet && p.vest)).toBe(true)
  })

  it('rejects unknown fields at every level', () => {
    expect(ok(minimalInput())).toBe(true)
    expect(ok({ ...minimalInput(), extra: 1 })).toBe(false)
    expect(ok(minimalInput({ cameras: [{ ...testCamera(), zoomLevel: 2 } as never] }))).toBe(false)
    expect(ok(minimalInput({ persons: [{ id: 1, route: { points: [[0, 0]] }, name: 'x' } as never] }))).toBe(false)
    expect(ok(minimalInput({ timeline: [{ at: 1, action: { type: 'set_look', look: 'day', extra: true } } as never] }))).toBe(false)
  })

  it('rejects invalid values', () => {
    const person = { id: 1, route: { points: [[0, 0]] as [number, number][] } }
    expect(ok(minimalInput({ persons: [{ ...person, speed: -1 }] }))).toBe(false)
    expect(ok(minimalInput({ persons: [{ ...person, id: 0 }] }))).toBe(false)
    expect(ok(minimalInput({ persons: [person, person] }))).toBe(false)
    expect(ok(minimalInput({ cameras: [testCamera({ hfov: 0 })] }))).toBe(false)
    expect(ok(minimalInput({ cameras: [testCamera({ id: 'Bad Id' })] }))).toBe(false)
    expect(ok(minimalInput({ cameras: [testCamera({ label: '<script>' })] }))).toBe(false)
    expect(ok(minimalInput({ cameras: [] }))).toBe(false)
    expect(ok(minimalInput({ cameras: [testCamera({ limits: { panMin: 10, panMax: -10, tiltMin: 0, tiltMax: 1, hfovMin: 10, hfovMax: 20 } })] }))).toBe(false)
    expect(ok(minimalInput({ startTime: '2026-11-12 08:00' }))).toBe(false)
    expect(ok(minimalInput({ look: { name: 'fog' as never } }))).toBe(false)
    expect(ok(minimalInput({ terrain: { extent: { minX: 0, maxX: 1000, minY: 0, maxY: 10 } } }))).toBe(false)
    expect(ok(minimalInput({ persons: [{ ...person, route: { points: Array.from({ length: 65 }, (): [number, number] => [0, 0]) } }] }))).toBe(false)
    expect(ok(minimalInput({ persons: [{ ...person, route: { points: [[Number.POSITIVE_INFINITY, 0]] } }] }))).toBe(false)
  })

  it('checks zones, vehicles and timeline references', () => {
    const zone = { id: 'z', kind: 'exclusion' as const }
    expect(ok(minimalInput({ zones: [{ ...zone, circle: { x: 0, y: 0, radius: 5 } }] }))).toBe(true)
    expect(ok(minimalInput({ zones: [zone] }))).toBe(false)
    expect(ok(minimalInput({ zones: [{ ...zone, circle: { x: 0, y: 0, radius: 5 }, polygon: [[0, 0], [1, 0], [1, 1]] }] }))).toBe(false)
    expect(ok(minimalInput({ vehicles: [{ id: 2, kind: 'pickup', route: { points: [[0, 0]] }, swing: { centerDeg: 0, amplitudeDeg: 10, periodSec: 5 } }] }))).toBe(false)
    expect(ok(minimalInput({ timeline: [{ at: 1, action: { type: 'set_person_flag', actor: 9, flag: 'helmet', value: false } }] }))).toBe(false)
    expect(ok(minimalInput({ timeline: [{ at: 1, action: { type: 'ptz_absolute', camera: 'nope', pan: 0 } }] }))).toBe(false)
    expect(ok(minimalInput({ timeline: [{ at: -1, action: { type: 'set_look', look: 'night' } }] }))).toBe(false)
  })

  it('throws a ScenarioError with one line per issue', () => {
    try {
      parseScenario({ ...minimalInput(), version: 2, extra: true })
      expect.unreachable()
    } catch (err) {
      expect(err).toBeInstanceOf(ScenarioError)
      expect((err as ScenarioError).issues.length).toBeGreaterThanOrEqual(2)
    }
  })
})

describe('panoramic camera', () => {
  const fixed = { panMin: 0, panMax: 0, tiltMin: 5, tiltMax: 5, hfovMin: 180, hfovMax: 180 }
  it('accepts an hfov above 170 only with the panorama projection', () => {
    expect(ok(minimalInput({ cameras: [testCamera({ hfov: 180, limits: fixed, projection: 'panorama', role: 'panoramic' })] }))).toBe(true)
    expect(ok(minimalInput({ cameras: [testCamera({ hfov: 180, limits: fixed, role: 'panoramic' })] }))).toBe(false)
    expect(ok(minimalInput({ cameras: [testCamera({ hfov: 175 })] }))).toBe(false)
    expect(ok(minimalInput({ cameras: [testCamera({ hfov: 181, limits: fixed, projection: 'panorama' })] }))).toBe(false)
  })

  it('needs fixed limits for the panoramic role and defaults to a PTZ pinhole camera', () => {
    expect(ok(minimalInput({ cameras: [testCamera({ role: 'panoramic' })] }))).toBe(false)
    const s = parseScenario(minimalInput())
    expect(s.cameras[0]).toMatchObject({ role: 'ptz', projection: 'pinhole' })
    expect(ok(minimalInput({ cameras: [testCamera({ role: 'fixed' } as never)] }))).toBe(false)
  })
})

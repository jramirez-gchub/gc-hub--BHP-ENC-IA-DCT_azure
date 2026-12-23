import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { annotate } from '../render/annotate.ts'
import { renderCamera } from '../render/raster.ts'
import { createRenderTarget } from '../render/target.ts'
import { minimalScenario, p01, p01Demo, testCamera } from '../testing/fixtures.ts'
import { TICK_HZ, WorldError } from './types.ts'
import { World } from './world.ts'
import { pointInZone } from './zones.ts'

function steps(world: World, n: number): void {
  for (let i = 0; i < n; i++) world.step()
}

describe('World clock and timeline', () => {
  it('advances in fixed steps of 1/15 s', () => {
    const w = new World(minimalScenario(), 1)
    expect(w.tick).toBe(0)
    steps(w, 15)
    expect(w.tick).toBe(15)
    expect(w.timeSec).toBe(1)
    expect(w.simTime).toBe('2026-11-12T08:00:01-03:00')
  })

  it('applies the timeline entries of the guided demo at their time', () => {
    const w = new World(p01Demo(), 1)
    const helmet = () => w.persons.find(p => p.id === 4)?.helmet
    w.advanceTo(19.9)
    expect(helmet()).toBe(true)
    w.advanceTo(20)
    expect(helmet()).toBe(false)
    w.advanceTo(75)
    expect(w.persons.find(p => p.id === 6)?.phone).toBe(true)
    expect(helmet()).toBe(true)
  })

  it('sends a person into the exclusion zone of the guided demo', () => {
    const w = new World(p01Demo(), 1)
    const zone = w.zones.find(z => z.kind === 'exclusion')
    if (!zone) throw new Error('no exclusion zone')
    w.advanceTo(75)
    const p = w.persons.find(x => x.id === 2)
    if (!p) throw new Error('no person 2')
    expect(p.x).toBeCloseTo(16)
    expect(p.y).toBeCloseTo(84)
    expect(p.moved).toBe(false)
    expect(pointInZone(zone, p.x, p.y)).toBe(true)
  })
})

describe('World commands', () => {
  it('walks a person to a commanded point at its speed and stops there', () => {
    const w = new World(minimalScenario({ persons: [{ id: 1, route: { points: [[0, 0]] }, speed: 1.5 }] }), 1)
    w.sendPersonTo(1, 0, 3)
    steps(w, TICK_HZ)
    const p = w.persons[0]
    if (!p) throw new Error('no person')
    // Speed is 1.5 m/s +- 10 % (seeded).
    expect(p.y).toBeGreaterThan(1.3)
    expect(p.y).toBeLessThan(1.7)
    expect(p.moved).toBe(true)
    steps(w, 5 * TICK_HZ)
    expect(p.y).toBeCloseTo(3)
    expect(p.moved).toBe(false)
  })

  it('sets person flags and rejects unknown ids', () => {
    const w = new World(minimalScenario({ persons: [{ id: 1, route: { points: [[0, 5]] } }] }), 1)
    w.setPersonFlag(1, 'vest', false)
    expect(w.snapshot().persons[0]?.vest).toBe(false)
    expect(() => w.setPersonFlag(9, 'vest', false)).toThrow(WorldError)
    expect(() => w.sendVehicleTo(1, 0, 0)).toThrow(WorldError)
    expect(() => w.sendPersonTo(1, Number.NaN, 0)).toThrow(WorldError)
  })

  it('adds, updates and removes cameras', () => {
    const w = new World(minimalScenario(), 1)
    w.addCamera(testCamera({ id: 'cam2', pan: 10 }))
    expect(() => w.addCamera(testCamera({ id: 'cam2' }))).toThrow(WorldError)
    expect(() => w.addCamera({ ...testCamera({ id: 'cam3' }), hfov: 0 })).toThrow(WorldError)
    w.updateCamera('cam2', { pan: 35, x: 3 })
    expect(w.getCamera('cam2')?.pan).toBe(35)
    expect(w.getCamera('cam2')?.x).toBe(3)
    expect(() => w.updateCamera('cam2', { pan: 999 })).toThrow(WorldError)
    w.removeCamera('cam2')
    expect(w.getCamera('cam2')).toBeUndefined()
    expect(() => w.removeCamera('cam2')).toThrow(WorldError)
  })

  it('changes the look with a default visibility', () => {
    const w = new World(minimalScenario(), 1)
    w.setLook('dust')
    expect(w.look).toEqual({ name: 'dust', visibilityM: 70 })
    w.setLook('night', 5)
    expect(w.look.visibilityM).toBe(10)
  })
})

describe('PTZ', () => {
  // Test camera: pan limits -90..40, max pan speed 30 deg/s, tilt 15 deg/s, zoom 10 deg/s.
  it('moves continuously at the max speed until the timeout', () => {
    const w = new World(minimalScenario(), 1)
    w.ptzContinuous('cam', { panVel: 1 }, 1)
    expect(w.getCamera('cam')?.motion).not.toBeNull()
    steps(w, 7)
    expect(w.getCamera('cam')?.pan).toBeCloseTo(14)
    steps(w, 8)
    expect(w.getCamera('cam')?.pan).toBeCloseTo(30)
    expect(w.snapshot().cameras[0]?.moving).toBe(false)
    steps(w, 15)
    expect(w.getCamera('cam')?.pan).toBeCloseTo(30)
  })

  it('scales by the normalized velocity and stops at the limits', () => {
    const w = new World(minimalScenario(), 1)
    w.ptzContinuous('cam', { panVel: 0.5, tiltVel: 1, zoomVel: -1 }, 2)
    steps(w, 15)
    const c = w.getCamera('cam')
    expect(c?.pan).toBeCloseTo(15)
    expect(c?.tilt).toBeCloseTo(15)
    expect(c?.hfov).toBeCloseTo(70)
    w.ptzContinuous('cam', { panVel: 1, zoomVel: -1 }, 10)
    steps(w, 150)
    expect(w.getCamera('cam')?.pan).toBe(40)
    expect(w.getCamera('cam')?.hfov).toBe(90)
  })

  it('stops on ptzStop and rejects a bad timeout', () => {
    const w = new World(minimalScenario(), 1)
    w.ptzContinuous('cam', { panVel: -1 }, 5)
    steps(w, 3)
    w.ptzStop('cam')
    steps(w, 10)
    expect(w.getCamera('cam')?.pan).toBeCloseTo(-6)
    expect(() => w.ptzContinuous('cam', { panVel: 1 }, 0)).toThrow(WorldError)
    expect(() => w.ptzContinuous('nope', { panVel: 1 }, 1)).toThrow(WorldError)
  })

  it('moves to an absolute pose at the max speed, not at once', () => {
    const w = new World(minimalScenario(), 1)
    w.ptzAbsolute('cam', { pan: -60, hfov: 200 })
    steps(w, 15)
    expect(w.getCamera('cam')?.pan).toBeCloseTo(-30)
    expect(w.getCamera('cam')?.hfov).toBeCloseTo(70)
    steps(w, 30)
    expect(w.getCamera('cam')?.pan).toBe(-60)
    expect(w.getCamera('cam')?.hfov).toBe(90)
    expect(w.getCamera('cam')?.motion).toBeNull()
  })
})

describe('determinism', () => {
  function run(seed: number): { frame: string, snapshot: string } {
    const w = new World(p01(), seed)
    const target = createRenderTarget(320, 180)
    for (let i = 0; i < 150; i++) {
      if (i === 20) w.sendPersonTo(5, 10, 30)
      if (i === 40) w.ptzContinuous('p01-ptz1', { panVel: 0.3, zoomVel: 0.5 }, 2)
      if (i === 60) w.sendVehicleTo(13, -12, 20)
      w.step()
      if (i % 50 === 0) {
        renderCamera(w, 'p01-ptz1', target)
        annotate(target)
      }
    }
    renderCamera(w, 'p01-ptz1', target)
    return {
      frame: createHash('sha256').update(target.rgba).update(target.ids).digest('hex'),
      snapshot: JSON.stringify(w.snapshot()),
    }
  }

  it('gives identical frames and state for the same scenario, seed and commands', () => {
    const a = run(42)
    const b = run(42)
    expect(a.frame).toBe(b.frame)
    expect(a.snapshot).toBe(b.snapshot)
  })

  it('gives a different result for another seed', () => {
    const a = run(42)
    const c = run(43)
    expect(c.frame).not.toBe(a.frame)
    expect(c.snapshot).not.toBe(a.snapshot)
  })

  it('returns a JSON-serializable snapshot', () => {
    const w = new World(p01(), 1)
    w.advanceTo(2)
    const s = w.snapshot()
    expect(JSON.parse(JSON.stringify(s))).toEqual(s)
    expect(s.persons).toHaveLength(10)
    expect(s.cameras.map(c => c.id)).toEqual(['p01-ptz1', 'p01-ptz2', 'p01-ptz3', 'p01-pan1', 'p01-pan2'])
  })
})

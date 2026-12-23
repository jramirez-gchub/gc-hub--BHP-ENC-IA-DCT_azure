import { describe, expect, it } from 'vitest'
import { minimalScenario } from '../testing/fixtures.ts'
import type { ScenarioInput } from '../scenario/schema.ts'
import { angleDiff, headingOf } from './actors.ts'
import { DUMP_TILT_DEG, passPose, TURN_DISTANCE_M } from './loading.ts'
import { benchProfile, groundHeight, pileHeightAt } from './terrain.ts'
import { TICK_HZ, WorldError } from './types.ts'
import type { CyclePhase } from './types.ts'
import { World } from './world.ts'

/** Excavator at (20, 60) digging north; trucks are loaded at (8, 56) facing south, dump at (60, 30). */
function cycleScenario(overrides: Partial<ScenarioInput> = {}): Partial<ScenarioInput> {
  return {
    terrain: { extent: { minX: -40, maxX: 100, minY: -10, maxY: 100 } },
    vehicles: [
      { id: 1, kind: 'excavator', route: { points: [[20, 60]] }, heading: 0 },
      { id: 2, kind: 'haul_truck', route: { points: [[8, 56]] }, heading: 180, speed: 8, load: 0.5 },
      { id: 3, kind: 'articulated_truck', route: { points: [[-10, 34]] }, heading: 90, speed: 8 },
    ],
    loading: [{
      id: 'c1', excavator: 1, trucks: [2, 3],
      spot: { x: 8, y: 56, headingDeg: 180 }, queue: [-10, 36],
      exit: [[8, 44], [40, 30], [60, 24], [60, 34]],
      circuit: [[50, 20], [10, 20], [-20, 26]],
      dumpAtExitEnd: true, passes: 3, passSec: 8, dumpSec: 10, faceBearingDeg: 0,
    }],
    ...overrides,
  }
}

function run(world: World, seconds: number, onTick: (w: World) => void): void {
  for (let i = 0; i < seconds * TICK_HZ; i++) {
    world.step()
    onTick(world)
  }
}

describe('loading cycle', () => {
  it('runs the phases in order: loading, leaving, backing, dumping, returning, queued, positioning, reversing, loading', () => {
    const w = new World(minimalScenario(cycleScenario()), 1)
    const phases: CyclePhase[] = []
    let maxTilt = 0
    run(w, 240, world => {
      const t = world.vehicles.find(v => v.id === 2)
      if (!t?.cyclePhase) return
      if (phases.at(-1) !== t.cyclePhase) phases.push(t.cyclePhase)
      if (t.cyclePhase === 'dumping') maxTilt = Math.max(maxTilt, t.bodyTiltDeg)
    })
    expect(phases.slice(0, 9)).toEqual(['loading', 'leaving', 'backing', 'dumping', 'returning', 'queued', 'positioning', 'reversing', 'loading'])
    expect(maxTilt).toBeGreaterThan(DUMP_TILT_DEG - 1)
  })

  it('fills the body one bucket per pass and empties it at the dump', () => {
    const w = new World(minimalScenario(cycleScenario()), 1)
    const loads: number[] = []
    let emptyAfterDump = false
    run(w, 120, world => {
      const t = world.vehicles.find(v => v.id === 3)
      if (t?.cyclePhase === 'loading' && loads.at(-1) !== t.load) loads.push(t.load)
      if (t?.cyclePhase === 'returning' && t.load === 0) emptyAfterDump = true
    })
    // The second truck starts empty: 0, 1/3, 2/3, 1.
    expect(loads.slice(0, 4).map(l => Math.round(l * 3))).toEqual([0, 1, 2, 3])
    expect(emptyAfterDump).toBe(true)
  })

  it('swings the bucket over the truck when it dumps, and to the face when it digs', () => {
    const toFace = 0, toTruck = -95
    expect(passPose(0.1, toFace, toTruck).swing).toBeCloseTo(toFace)
    expect(passPose(0.56, toFace, toTruck).swing).toBeCloseTo(toTruck)
    // The bucket is curled when loaded and open at the end of the dump.
    expect(passPose(0.61, toFace, toTruck).bucket).toBeGreaterThan(passPose(0.25, toFace, toTruck).bucket + 60)
    const w = new World(minimalScenario(cycleScenario()), 1)
    // Truck 2 starts in the spot with half a load: its next pass dumps at about 0.56 of a pass.
    w.advanceTo(8 * 0.56)
    const e = w.vehicles.find(v => v.id === 1)
    const t = w.vehicles.find(v => v.id === 2)
    if (!e || !t) throw new Error('missing vehicles')
    const bearing = headingOf(t.x - e.x, t.y - e.y)
    expect(Math.abs(angleDiff(e.heading + e.swingDeg, bearing))).toBeLessThan(20)
    expect(e.working).toBe(true)
  })

  it('reverses into the spot from the turn point, with the heading opposite to the travel', () => {
    const w = new World(minimalScenario(cycleScenario()), 1)
    let seen = false, ticks = 0
    run(w, 200, world => {
      const t = world.vehicles.find(v => v.id === 3)
      if (t?.cyclePhase !== 'reversing' || !t.moved) {
        ticks = 0
        return
      }
      expect(t.reverse).toBe(true)
      // The body turns at most 90 degrees per second: check after the first second.
      if (++ticks < TICK_HZ * 1.2) return
      seen = true
      // Travel is toward the spot (north); the truck faces south.
      expect(Math.abs(angleDiff(t.heading, 180))).toBeLessThan(60)
      expect(t.y).toBeGreaterThan(56 - TURN_DISTANCE_M - 1)
    })
    expect(seen).toBe(true)
  })

  it('keeps the trucks apart while they move', () => {
    const w = new World(minimalScenario(cycleScenario()), 1)
    let min = Infinity
    run(w, 300, world => {
      const [a, b] = world.vehicles.filter(v => v.kind !== 'excavator')
      if (a.moved || b.moved) min = Math.min(min, Math.hypot(a.x - b.x, a.y - b.y))
    })
    expect(min).toBeGreaterThan(8)
  })

  it('takes a truck out of the cycle on a command and refuses to move the excavator', () => {
    const w = new World(minimalScenario(cycleScenario()), 1)
    w.advanceTo(2)
    w.sendVehicleTo(2, 0, 0)
    expect(w.vehicles.find(v => v.id === 2)?.cyclePhase).toBeNull()
    expect(() => w.sendVehicleTo(1, 0, 0)).toThrow(WorldError)
    w.advanceTo(30)
    expect(w.vehicles.find(v => v.id === 2)?.cyclePhase).toBeNull()
    // The other truck keeps cycling.
    expect(w.vehicles.find(v => v.id === 3)?.cyclePhase).not.toBeNull()
  })

  it('is deterministic', () => {
    const a = new World(minimalScenario(cycleScenario()), 4), b = new World(minimalScenario(cycleScenario()), 4)
    a.advanceTo(90)
    b.advanceTo(90)
    expect(JSON.stringify(a.snapshot())).toBe(JSON.stringify(b.snapshot()))
    expect(a.snapshot().vehicles.find(v => v.id === 2)?.phase).not.toBeNull()
  })
})

describe('terrain relief', () => {
  const bench = { from: [-50, 100] as [number, number], to: [50, 100] as [number, number], height: 10, bermWidth: 8, faceAngleDeg: 45, count: 2, topDepth: 30 }

  it('gives the bench profile: toe, face, berm, second face, plateau', () => {
    expect(benchProfile(bench, -1)).toBe(0)
    expect(benchProfile(bench, 5)).toBeCloseTo(5)
    expect(benchProfile(bench, 12)).toBeCloseTo(10)
    expect(benchProfile(bench, 18 + 5)).toBeCloseTo(15)
    expect(benchProfile(bench, 18 + 10 + 10)).toBeCloseTo(20)
    expect(benchProfile(bench, 18 + 10 + 31)).toBe(0)
  })

  it('combines benches, ramps and piles in the ground height', () => {
    const terrain = {
      extent: { minX: -60, maxX: 60, minY: -10, maxY: 160 },
      roads: [], berms: [], stockpiles: [],
      benches: [bench],
      ramps: [{ from: [0, 40] as [number, number], to: [0, 100] as [number, number], fromZ: 0, toZ: 6, width: 20, bermHeight: 2.4 }],
      piles: [{ x: -30, y: 40, radius: 10, height: 4, length: 0, rotationDeg: 0, slopeDeg: 37, material: 'waste' as const }],
    }
    expect(groundHeight(terrain, 0, 70)).toBeCloseTo(3)
    expect(groundHeight(terrain, 30, 112)).toBeCloseTo(10)
    expect(groundHeight(terrain, -30, 40)).toBeCloseTo(4)
    expect(pileHeightAt(terrain.piles[0], -30 + 9.8, 40)).toBe(0)
    expect(groundHeight(terrain, 40, 20)).toBe(0)
  })
})

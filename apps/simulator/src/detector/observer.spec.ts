import { observationsSchema } from '@gchub/edge-contract'
import type { Observations } from '@gchub/edge-contract'
import { afterEach, describe, expect, it } from 'vitest'
import { CameraFeeds } from '../runtime/feeds.ts'
import { Simulation } from '../runtime/simulation.ts'
import { observedZones } from '../site/zones.ts'
import { keysIn } from '../site/test-support.ts'
import { minimalScenario } from '../testing/fixtures.ts'
import { OBSERVER_SAMPLE_TICKS, Observer } from './observer.ts'

// Actor ids that cannot be confused with a count.
const SEEN_NO_HELMET = 3141
const SEEN_OK = 3142
const HIDDEN = 3143
const OUTSIDE = 3144

const standing = (id: number, x: number, y: number, extra: Record<string, unknown> = {}) => ({ id, speed: 0, route: { points: [[x, y]] as [number, number][] }, ...extra })

function world() {
  // One camera at the origin that looks north. The zone reaches behind the camera, where a person stands unseen.
  return minimalScenario({
    zones: [{
      id: 'acceso', kind: 'monitoring', contractId: 'Z-P01-ACC',
      contract: { kind: 'monitoring', name: 'Acceso', cameras: ['cam'], eventTypes: ['no_helmet', 'no_vest', 'phone_use'] },
      polygon: [[-10, -3], [10, -3], [10, 30], [-10, 30]],
    }],
    persons: [
      standing(SEEN_NO_HELMET, -1.5, 18, { helmet: false }),
      standing(SEEN_OK, 2, 15),
      standing(HIDDEN, 0, -2.5),
      standing(OUTSIDE, 15, 40),
    ],
  })
}

const open: { dispose(): void }[] = []
afterEach(() => { for (const o of open.splice(0)) o.dispose() })

function rig() {
  const simulation = new Simulation({ scenario: world(), seed: 1, onError: error => { throw error } })
  const feeds = new CameraFeeds(simulation, { width: 640, height: 360 })
  let now = Date.parse('2026-11-10T15:00:00.000Z')
  const periods: Observations[] = []
  let observing = true
  const observer = new Observer({
    pointId: 'P-01',
    simulation,
    zones: () => observedZones(simulation.world),
    clock: () => new Date(now),
    periodSec: 60,
    cameraDown: id => feeds.mode(id).kind === 'down',
    observing: () => observing,
    onPeriod: o => periods.push(o),
    frame: { width: 640, height: 360 },
  })
  open.push(observer, feeds, simulation)
  observer.start({ intervals: false })
  /** Runs `seconds` of world and clock (2 s per sample), then closes the period when it is due. */
  const run = (seconds: number): void => {
    for (let s = 0; s < seconds; s++) {
      for (let t = 0; t < OBSERVER_SAMPLE_TICKS / 2; t++) simulation.stepOnce()
      now += 1000
      observer.poll()
    }
  }
  return { simulation, feeds, observer, periods, run, setObserving: (v: boolean) => { observing = v } }
}

describe('PPE observer', () => {
  it('counts the people the cameras of the zone see, once per period, with their missing PPE', () => {
    const r = rig()
    r.run(60)
    expect(r.periods).toHaveLength(1)
    expect(r.periods[0]).toMatchObject({
      pointId: 'P-01', zoneId: 'Z-P01-ACC', periodStart: '2026-11-10T15:00:00.000Z', periodEnd: '2026-11-10T15:01:00.000Z',
      condition: 'normal', observations: 2, compliant: 1, noHelmet: 1, noVest: 0, dataGap: false,
    })
  })

  it('counts a lapse that starts in the period as noVest, and forgets the marks of the last period', () => {
    const r = rig()
    r.run(60)
    r.run(30)
    r.simulation.world.setPersonFlag(SEEN_OK, 'vest', false)
    r.run(30)
    r.simulation.world.setPersonFlag(SEEN_OK, 'vest', true)
    r.simulation.world.setPersonFlag(SEEN_NO_HELMET, 'helmet', true)
    r.run(60)
    expect(r.periods.map(p => [p.observations, p.compliant, p.noHelmet, p.noVest])).toEqual([[2, 1, 1, 0], [2, 0, 1, 1], [2, 2, 0, 0]])
  })

  it('marks a data gap when a camera of the zone is down or the edge is not observing, and then sees nobody', () => {
    const r = rig()
    r.feeds.setMode('cam', { kind: 'down' })
    r.run(60)
    r.feeds.setMode('cam', { kind: 'normal' })
    r.setObserving(false)
    r.run(60)
    r.setObserving(true)
    r.run(60)
    expect(r.periods.map(p => [p.observations, p.dataGap])).toEqual([[0, true], [2, true], [2, false]])
  })

  it('marks a data gap when the world was paused for most of the period', () => {
    const r = rig()
    let now = Date.parse('2026-11-10T15:00:00.000Z')
    const observer = new Observer({
      pointId: 'P-01', simulation: r.simulation, zones: () => observedZones(r.simulation.world), clock: () => new Date(now), periodSec: 60,
      onPeriod: o => r.periods.push(o), frame: { width: 640, height: 360 },
    })
    open.push(observer)
    observer.start({ intervals: false })
    now += 61_000
    observer.poll()
    expect(r.periods.at(-1)).toMatchObject({ observations: 0, dataGap: true })
  })

  it('emits only counts: valid contract messages with no actor id and no per-person field', () => {
    const r = rig()
    r.run(180)
    expect(r.periods.length).toBe(3)
    for (const period of r.periods) {
      expect(observationsSchema.safeParse(period).success).toBe(true)
      expect(Object.keys(period).sort()).toEqual(['compliant', 'condition', 'dataGap', 'noHelmet', 'noVest', 'observations', 'periodEnd', 'periodStart', 'pointId', 'zoneId'])
      const text = JSON.stringify(period)
      for (const id of [SEEN_NO_HELMET, SEEN_OK, HIDDEN, OUTSIDE]) expect(text).not.toContain(String(id))
      expect(keysIn(period).some(k => /person|track|actor|ids/i.test(k))).toBe(false)
    }
  })

  it('does not send the partial period of the start', () => {
    const r = rig()
    // The clock starts on a boundary: the first period starts now. Move it 10 s past a boundary.
    let now = Date.parse('2026-11-10T15:00:10.000Z')
    const periods: Observations[] = []
    const observer = new Observer({
      pointId: 'P-01', simulation: r.simulation, zones: () => observedZones(r.simulation.world), clock: () => new Date(now), periodSec: 60,
      onPeriod: o => periods.push(o), frame: { width: 640, height: 360 },
    })
    open.push(observer)
    observer.start({ intervals: false })
    expect(observer.periodStart).toBe(Date.parse('2026-11-10T15:01:00.000Z'))
    now += 55_000
    observer.poll()
    expect(periods).toHaveLength(0)
  })
})

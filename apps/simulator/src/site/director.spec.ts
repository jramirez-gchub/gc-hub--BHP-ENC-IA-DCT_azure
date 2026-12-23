import { afterEach, describe, expect, it } from 'vitest'
import { CONDITION_MAP } from '../edge/mapping.ts'
import { HOUR_MS, localParts } from '../faena/time.ts'
import { HELMET_SHARE } from '../history/model.ts'
import { activityFactor, eventsPerHour, nonComplianceRate, observationsPerHour } from '../history/rates.ts'
import type { OtherEventType } from '../history/rates.ts'
import { Simulation } from '../runtime/simulation.ts'
import { Director, DIRECTOR_VISIBILITY_M, SITUATION_KINDS } from './director.ts'
import type { SituationKind } from './director.ts'
import { shippedFaena } from './test-support.ts'
import { contractZones } from './zones.ts'

const open: { dispose(): void }[] = []
afterEach(() => { for (const o of open.splice(0)) o.dispose() })

// 09:00 local time (UTC-3 in November) on a Tuesday: a day shift.
const START = Date.parse('2026-11-10T12:00:00.000Z')

async function run(pointId: string, activity: number, hours: number, seed = 1) {
  const faena = await shippedFaena()
  const point = faena.points.find(p => p.config.pointId === pointId)
  if (point?.scenario == null || point.config.profile === null) throw new Error('not an operating point')
  const simulation = new Simulation({ scenario: point.scenario, seed: 1 })
  let now = START
  const director = new Director({
    pointId, profile: point.config.profile, simulation, zones: () => contractZones(simulation.world), now: () => now, seed, activity,
  })
  open.push(director, simulation)
  let expected = 0
  const trace: string[] = []
  for (let s = 0; s < hours * 3600; s++) {
    simulation.stepOnce()
    now += 1000
    director.update(simulation.world, now)
    // Expected events of this second, from the same rate functions of the history (independent sum).
    const parts = localParts(now)
    const act = activityFactor(parts.hour, parts.weekday)
    const condition = CONDITION_MAP[simulation.world.look.name]
    for (const zone of contractZones(simulation.world)) {
      const zp = point.config.profile.zones[zone.contractId]
      if (zp === undefined) continue
      const lapses = zone.eventTypes.some(t => t === 'no_helmet' || t === 'no_vest') ? observationsPerHour(point.config.profile, zp, act) * nonComplianceRate(point.config.profile, zp, parts.hour, condition, true) : 0
      if (zone.eventTypes.includes('no_helmet')) expected += lapses * HELMET_SHARE / 3600
      if (zone.eventTypes.includes('no_vest')) expected += lapses * (1 - HELMET_SHARE) / 3600
      for (const type of zone.eventTypes) {
        if (type === 'no_helmet' || type === 'no_vest') continue
        expected += eventsPerHour(type as OtherEventType, zone.kind, zp, act) / 3600
      }
    }
    if (s % 600 === 0) trace.push(simulation.world.persons.map(p => `${p.helmet ? 1 : 0}${p.vest ? 1 : 0}${p.phone ? 1 : 0}`).join(''))
  }
  return { director, simulation, expected: expected * activity, trace }
}

const total = (counts: Readonly<Record<SituationKind, number>>): number => SITUATION_KINDS.reduce((sum, k) => sum + counts[k], 0)

describe('director of a live world', () => {
  it('is deterministic: same seed, same clock, same situations and the same world', async () => {
    const a = await run('P-01', 5, 1)
    const b = await run('P-01', 5, 1)
    expect(a.director.started).toEqual(b.director.started)
    expect(a.trace).toEqual(b.trace)
    expect(total(a.director.started)).toBeGreaterThan(0)
    const c = await run('P-01', 5, 1, 2)
    expect(c.trace).not.toEqual(a.trace)
  })

  it('starts situations at the rates of the profile of the point (6 h, activity x10)', async () => {
    const r = await run('P-02', 10, 6)
    const attempted = total(r.director.started) + r.director.skipped
    // Poisson: the count is within 4 standard deviations of the expected value.
    const sigma = Math.sqrt(r.expected)
    expect(r.expected).toBeGreaterThan(30)
    expect(Math.abs(attempted - r.expected)).toBeLessThan(4 * sigma)
    expect(r.director.started.no_helmet + r.director.started.no_vest).toBeGreaterThan(0)
    // Most attempts find a free person; nobody is left in a situation for ever.
    expect(total(r.director.started)).toBeGreaterThan(attempted * 0.6)
  }, 60_000)

  it('starts nothing with SIM_ACTIVITY=0, but the look still follows the time of the site', async () => {
    const r = await run('P-03', 0, 6)
    expect(total(r.director.started)).toBe(0)
    expect(r.director.skipped).toBe(0)
    expect(r.simulation.world.persons.every(p => p.helmet && p.vest && !p.phone)).toBe(true)
    // 15:00 local time (6 h after 09:00): day or a dust episode.
    expect(['day', 'dust']).toContain(r.simulation.world.look.name)
  }, 60_000)

  it('follows the local time of the site: night, dusk and day, with the lit night of the director', async () => {
    const faena = await shippedFaena()
    const point = faena.points.find(p => p.config.pointId === 'P-04')
    if (point?.scenario == null || point.config.profile === null) throw new Error('not an operating point')
    const simulation = new Simulation({ scenario: point.scenario, seed: 1 })
    let now = Date.parse('2026-11-11T02:00:00.000Z') // 23:00 local
    const director = new Director({ pointId: 'P-04', profile: point.config.profile, simulation, zones: () => [], now: () => now, seed: 1, activity: 1 })
    open.push(director, simulation)
    director.update(simulation.world, now)
    expect(simulation.world.look).toEqual({ name: 'night', visibilityM: DIRECTOR_VISIBILITY_M.night })
    now = Date.parse('2026-11-10T22:30:00.000Z') // 19:30 local
    director.update(simulation.world, now)
    expect(simulation.world.look.name).toBe('dusk')
    // The console set a look: the director keeps it for a while.
    simulation.world.setLook('dust', 70)
    director.holdAmbient(now)
    director.update(simulation.world, now + 60_000)
    expect(simulation.world.look.name).toBe('dust')
    director.update(simulation.world, now + 11 * 60_000)
    expect(simulation.world.look.name).toBe('dusk')
    // The dust episodes of a dusty point appear in the afternoon and never at night.
    let dusty = 0
    for (let h = 0; h < 24 * 14; h++) {
      const t = Date.parse('2026-11-01T03:00:00.000Z') + h * HOUR_MS + 20 * 60_000
      const look = director.lookAt(t)
      if (look === 'dust') dusty++
      if (localParts(t).hour >= 20 || localParts(t).hour < 7) expect(look).toBe('night')
    }
    expect(dusty).toBeGreaterThan(0)
  })

  it('puts people back: every flag the director changed is restored when its situation ends', async () => {
    const faena = await shippedFaena()
    const point = faena.points.find(p => p.config.pointId === 'P-01')
    if (point?.scenario == null || point.config.profile === null) throw new Error('not an operating point')
    const simulation = new Simulation({ scenario: point.scenario, seed: 1 })
    const initial = simulation.world.persons.map(p => [p.helmet, p.vest, p.phone])
    let now = START
    let paused = false
    const director = new Director({
      pointId: 'P-01', profile: point.config.profile, simulation, zones: () => contractZones(simulation.world), now: () => now, seed: 3, activity: 20, paused: () => paused,
    })
    open.push(director, simulation)
    for (let s = 0; s < 3600; s++) {
      simulation.stepOnce()
      now += 1000
      director.update(simulation.world, now)
    }
    expect(total(director.started)).toBeGreaterThan(5)
    // A guion pauses the director: no new situation, the running ones still end on time.
    paused = true
    for (let s = 0; s < 900; s++) {
      simulation.stepOnce()
      now += 1000
      director.update(simulation.world, now)
    }
    expect(director.activeCount).toBe(0)
    expect(simulation.world.persons.map(p => [p.helmet, p.vest, p.phone])).toEqual(initial)
  }, 60_000)

  it('leaves alone a person the console commanded', async () => {
    const faena = await shippedFaena()
    const point = faena.points.find(p => p.config.pointId === 'P-02')
    if (point?.scenario == null || point.config.profile === null) throw new Error('not an operating point')
    const simulation = new Simulation({ scenario: point.scenario, seed: 1 })
    let now = START
    const director = new Director({ pointId: 'P-02', profile: point.config.profile, simulation, zones: () => contractZones(simulation.world), now: () => now, seed: 1, activity: 20 })
    open.push(director, simulation)
    for (const person of simulation.world.persons) director.hold(person.id, now)
    for (let s = 0; s < 100; s++) {
      simulation.stepOnce()
      now += 1000
      director.update(simulation.world, now)
    }
    expect(total(director.started)).toBe(0)
    expect(director.skipped).toBeGreaterThan(0)
  })
})

/**
 * "Life" of a live world (Fase 10). A seeded director per operating point issues, at tick boundaries, the same world
 * commands the console uses, so situations happen by themselves at the rates of the statistical profile of the point
 * (the rate functions of the history generator, `src/history/rates.ts`):
 *   - PPE lapses (helmet or vest off for a while, then on again) in the PPE monitoring zones,
 *   - phone use in monitoring zones and in no-phone zones,
 *   - entries into exclusion and restricted zones,
 *   - a pedestrian walking up to a moving vehicle.
 * People go back to their routes and to compliance at the end of each situation.
 * The ambient look follows the real local time of the site (day, dusk from 18 h, night 20 to 07 h) with dust episodes
 * drawn per hour from the dust factor of the point.
 *
 * Determinism: the director lives outside `src/world`. It reads an injected clock and draws from its own seeded
 * stream. Precedence: a running guion pauses it; a person the console commands and the look the console sets are left
 * alone for a while (`hold`, `holdAmbient`).
 * PRIVACY: actor ids stay in the private maps of this module.
 */
import type { EventTypeId } from '@gchub/edge-contract'
import { CONDITION_MAP } from '../edge/mapping.ts'
import type { PointProfile, ZoneProfile } from '../faena/schema.ts'
import { HOUR_MS, localHour, localParts } from '../faena/time.ts'
import { HELMET_SHARE, SITUATION } from '../history/model.ts'
import { between, lognormal, stream } from '../history/random.ts'
import { activityFactor, dustChance, eventsPerHour, lightAt, nonComplianceRate, observationsPerHour } from '../history/rates.ts'
import type { OtherEventType } from '../history/rates.ts'
import type { Logger } from '../runtime/context.ts'
import type { Simulation } from '../runtime/simulation.ts'
import type { LookName } from '../scenario/schema.ts'
import type { Rng } from '../world/rng.ts'
import type { World } from '../world/world.ts'
import { pointInPolygon } from '../world/zones.ts'
import type { ContractZone } from './zones.ts'

export const SITUATION_KINDS = ['no_helmet', 'no_vest', 'phone_use', 'phone_in_prohibited_zone', 'restricted_zone_entry', 'person_vehicle_proximity'] as const
export type SituationKind = (typeof SITUATION_KINDS)[number]

/** The director acts once per second of world time. */
export const DIRECTOR_EVERY_TICKS = 15
/** Length of the part of a situation where the person is in the situation, in seconds. */
export const SITUATION_SEC = { min: 12, max: 180 } as const
/** A person walks about this fast to the place of a situation (m/s): used for the travel part of the duration. */
const WALK_MPS = 1.2
/** Longest gap of the clock that counts as elapsed time (a stall does not cause a burst). */
const MAX_STEP_MS = 60_000
/** A person the console commanded stays out of the director for this long. */
export const HOLD_PERSON_MS = 120_000
/** A look the console set stays for this long. */
export const HOLD_AMBIENT_MS = 600_000
/** Dust episode inside a dusty hour: start minute and length in minutes. */
const DUST_EPISODE_MIN = { startMax: 45, lengthMin: 10, lengthMax: 25 } as const
/**
 * Visibility of the looks the director sets: a night lit by the light towers of the site and a light dust episode.
 * Both stay above the limits where a camera reports "too dark" or "too blurry" (`src/onvif/devices.ts`): the normal
 * night and dust of the site are image conditions of the findings, not camera faults. The console still sets the
 * heavy looks.
 */
export const DIRECTOR_VISIBILITY_M: Readonly<Record<LookName, number>> = { day: 900, dusk: 600, night: 450, dust: 180 }
/** Zone profile of a zone that the manifest does not list (a zone added by `cfg/zones`). */
const NEW_ZONE_PROFILE: ZoneProfile = { traffic: 0.5, nonCompliance: 0.05, eventRate: 1 }

export interface DirectorOptions {
  pointId: string
  profile: PointProfile
  simulation: Simulation
  /** Contract zones of the world now (a `cfg/zones` change applies at once). */
  zones: () => readonly ContractZone[]
  /** Real time in epoch ms (local time of the site follows it). */
  now: () => number
  seed: number
  /** `SIM_ACTIVITY`: rate multiplier. 0 = no situations (the ambient look still follows the time). */
  activity: number
  /** True while a guion runs on this point: no new situation and no look change. */
  paused?: () => boolean
  log?: Logger
}

interface Situation {
  kind: SituationKind
  personId: number
  endsAt: number
  restore: (world: World) => void
}

const PPE: readonly EventTypeId[] = ['no_helmet', 'no_vest']
const OTHER: readonly OtherEventType[] = ['phone_use', 'phone_in_prohibited_zone', 'restricted_zone_entry', 'person_vehicle_proximity']

export class Director {
  readonly #o: DirectorOptions
  readonly #rng: Rng
  readonly #active = new Map<number, Situation>()
  readonly #held = new Map<number, number>()
  readonly #started: Record<SituationKind, number> = { no_helmet: 0, no_vest: 0, phone_use: 0, phone_in_prohibited_zone: 0, restricted_zone_entry: 0, person_vehicle_proximity: 0 }
  readonly #off: (() => void)[] = []
  #skipped = 0
  #last: number | null = null
  #ambientHeldUntil = 0
  #look: LookName | null = null

  constructor(options: DirectorOptions) {
    this.#o = options
    this.#rng = stream(options.seed, options.pointId, 'director')
    this.#off.push(options.simulation.onTick(world => {
      if (world.tick % DIRECTOR_EVERY_TICKS === 0) this.update(world, options.now())
    }))
    // A reset builds new people: the situations and the holds of the old run are gone.
    this.#off.push(options.simulation.onReset(() => {
      this.#active.clear()
      this.#held.clear()
      this.#look = null
    }))
  }

  /** Situations started since the process started, by kind. */
  get started(): Readonly<Record<SituationKind, number>> { return this.#started }
  /** Situations that could not start (no free person, no moving vehicle, or too many at once). */
  get skipped(): number { return this.#skipped }
  get activeCount(): number { return this.#active.size }
  get maxActive(): number { return Math.min(8, Math.max(3, Math.ceil(this.#o.activity * 2))) }

  dispose(): void {
    for (const off of this.#off.splice(0)) off()
  }

  /** The console commanded this person: the director lets it go and leaves it alone for a while. */
  hold(personId: number, now: number = this.#o.now()): void {
    this.#active.delete(personId)
    this.#held.set(personId, now + HOLD_PERSON_MS)
  }

  /** The console set the look: the director keeps it for a while. */
  holdAmbient(now: number = this.#o.now()): void {
    this.#ambientHeldUntil = now + HOLD_AMBIENT_MS
  }

  /** The look the time of the site asks for at `now` (with the dust episodes of the point). */
  lookAt(now: number): LookName {
    const light = lightAt(localHour(now))
    if (light === 'night') return 'night'
    const hourIndex = Math.floor(now / HOUR_MS)
    const rng = stream(this.#o.seed, this.#o.pointId, 'dust', String(hourIndex))
    if (rng() < dustChance(localParts(now).hour, this.#o.profile.dust)) {
      const start = rng() * DUST_EPISODE_MIN.startMax
      const length = between(rng, DUST_EPISODE_MIN.lengthMin, DUST_EPISODE_MIN.lengthMax)
      const minute = (now - hourIndex * HOUR_MS) / 60_000
      if (minute >= start && minute < start + length) return 'dust'
    }
    return light
  }

  /** One step of the director. Public for tests: they pass a world and a fake time. */
  update(world: World, now: number): void {
    const elapsed = this.#last === null ? 0 : Math.max(0, Math.min(MAX_STEP_MS, now - this.#last))
    this.#last = now
    for (const [id, until] of this.#held) if (until <= now) this.#held.delete(id)
    this.#endDue(world, now)
    if (this.#o.paused?.() === true) return
    this.#ambient(world, now)
    if (elapsed > 0) this.#draw(world, now, elapsed)
  }

  #ambient(world: World, now: number): void {
    if (now < this.#ambientHeldUntil) return
    const look = this.lookAt(now)
    if (look === this.#look && world.look.name === look) return
    this.#look = look
    if (world.look.name !== look) world.setLook(look, DIRECTOR_VISIBILITY_M[look])
  }

  #endDue(world: World, now: number): void {
    for (const [id, situation] of [...this.#active]) {
      if (situation.endsAt > now) continue
      this.#active.delete(id)
      try {
        situation.restore(world)
      }
      catch {
        // The person is gone (scenario change): nothing to restore.
      }
    }
  }

  /** One draw per zone and type at every step, in a fixed order: the stream stays aligned whatever happens. */
  #draw(world: World, now: number, elapsedMs: number): void {
    const { profile } = this.#o
    const parts = localParts(now)
    const activity = activityFactor(parts.hour, parts.weekday)
    const condition = CONDITION_MAP[world.look.name]
    const hours = elapsedMs / HOUR_MS
    for (const zone of this.#o.zones()) {
      const zoneProfile = profile.zones[zone.contractId] ?? NEW_ZONE_PROFILE
      const ppe = PPE.some(type => zone.eventTypes.includes(type))
      const lapses = ppe ? observationsPerHour(profile, zoneProfile, activity) * nonComplianceRate(profile, zoneProfile, parts.hour, condition, true) : 0
      const rates: [SituationKind, number][] = [
        ['no_helmet', zone.eventTypes.includes('no_helmet') ? lapses * HELMET_SHARE : 0],
        ['no_vest', zone.eventTypes.includes('no_vest') ? lapses * (1 - HELMET_SHARE) : 0],
        ...OTHER.map((type): [SituationKind, number] => [type, zone.eventTypes.includes(type) ? eventsPerHour(type, zone.kind, zoneProfile, activity) : 0]),
      ]
      for (const [kind, rate] of rates) {
        const u = this.#rng()
        if (rate <= 0 || u >= rate * this.#o.activity * hours) continue
        if (this.#active.size >= this.maxActive || !this.#start(world, now, kind, zone)) this.#skipped++
      }
    }
  }

  /** Free people, nearest to (x, y) first. */
  #free(world: World, x: number, y: number): World['persons'][number][] {
    return world.persons
      .filter(p => !this.#active.has(p.id) && !this.#held.has(p.id))
      .sort((a, b) => Math.hypot(a.x - x, a.y - y) - Math.hypot(b.x - x, b.y - y) || a.id - b.id)
  }

  /** A random point inside the polygon (the center when the draws miss). */
  #inside(polygon: ContractZone['polygon']): [number, number] {
    const xs = polygon.map(p => p[0]), ys = polygon.map(p => p[1])
    const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys)
    for (let i = 0; i < 20; i++) {
      const x = between(this.#rng, minX, maxX), y = between(this.#rng, minY, maxY)
      if (pointInPolygon(polygon, x, y)) return [x, y]
    }
    return [xs.reduce((a, b) => a + b, 0) / xs.length, ys.reduce((a, b) => a + b, 0) / ys.length]
  }

  #duration(): number {
    return Math.min(SITUATION_SEC.max, Math.max(SITUATION_SEC.min, lognormal(this.#rng, SITUATION.medianSec, SITUATION.sigma))) * 1000
  }

  #start(world: World, now: number, kind: SituationKind, zone: ContractZone): boolean {
    let target = this.#inside(zone.polygon)
    if (kind === 'person_vehicle_proximity') {
      const moving = world.vehicles.filter(v => v.moved && v.kind !== 'excavator')
      if (moving.length === 0) return false
      const vehicle = moving.sort((a, b) => Math.hypot(a.x - target[0], a.y - target[1]) - Math.hypot(b.x - target[0], b.y - target[1]) || a.id - b.id)[0]
      if (vehicle === undefined) return false
      // Beside the road, a few meters from the vehicle: close enough to trigger the proximity rule.
      const heading = (vehicle.heading * Math.PI) / 180
      const side = this.#rng() < 0.5 ? -1 : 1
      target = [vehicle.x + Math.cos(heading) * 6 * side, vehicle.y - Math.sin(heading) * 6 * side]
    }
    // People already in the zone need no walk; anyone else must be able to walk (a person with speed 0 stays put).
    const free = this.#free(world, target[0], target[1])
    const inside = kind === 'person_vehicle_proximity' ? [] : free.filter(p => pointInPolygon(zone.polygon, p.x, p.y))
    const candidates = (inside.length > 0 ? inside : free.filter(p => p.speed > 0)).slice(0, 3)
    if (candidates.length === 0) return false
    const person = candidates[Math.min(candidates.length - 1, Math.floor(this.#rng() * candidates.length))]
    if (person === undefined) return false
    const inZone = pointInPolygon(zone.polygon, person.x, person.y)
    const move = kind === 'person_vehicle_proximity' || !inZone
    const travelMs = move ? (Math.hypot(person.x - target[0], person.y - target[1]) / WALK_MPS) * 1000 : 0
    const id = person.id
    let restore: (w: World) => void
    switch (kind) {
      case 'no_helmet':
      case 'no_vest': {
        const flag = kind === 'no_helmet' ? 'helmet' : 'vest'
        if (!person[flag]) return false
        world.setPersonFlag(id, flag, false)
        restore = (w) => {
          w.setPersonFlag(id, flag, true)
          if (move) w.resumeRoute(id)
        }
        break
      }
      case 'phone_use':
      case 'phone_in_prohibited_zone': {
        if (person.phone) return false
        world.setPersonFlag(id, 'phone', true)
        restore = (w) => {
          w.setPersonFlag(id, 'phone', false)
          if (move) w.resumeRoute(id)
        }
        break
      }
      case 'restricted_zone_entry':
      case 'person_vehicle_proximity':
        restore = w => w.resumeRoute(id)
        break
    }
    if (move) world.sendPersonTo(id, target[0], target[1])
    this.#active.set(id, { kind, personId: id, endsAt: now + travelMs + this.#duration(), restore })
    this.#started[kind]++
    return true
  }
}

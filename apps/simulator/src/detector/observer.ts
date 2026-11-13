/**
 * PPE observer of one point (contract v0.2 `observations`, Fase 10). For each PPE monitoring zone (a zone whose
 * contract lists `no_helmet` or `no_vest`) it counts anonymous observations in closed periods (5 min by default):
 * a person seen in the zone by at least one camera of the zone during the period is one observation; it is
 * `noHelmet` or `noVest` when the camera saw the missing item at least once in that period, `compliant` otherwise.
 * `dataGap` is set when a camera of the zone was down, the edge was not observing, or the samples did not cover the
 * period (paused world).
 *
 * Cost: the world is sampled every 2 s. The cameras are rendered (id pass, low resolution) only when a person is
 * inside a monitoring zone, and each camera at most once per sample. Same visibility rule as the detector.
 * PRIVACY: the per-person marks live only in a map of the current period. The map is cleared when the period
 * closes. Only counts leave this module.
 */
import type { Observations } from '@gchub/edge-contract'
import { annotate } from '../render/annotate.ts'
import { renderCamera } from '../render/raster.ts'
import { createRenderTarget } from '../render/target.ts'
import type { RenderTarget } from '../render/target.ts'
import type { Simulation } from '../runtime/simulation.ts'
import { CONDITION_MAP } from '../edge/mapping.ts'
import { TICK_HZ } from '../world/types.ts'
import type { World } from '../world/world.ts'
import { pointInPolygon } from '../world/zones.ts'
import { DETECT_WIDTH, MIN_VISIBLE_PX } from './detector.ts'

/** Sample every 30 ticks: every 2 s of world time. */
export const OBSERVER_SAMPLE_TICKS = 30
export const DEFAULT_OBSERVATION_PERIOD_SEC = 300
/** A period with fewer samples than this share of the expected ones has a data gap. */
const MIN_COVERAGE = 0.5

/** A PPE monitoring zone as the observer needs it. */
export interface ObservedZone {
  /** Id of the zone in the world. */
  simZoneId: string
  /** Id of the zone in the contract. */
  contractId: string
  /** World camera ids that cover the zone. */
  simCameraIds: readonly string[]
}

export interface ObserverOptions {
  pointId: string
  simulation: Simulation
  /** Monitoring zones now. Read at every sample: a `cfg/zones` change applies at once. */
  zones: () => readonly ObservedZone[]
  /** Edge wall clock: period boundaries and times of the message. */
  clock: () => Date
  periodSec?: number
  /** True when the camera gives no picture (feed fault or device down). */
  cameraDown?: (simCameraId: string) => boolean
  /** False while the edge is not running: the period then has a data gap. */
  observing?: () => boolean
  /** Receives every closed period, one message per zone. */
  onPeriod: (observations: Observations) => void
  /** Frame size of the id pass (the detector uses the same width). */
  frame: { width: number, height: number }
}

interface ZoneCount {
  /** Private: marks per person of the current period (key = actor id, valid in this run only). */
  seen: Map<number, { noHelmet: boolean, noVest: boolean }>
  gap: boolean
}

export class Observer {
  readonly #o: Required<Omit<ObserverOptions, 'cameraDown' | 'observing'>> & Pick<ObserverOptions, 'cameraDown' | 'observing'>
  readonly #counts = new Map<string, ZoneCount>()
  readonly #targets = new Map<string, RenderTarget>()
  readonly #detectHeight: number
  readonly #off: (() => void)[] = []
  #periodStart: number | null = null
  #samples = 0
  #gapAll = false
  #timer: ReturnType<typeof setInterval> | null = null

  constructor(options: ObserverOptions) {
    this.#o = { periodSec: DEFAULT_OBSERVATION_PERIOD_SEC, ...options }
    this.#detectHeight = Math.max(1, Math.round((DETECT_WIDTH * options.frame.height) / options.frame.width))
    this.#off.push(options.simulation.onTick(world => {
      if (world.tick % OBSERVER_SAMPLE_TICKS === 0) this.sample(world)
    }))
    // Actor ids are valid only inside one run: forget the marks and flag the period.
    this.#off.push(options.simulation.onReset(() => {
      for (const count of this.#counts.values()) {
        count.seen.clear()
        count.gap = true
      }
    }))
  }

  get periodMs(): number { return this.#o.periodSec * 1000 }

  /** Start of the period being counted, or `null` before the first boundary. */
  get periodStart(): number | null { return this.#periodStart }

  /** The first period starts at the next boundary of the period length (a partial first period is not sent). */
  start(options: { intervals?: boolean } = {}): void {
    const now = this.#o.clock().getTime()
    this.#periodStart = Math.ceil(now / this.periodMs) * this.periodMs
    if (options.intervals !== false && this.#timer === null) {
      this.#timer = setInterval(() => this.poll(), 1000)
      this.#timer.unref()
    }
  }

  dispose(): void {
    if (this.#timer !== null) clearInterval(this.#timer)
    this.#timer = null
    for (const off of this.#off.splice(0)) off()
    this.#counts.clear()
  }

  /** Closes the period when its end is due. Called every second by the timer; tests call it by hand. */
  poll(): void {
    const start = this.#periodStart
    if (start === null) return
    const now = this.#o.clock().getTime()
    if (now < start + this.periodMs) return
    this.#close(start, start + this.periodMs, now >= start + 2 * this.periodMs)
    // After a stall, skip to the period of now: the missed ones were not observed.
    this.#periodStart = Math.floor(now / this.periodMs) * this.periodMs
  }

  /** One sample of the world. Public for tests. */
  sample(world: World): void {
    const start = this.#periodStart
    if (start === null || this.#o.clock().getTime() < start) return
    this.#samples++
    if (this.#o.observing?.() === false) this.#gapAll = true
    const zones = this.#o.zones()
    const inside: { zone: ObservedZone, count: ZoneCount, person: World['persons'][number] }[] = []
    for (const zone of zones) {
      const count = this.#count(zone.contractId)
      const live = zone.simCameraIds.filter(id => world.getCamera(id) !== undefined && this.#o.cameraDown?.(id) !== true)
      if (live.length < zone.simCameraIds.length) count.gap = true
      const polygon = world.zones.find(z => z.id === zone.simZoneId)?.polygon
      if (polygon === undefined || live.length === 0) continue
      for (const person of world.persons) {
        if (pointInPolygon(polygon, person.x, person.y)) inside.push({ zone, count, person })
      }
    }
    if (inside.length === 0) return
    const views = new Map<string, Map<number, number>>()
    const visible = (cameraId: string, personId: number): number => {
      let view = views.get(cameraId)
      if (view === undefined) {
        let target = this.#targets.get(cameraId)
        if (target === undefined) {
          target = createRenderTarget(DETECT_WIDTH, this.#detectHeight)
          this.#targets.set(cameraId, target)
        }
        renderCamera(world, cameraId, target, { osd: false })
        view = new Map(annotate(target).map(a => [a.id, a.visiblePx]))
        views.set(cameraId, view)
      }
      return view.get(personId) ?? 0
    }
    for (const { zone, count, person } of inside) {
      const seen = zone.simCameraIds.some(id => world.getCamera(id) !== undefined && this.#o.cameraDown?.(id) !== true && visible(id, person.id) >= MIN_VISIBLE_PX)
      if (!seen) continue
      const mark = count.seen.get(person.id) ?? { noHelmet: false, noVest: false }
      mark.noHelmet ||= !person.helmet
      mark.noVest ||= !person.vest
      count.seen.set(person.id, mark)
    }
  }

  #count(contractId: string): ZoneCount {
    let count = this.#counts.get(contractId)
    if (count === undefined) {
      count = { seen: new Map(), gap: false }
      this.#counts.set(contractId, count)
    }
    return count
  }

  #close(start: number, end: number, stalled: boolean): void {
    const expected = (this.#o.periodSec * TICK_HZ) / OBSERVER_SAMPLE_TICKS
    const thin = this.#samples < expected * MIN_COVERAGE
    const condition = CONDITION_MAP[this.#o.simulation.world.look.name]
    for (const zone of this.#o.zones()) {
      const count = this.#count(zone.contractId)
      let noHelmet = 0
      let noVest = 0
      let compliant = 0
      for (const mark of count.seen.values()) {
        if (mark.noHelmet) noHelmet++
        if (mark.noVest) noVest++
        if (!mark.noHelmet && !mark.noVest) compliant++
      }
      const observations = count.seen.size
      this.#o.onPeriod({
        pointId: this.#o.pointId,
        zoneId: zone.contractId,
        periodStart: new Date(start).toISOString(),
        periodEnd: new Date(end).toISOString(),
        condition,
        observations,
        compliant,
        noHelmet,
        noVest,
        dataGap: count.gap || this.#gapAll || thin || stalled,
      })
    }
    // Forget every mark: the next period starts with nobody seen.
    this.#counts.clear()
    this.#samples = 0
    this.#gapAll = false
  }
}

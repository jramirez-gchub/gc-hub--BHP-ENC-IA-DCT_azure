/**
 * Real-time runner of a World: 15 ticks per second. It is the only part of the simulator core that reads
 * the wall clock. `src/world` and `src/render` stay deterministic.
 * JavaScript is single-threaded: a command sent to `simulation.world` between two ticks is applied
 * before the next tick. No queue is needed.
 */
import type { Scenario } from '../scenario/schema.ts'
import { TICK_HZ } from '../world/types.ts'
import { World } from '../world/world.ts'

export type WorldListener = (world: World) => void

export interface SimulationOptions {
  scenario: Scenario
  seed: number
  /** Monotonic clock in milliseconds. Tests inject a fake clock. */
  now?: () => number
  /** Maximum number of ticks that run in one timer callback after a stall. The rest are dropped. */
  maxCatchUpTicks?: number
  /** Receives the error of a listener. A listener that throws never stops the loop. */
  onError?: (error: unknown) => void
}

const PERIOD_MS = 1000 / TICK_HZ

export class Simulation {
  #world: World
  #scenario: Scenario
  #seed: number
  readonly #now: () => number
  readonly #maxCatchUp: number
  readonly #onError: (error: unknown) => void
  readonly #tickListeners = new Set<WorldListener>()
  readonly #resetListeners = new Set<WorldListener>()
  #timer: ReturnType<typeof setTimeout> | null = null
  #nextDue = 0

  constructor(options: SimulationOptions) {
    this.#scenario = options.scenario
    this.#seed = options.seed
    this.#now = options.now ?? (() => performance.now())
    this.#maxCatchUp = options.maxCatchUpTicks ?? 3
    this.#onError = options.onError ?? (error => console.error(error))
    this.#world = new World(options.scenario, options.seed)
  }

  /** The current world. `reset` replaces it: do not keep a reference across a reset. */
  get world(): World { return this.#world }
  get scenario(): Scenario { return this.#scenario }
  get seed(): number { return this.#seed }
  get running(): boolean { return this.#timer !== null }

  /** Starts the real-time loop. No effect if it is already running. */
  start(): void {
    if (this.#timer !== null) return
    this.#nextDue = this.#now() + PERIOD_MS
    this.#schedule()
  }

  /** Stops the loop. The world keeps its state. */
  pause(): void {
    if (this.#timer !== null) clearTimeout(this.#timer)
    this.#timer = null
  }

  /** Runs one tick now and notifies the tick listeners. */
  stepOnce(): void {
    this.#world.step()
    this.#emit(this.#tickListeners)
  }

  /** Builds a new world from the scenario (the current one by default). The loop keeps its state. */
  reset(scenario: Scenario = this.#scenario, seed: number = this.#seed): void {
    this.#scenario = scenario
    this.#seed = seed
    this.#world = new World(scenario, seed)
    this.#emit(this.#resetListeners)
  }

  /** Called after every tick. Returns the function that removes the listener. */
  onTick(listener: WorldListener): () => void {
    this.#tickListeners.add(listener)
    return () => { this.#tickListeners.delete(listener) }
  }

  /** Called after every reset, with the new world. Returns the function that removes the listener. */
  onReset(listener: WorldListener): () => void {
    this.#resetListeners.add(listener)
    return () => { this.#resetListeners.delete(listener) }
  }

  dispose(): void {
    this.pause()
    this.#tickListeners.clear()
    this.#resetListeners.clear()
  }

  #schedule(): void {
    const wait = Math.max(0, this.#nextDue - this.#now())
    this.#timer = setTimeout(() => this.#onTimer(), wait)
  }

  #onTimer(): void {
    if (this.#timer === null) return
    let ran = 0
    while (this.#now() >= this.#nextDue && ran < this.#maxCatchUp) {
      this.stepOnce()
      this.#nextDue += PERIOD_MS
      ran++
      if (this.#timer === null) return // a listener paused the loop
    }
    // Still late after the catch-up limit: drop the missed ticks instead of running a burst.
    if (this.#now() >= this.#nextDue) this.#nextDue = this.#now() + PERIOD_MS
    this.#schedule()
  }

  #emit(listeners: Set<WorldListener>): void {
    for (const listener of [...listeners]) {
      try {
        listener(this.#world)
      }
      catch (error) {
        this.#onError(error)
      }
    }
  }
}

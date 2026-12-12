/**
 * Full-resolution frames of the cameras, on demand. A camera is rendered on a tick only if it has at
 * least one subscriber (video publisher, evidence recorder, console preview). Subscribers of the same
 * camera share one render.
 */
import { renderCamera } from '../render/raster.ts'
import type { RenderTarget } from '../render/target.ts'
import { createRenderTarget } from '../render/target.ts'
import type { World } from '../world/world.ts'
import type { Simulation } from './simulation.ts'

/**
 * The frame buffer is reused on the next tick: copy the bytes that you keep. `renderedTick` is the world tick at
 * which the frame was drawn: in the `freeze` and `slow` modes a repeated frame keeps the tick of its render.
 */
export type FrameListener = (frame: RenderTarget, world: World, renderedTick: number) => void

/**
 * Fault modes of a camera feed (Fase 7). `down`: no frames at all and the raw server refuses the camera, so the
 * encoder ends and the RTSP stream goes away. `freeze`: the last frame is sent again on every tick. `slow`: a new
 * frame every `divisor` ticks, the previous one in between (the stream keeps its rate, the picture its slowness).
 */
export type FeedMode = { kind: 'normal' } | { kind: 'down' } | { kind: 'freeze' } | { kind: 'slow', divisor: number }

export interface CameraFeedsOptions {
  width: number
  height: number
  onError?: (error: unknown) => void
}

export class CameraFeeds {
  readonly width: number
  readonly height: number
  readonly #listeners = new Map<string, Set<FrameListener>>()
  readonly #targets = new Map<string, RenderTarget>()
  readonly #renderTicks = new Map<string, number>()
  readonly #simulation: Simulation
  readonly #onError: (error: unknown) => void
  readonly #offTick: () => void
  readonly #modes = new Map<string, FeedMode>()
  readonly #counters = new Map<string, number>()
  readonly #modeListeners = new Set<(cameraId: string, mode: FeedMode) => void>()

  constructor(simulation: Simulation, options: CameraFeedsOptions) {
    this.width = options.width
    this.height = options.height
    this.#onError = options.onError ?? (error => console.error(error))
    this.#simulation = simulation
    this.#offTick = simulation.onTick(world => this.#render(world))
  }

  /** Subscribes to the frames of a camera. Returns the function that ends the subscription. */
  subscribe(cameraId: string, listener: FrameListener): () => void {
    let set = this.#listeners.get(cameraId)
    if (!set) {
      set = new Set()
      this.#listeners.set(cameraId, set)
    }
    set.add(listener)
    return () => {
      const current = this.#listeners.get(cameraId)
      if (!current) return
      current.delete(listener)
      if (current.size === 0) {
        this.#listeners.delete(cameraId)
        this.#targets.delete(cameraId)
        this.#renderTicks.delete(cameraId)
      }
    }
  }

  /** The current world of the simulation (a reset replaces it). */
  get world(): World {
    return this.#simulation.world
  }

  /** Called after every reset of the simulation. Returns the function that removes the listener. */
  onReset(listener: () => void): () => void {
    return this.#simulation.onReset(() => listener())
  }

  /** Sets a fault mode. `normal` clears it. Deterministic: it acts on the next tick. */
  setMode(cameraId: string, mode: FeedMode): void {
    if (mode.kind === 'normal') this.#modes.delete(cameraId)
    else this.#modes.set(cameraId, mode)
    this.#counters.delete(cameraId)
    for (const listener of [...this.#modeListeners]) listener(cameraId, mode)
  }

  mode(cameraId: string): FeedMode {
    return this.#modes.get(cameraId) ?? { kind: 'normal' }
  }

  /** Called when a fault mode changes. Returns the function that removes the listener. */
  onModeChange(listener: (cameraId: string, mode: FeedMode) => void): () => void {
    this.#modeListeners.add(listener)
    return () => { this.#modeListeners.delete(listener) }
  }

  subscriberCount(cameraId: string): number {
    return this.#listeners.get(cameraId)?.size ?? 0
  }

  /** Cameras that are rendered on every tick now. */
  activeCameras(): string[] {
    return [...this.#listeners.keys()]
  }

  dispose(): void {
    this.#offTick()
    this.#listeners.clear()
    this.#targets.clear()
    this.#renderTicks.clear()
  }

  #render(world: World): void {
    for (const [cameraId, listeners] of this.#listeners) {
      // A camera that was removed from the world keeps its subscribers and gets no frames.
      if (!world.cameras.some(camera => camera.id === cameraId)) continue
      const mode = this.#modes.get(cameraId)
      if (mode?.kind === 'down') continue
      let target = this.#targets.get(cameraId)
      const fresh = target === undefined
      if (!target) {
        target = createRenderTarget(this.width, this.height)
        this.#targets.set(cameraId, target)
      }
      let repeat = false
      if (!fresh && mode?.kind === 'freeze') repeat = true
      else if (!fresh && mode?.kind === 'slow') {
        const count = this.#counters.get(cameraId) ?? 0
        this.#counters.set(cameraId, count + 1)
        repeat = count % mode.divisor !== 0
      }
      if (!repeat) {
        renderCamera(world, cameraId, target, { osd: true })
        this.#renderTicks.set(cameraId, world.tick)
      }
      const renderedTick = this.#renderTicks.get(cameraId) ?? world.tick
      for (const listener of [...listeners]) {
        try {
          listener(target, world, renderedTick)
        }
        catch (error) {
          this.#onError(error)
        }
      }
    }
  }
}

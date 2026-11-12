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

/** The frame buffer is reused on the next tick: copy the bytes that you keep. */
export type FrameListener = (frame: RenderTarget, world: World) => void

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
  readonly #onError: (error: unknown) => void
  readonly #offTick: () => void

  constructor(simulation: Simulation, options: CameraFeedsOptions) {
    this.width = options.width
    this.height = options.height
    this.#onError = options.onError ?? (error => console.error(error))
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
      }
    }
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
  }

  #render(world: World): void {
    for (const [cameraId, listeners] of this.#listeners) {
      // A camera that was removed from the world keeps its subscribers and gets no frames.
      if (!world.cameras.some(camera => camera.id === cameraId)) continue
      let target = this.#targets.get(cameraId)
      if (!target) {
        target = createRenderTarget(this.width, this.height)
        this.#targets.set(cameraId, target)
      }
      renderCamera(world, cameraId, target, { osd: true })
      for (const listener of [...listeners]) {
        try {
          listener(target, world)
        }
        catch (error) {
          this.#onError(error)
        }
      }
    }
  }
}

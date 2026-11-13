/**
 * On-demand raw previews of the world. They bypass `CameraFeeds`: one cached 16:9 target per width.
 * The requested width snaps up to one of a few fixed widths, so the cache is bounded (5 targets, about 4 MiB).
 */
import { cameraView } from '../render/camera.ts'
import type { CameraPose } from '../render/camera.ts'
import { renderCamera, renderPose } from '../render/raster.ts'
import { createRenderTarget } from '../render/target.ts'
import type { RenderTarget } from '../render/target.ts'
import type { World } from '../world/world.ts'

export interface RawFrame {
  width: number
  height: number
  /** A copy: safe to keep after the next render. */
  rgba: Buffer
}

/** Widths that a preview can have. A request snaps to the smallest one that is not below it. */
export const PREVIEW_WIDTHS = [160, 320, 480, 640, 960] as const

export function snapPreviewWidth(width: number): number {
  return PREVIEW_WIDTHS.find(w => w >= width) ?? PREVIEW_WIDTHS[PREVIEW_WIDTHS.length - 1] as number
}

export class PreviewRenderer {
  readonly #targets = new Map<number, RenderTarget>()

  #target(requested: number): RenderTarget {
    const width = snapPreviewWidth(requested)
    let target = this.#targets.get(width)
    if (!target) {
      target = createRenderTarget(width, Math.round((width * 9) / 16))
      this.#targets.set(width, target)
    }
    return target
  }

  camera(world: World, cameraId: string, width: number): RawFrame {
    const target = this.#target(width)
    renderCamera(world, cameraId, target, { osd: true })
    return copy(target)
  }

  view(world: World, pose: CameraPose, width: number): RawFrame {
    const target = this.#target(width)
    // Touch the view math early so an invalid pose fails before drawing.
    cameraView(pose, target.width, target.height)
    renderPose(world, pose, 'VISTA LIBRE', target, { osd: false })
    return copy(target)
  }
}

function copy(target: RenderTarget): RawFrame {
  return { width: target.width, height: target.height, rgba: Buffer.from(target.rgba) }
}

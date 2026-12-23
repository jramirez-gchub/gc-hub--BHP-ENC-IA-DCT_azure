/** Frame buffers of one camera: color, depth and actor id per pixel. */

export interface RenderTarget {
  readonly width: number
  readonly height: number
  /** RGBA, 4 bytes per pixel, row by row from the top-left corner. */
  readonly rgba: Uint8Array
  /** The same memory as `rgba`, one packed pixel per element (little-endian ABGR). */
  readonly px: Uint32Array
  /** 1 / depth per pixel (0 = nothing drawn). Larger is nearer. */
  readonly zbuf: Float32Array
  /** Actor id per pixel (persons and vehicles), 0 elsewhere. */
  readonly ids: Uint16Array
  /**
   * Box of the pixels with a non-zero id, kept by the renderer: [valid, minX, minY, maxX, maxY]. `valid` = 1 when
   * the renderer wrote the ids; 0 means unknown (for example after a manual write) and readers scan everything.
   */
  readonly idBox: Int32Array
}

const MAX_SIDE = 4096
const LITTLE_ENDIAN = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1

export function createRenderTarget(width: number, height: number): RenderTarget {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || width > MAX_SIDE || height > MAX_SIDE) {
    throw new RangeError(`width and height must be integers from 1 to ${MAX_SIDE}`)
  }
  if (!LITTLE_ENDIAN) throw new Error('the renderer needs a little-endian platform')
  const rgba = new Uint8Array(width * height * 4)
  return {
    width,
    height,
    rgba,
    px: new Uint32Array(rgba.buffer),
    zbuf: new Float32Array(width * height),
    ids: new Uint16Array(width * height),
    idBox: new Int32Array(5),
  }
}

/** Packs an RGB color (0 to 255, any number) into one opaque pixel. */
export function packRgb(r: number, g: number, b: number): number {
  return ((255 << 24) | ((b & 255) << 16) | ((g & 255) << 8) | (r & 255)) >>> 0
}

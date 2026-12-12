/**
 * Frame code: a row of black and white cells drawn into the video of a coded stream (`/raw/<camera>?code=1`). It
 * names the tick at which the frame was rendered, so a consumer that sees the frame late can ask the truth route
 * for that exact tick. Pure functions; the geometry is shared with the Python test double through
 * `apps/edge/dev/visionkit_standin/tests/frame_code_vectors.json` (parity test in `frame-code.spec.ts`).
 *
 * Layout, most significant bit first: sync `1010`, 16 bits of `tick mod 65536`, CRC-8 (polynomial 0x07, init 0x00)
 * over the 2 tick bytes, high byte first. Bit 1 = white, bit 0 = black. A black quiet border of 1 cell surrounds
 * the row. The code sits in the OSD strip, between the word SIMULADO and the time (no overlap at 1280 x 720 and
 * 640 x 360).
 */

export const FRAME_CODE_CELLS = 28
export const FRAME_CODE_SYNC = [1, 0, 1, 0] as const
/** Cell side = max(MIN, floor(width / DIVISOR + 0.5)) pixels: 8 px at 1280. */
export const FRAME_CODE_CELL_DIVISOR = 160
export const FRAME_CODE_CELL_MIN = 4
/** Top-left corner of the first data cell (not of the quiet border), as fractions of the frame width and height. */
export const FRAME_CODE_X0_FRACTION = 0.6
export const FRAME_CODE_Y0_FRACTION = 0.0125
const TICK_SPACE = 65536

export interface FrameCodeGeometry {
  /** Cell side in pixels. */
  cell: number
  /** Top-left pixel of the first data cell. */
  x0: number
  y0: number
}

const roundHalfUp = (v: number): number => Math.floor(v + 0.5)

export function frameCodeGeometry(width: number, height: number): FrameCodeGeometry {
  return {
    cell: Math.max(FRAME_CODE_CELL_MIN, roundHalfUp(width / FRAME_CODE_CELL_DIVISOR)),
    x0: roundHalfUp(width * FRAME_CODE_X0_FRACTION),
    y0: roundHalfUp(height * FRAME_CODE_Y0_FRACTION),
  }
}

/** CRC-8, polynomial 0x07, initial value 0x00, no reflection, no final XOR. */
export function crc8(bytes: readonly number[]): number {
  let crc = 0
  for (const byte of bytes) {
    crc ^= byte & 0xff
    for (let k = 0; k < 8; k++) crc = crc & 0x80 ? ((crc << 1) ^ 0x07) & 0xff : (crc << 1) & 0xff
  }
  return crc
}

/** The 28 bits of the code of `tick` (a non-negative integer; only `tick mod 65536` is coded). */
export function encodeFrameCode(tick: number): number[] {
  if (!Number.isSafeInteger(tick) || tick < 0) throw new RangeError('tick must be a non-negative integer')
  const t = tick % TICK_SPACE
  const hi = t >> 8, lo = t & 0xff
  const crc = crc8([hi, lo])
  const bits: number[] = [...FRAME_CODE_SYNC]
  for (let k = 15; k >= 0; k--) bits.push((t >> k) & 1)
  for (let k = 7; k >= 0; k--) bits.push((crc >> k) & 1)
  return bits
}

function checkSize(rgba: Uint8Array, width: number, height: number): void {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || rgba.length !== width * height * 4) {
    throw new RangeError('rgba does not match width and height')
  }
}

function fillRect(rgba: Uint8Array, width: number, height: number, x: number, y: number, w: number, h: number, value: number): void {
  const xa = Math.max(0, x), xb = Math.min(width, x + w)
  const ya = Math.max(0, y), yb = Math.min(height, y + h)
  for (let py = ya; py < yb; py++) {
    for (let px = xa; px < xb; px++) {
      const o = (py * width + px) * 4
      rgba[o] = value; rgba[o + 1] = value; rgba[o + 2] = value; rgba[o + 3] = 255
    }
  }
}

/** The pixel rectangle that `drawFrameCode` may change, quiet border included: [x, y, width, height]. */
export function frameCodeRect(width: number, height: number): [number, number, number, number] {
  const { cell, x0, y0 } = frameCodeGeometry(width, height)
  return [x0 - cell, y0 - cell, (FRAME_CODE_CELLS + 2) * cell, 3 * cell]
}

/** Draws the code of `tick` into an RGBA buffer. Changes only the pixels of `frameCodeRect` (clipped to the frame). */
export function drawFrameCode(rgba: Uint8Array, width: number, height: number, tick: number): void {
  checkSize(rgba, width, height)
  const bits = encodeFrameCode(tick)
  const { cell, x0, y0 } = frameCodeGeometry(width, height)
  const [rx, ry, rw, rh] = frameCodeRect(width, height)
  fillRect(rgba, width, height, rx, ry, rw, rh, 0)
  bits.forEach((bit, k) => {
    if (bit === 1) fillRect(rgba, width, height, x0 + k * cell, y0, cell, cell, 255)
  })
}

/**
 * Reads the code back (tests and diagnostics). Averages the luma of the inner half of each cell and thresholds it
 * at 128. Returns `tick mod 65536`, or null when the sync or the CRC does not match.
 */
export function readFrameCode(rgba: Uint8Array, width: number, height: number): number | null {
  checkSize(rgba, width, height)
  const { cell, x0, y0 } = frameCodeGeometry(width, height)
  const inset = Math.floor(cell / 4)
  const bits: number[] = []
  for (let k = 0; k < FRAME_CODE_CELLS; k++) {
    const xa = x0 + k * cell + inset, xb = x0 + (k + 1) * cell - inset
    const ya = y0 + inset, yb = y0 + cell - inset
    if (xa < 0 || ya < 0 || xb > width || yb > height) return null
    let sum = 0, n = 0
    for (let py = ya; py < yb; py++) {
      for (let px = xa; px < xb; px++) {
        const o = (py * width + px) * 4
        sum += 0.299 * (rgba[o] ?? 0) + 0.587 * (rgba[o + 1] ?? 0) + 0.114 * (rgba[o + 2] ?? 0)
        n++
      }
    }
    bits.push(sum / n >= 128 ? 1 : 0)
  }
  if (FRAME_CODE_SYNC.some((b, k) => bits[k] !== b)) return null
  let tick = 0
  for (let k = 4; k < 20; k++) tick = (tick << 1) | (bits[k] ?? 0)
  let crc = 0
  for (let k = 20; k < 28; k++) crc = (crc << 1) | (bits[k] ?? 0)
  return crc8([tick >> 8, tick & 0xff]) === crc ? tick : null
}

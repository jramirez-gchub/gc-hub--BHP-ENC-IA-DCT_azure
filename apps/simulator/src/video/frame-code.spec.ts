import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { textWidth } from '../render/osd.ts'
import {
  crc8, drawFrameCode, encodeFrameCode, FRAME_CODE_CELL_DIVISOR, FRAME_CODE_CELL_MIN, FRAME_CODE_CELLS, FRAME_CODE_X0_FRACTION,
  FRAME_CODE_Y0_FRACTION, frameCodeGeometry, frameCodeRect, readFrameCode,
} from './frame-code.ts'

const VECTORS = fileURLToPath(new URL('../../../edge/dev/visionkit_standin/tests/frame_code_vectors.json', import.meta.url))

interface Vectors {
  cells: number
  sync: string
  crc: { polynomial: number, init: number }
  quietCells: number
  cellDivisor: number
  cellMin: number
  x0Fraction: number
  y0Fraction: number
  reference: { width: number, height: number, cell: number, x0: number, y0: number, rect: number[] }
  cases: { tick: number, bits: string }[]
}

/** A frame filled with a mid grey and some noise, so that black and white cells are not the background. */
function frame(width: number, height: number): Uint8Array {
  const rgba = new Uint8Array(width * height * 4)
  for (let i = 0; i < rgba.length; i++) rgba[i] = (i * 37) % 200 + 20
  return rgba
}

describe('frame code', () => {
  it('CRC-8 (poly 0x07, init 0) matches the standard check value', () => {
    // CRC-8/SMBUS check value of the ASCII string "123456789".
    expect(crc8([...Buffer.from('123456789')])).toBe(0xf4)
  })

  it.each([[1280, 720], [640, 360], [1920, 1080]])('encode, draw and read give the tick back at %ix%i', (w, h) => {
    for (const tick of [0, 1, 255, 256, 4500, 65535, 65536, 70001]) {
      const rgba = frame(w, h)
      drawFrameCode(rgba, w, h, tick)
      expect(readFrameCode(rgba, w, h)).toBe(tick % 65536)
    }
  })

  it('rejects a damaged CRC, a damaged sync and a frame without a code', () => {
    const w = 1280, h = 720
    const rgba = frame(w, h)
    expect(readFrameCode(rgba, w, h)).toBeNull()
    drawFrameCode(rgba, w, h, 1234)
    const { cell, x0, y0 } = frameCodeGeometry(w, h)
    const flip = (k: number): void => {
      for (let py = y0; py < y0 + cell; py++) {
        for (let px = x0 + k * cell; px < x0 + (k + 1) * cell; px++) {
          const o = (py * w + px) * 4
          for (let c = 0; c < 3; c++) rgba[o + c] = 255 - (rgba[o + c] ?? 0)
        }
      }
    }
    flip(27) // last CRC bit
    expect(readFrameCode(rgba, w, h)).toBeNull()
    flip(27)
    expect(readFrameCode(rgba, w, h)).toBe(1234)
    flip(10) // a tick bit: the CRC no longer matches
    expect(readFrameCode(rgba, w, h)).toBeNull()
    flip(10)
    flip(1) // sync
    expect(readFrameCode(rgba, w, h)).toBeNull()
  })

  it('changes only the pixels of the code rectangle', () => {
    for (const [w, h] of [[1280, 720], [640, 360]] as const) {
      const before = frame(w, h)
      const after = Uint8Array.from(before)
      drawFrameCode(after, w, h, 40321)
      const [rx, ry, rw, rh] = frameCodeRect(w, h)
      let changedOutside = 0, changedInside = 0
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const o = (y * w + x) * 4
          const changed = before[o] !== after[o] || before[o + 1] !== after[o + 1] || before[o + 2] !== after[o + 2] || before[o + 3] !== after[o + 3]
          const inside = x >= rx && x < rx + rw && y >= ry && y < ry + rh
          if (changed && inside) changedInside++
          if (changed && !inside) changedOutside++
        }
      }
      expect(changedOutside).toBe(0)
      expect(changedInside).toBeGreaterThan(0)
    }
  })

  it('stays inside the OSD strip, between SIMULADO and the time, at 1280x720 and 640x360', () => {
    for (const [w, h, scale] of [[1280, 720, 2], [640, 360, 1]] as const) {
      const [rx, ry, rw, rh] = frameCodeRect(w, h)
      const pad = 3 * scale
      const strip = 7 * scale + 2 * pad
      const markEnd = Math.floor((w - textWidth('SIMULADO', scale)) / 2) + textWidth('SIMULADO', scale)
      const timeStart = w - pad - textWidth('2026-11-12 08:00:00', scale)
      expect(ry).toBeGreaterThanOrEqual(0)
      expect(ry + rh).toBeLessThanOrEqual(strip)
      expect(rx).toBeGreaterThan(markEnd)
      expect(rx + rw).toBeLessThan(timeStart)
    }
  })

  it('rejects a negative or fractional tick and a buffer of the wrong size', () => {
    expect(() => encodeFrameCode(-1)).toThrow(RangeError)
    expect(() => encodeFrameCode(1.5)).toThrow(RangeError)
    expect(() => drawFrameCode(new Uint8Array(10), 1280, 720, 1)).toThrow(RangeError)
  })

  it('parity: the shared vectors of the Python test double give the same geometry and bits', () => {
    const v = JSON.parse(readFileSync(VECTORS, 'utf8')) as Vectors
    expect(v.cells).toBe(FRAME_CODE_CELLS)
    expect(v.sync).toBe('1010')
    expect(v.crc).toEqual({ polynomial: 7, init: 0 })
    expect(v.quietCells).toBe(1)
    expect(v.cellDivisor).toBe(FRAME_CODE_CELL_DIVISOR)
    expect(v.cellMin).toBe(FRAME_CODE_CELL_MIN)
    expect(v.x0Fraction).toBe(FRAME_CODE_X0_FRACTION)
    expect(v.y0Fraction).toBe(FRAME_CODE_Y0_FRACTION)
    const { width, height } = v.reference
    expect(frameCodeGeometry(width, height)).toEqual({ cell: v.reference.cell, x0: v.reference.x0, y0: v.reference.y0 })
    expect(frameCodeRect(width, height)).toEqual(v.reference.rect)
    expect(v.cases.length).toBeGreaterThanOrEqual(6)
    for (const tick of [0, 1, 65535, 65536]) expect(v.cases.some(c => c.tick === tick)).toBe(true)
    for (const c of v.cases) expect(encodeFrameCode(c.tick).join('')).toBe(c.bits)
  })
})

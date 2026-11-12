/**
 * On-screen display: camera label, simulated time and the word SIMULADO on a dark strip at the top.
 * Embedded 5x7 bitmap font, no font files. Writes only the color buffer, never the id buffer.
 */
import { packRgb } from './target.ts'
import type { RenderTarget } from './target.ts'

const GLYPH_ROWS: Readonly<Record<string, string>> = {
  '0': '01110 10001 10011 10101 11001 10001 01110',
  '1': '00100 01100 00100 00100 00100 00100 01110',
  '2': '01110 10001 00001 00010 00100 01000 11111',
  '3': '11111 00010 00100 00010 00001 10001 01110',
  '4': '00010 00110 01010 10010 11111 00010 00010',
  '5': '11111 10000 11110 00001 00001 10001 01110',
  '6': '00110 01000 10000 11110 10001 10001 01110',
  '7': '11111 00001 00010 00100 01000 01000 01000',
  '8': '01110 10001 10001 01110 10001 10001 01110',
  '9': '01110 10001 10001 01111 00001 00010 01100',
  'A': '01110 10001 10001 11111 10001 10001 10001',
  'B': '11110 10001 10001 11110 10001 10001 11110',
  'C': '01110 10001 10000 10000 10000 10001 01110',
  'D': '11100 10010 10001 10001 10001 10010 11100',
  'E': '11111 10000 10000 11110 10000 10000 11111',
  'F': '11111 10000 10000 11110 10000 10000 10000',
  'G': '01110 10001 10000 10111 10001 10001 01111',
  'H': '10001 10001 10001 11111 10001 10001 10001',
  'I': '01110 00100 00100 00100 00100 00100 01110',
  'J': '00111 00010 00010 00010 00010 10010 01100',
  'K': '10001 10010 10100 11000 10100 10010 10001',
  'L': '10000 10000 10000 10000 10000 10000 11111',
  'M': '10001 11011 10101 10101 10001 10001 10001',
  'N': '10001 10001 11001 10101 10011 10001 10001',
  'O': '01110 10001 10001 10001 10001 10001 01110',
  'P': '11110 10001 10001 11110 10000 10000 10000',
  'Q': '01110 10001 10001 10001 10101 10010 01101',
  'R': '11110 10001 10001 11110 10100 10010 10001',
  'S': '01111 10000 10000 01110 00001 00001 11110',
  'T': '11111 00100 00100 00100 00100 00100 00100',
  'U': '10001 10001 10001 10001 10001 10001 01110',
  'V': '10001 10001 10001 10001 10001 01010 00100',
  'W': '10001 10001 10001 10101 10101 10101 01010',
  'X': '10001 10001 01010 00100 01010 10001 10001',
  'Y': '10001 10001 10001 01010 00100 00100 00100',
  'Z': '11111 00001 00010 00100 01000 10000 11111',
  ' ': '00000 00000 00000 00000 00000 00000 00000',
  '.': '00000 00000 00000 00000 00000 01100 01100',
  ':': '00000 01100 01100 00000 01100 01100 00000',
  '-': '00000 00000 00000 11111 00000 00000 00000',
  '/': '00000 00001 00010 00100 01000 10000 00000',
  '_': '00000 00000 00000 00000 00000 00000 11111',
  '(': '00010 00100 01000 01000 01000 00100 00010',
  ')': '01000 00100 00010 00010 00010 00100 01000',
  '#': '01010 01010 11111 01010 11111 01010 01010',
  '?': '01110 10001 00001 00010 00100 00000 00100',
}

export const GLYPH_W = 5
export const GLYPH_H = 7

/** 7 row masks per glyph; bit 4 is the leftmost column. */
const FONT = new Map<string, Uint8Array>(
  Object.entries(GLYPH_ROWS).map(([ch, rows]) => [ch, Uint8Array.from(rows.split(' '), r => parseInt(r, 2))]),
)
const FALLBACK = FONT.get('?') as Uint8Array

/** Width in pixels of `text` at `scale` (one empty column between glyphs). */
export function textWidth(text: string, scale: number): number {
  return text.length === 0 ? 0 : (text.length * (GLYPH_W + 1) - 1) * scale
}

/** Draws `text` (upper-cased) with its top-left corner at (x, y). Clips at the target edges. */
export function drawText(target: RenderTarget, x: number, y: number, text: string, scale: number, color: number): void {
  const { width, height, px } = target
  let cx = x
  for (const ch of text.toUpperCase()) {
    const rows = FONT.get(ch) ?? FALLBACK
    for (let r = 0; r < GLYPH_H; r++) {
      const bits = rows[r]
      if (bits === 0) continue
      for (let c = 0; c < GLYPH_W; c++) {
        if (!(bits & (16 >> c))) continue
        for (let dy = 0; dy < scale; dy++) {
          const py = y + r * scale + dy
          if (py < 0 || py >= height) continue
          for (let dx = 0; dx < scale; dx++) {
            const pxX = cx + c * scale + dx
            if (pxX >= 0 && pxX < width) px[py * width + pxX] = color
          }
        }
      }
    }
    cx += (GLYPH_W + 1) * scale
  }
}

/** Darkens rows [y0, y1) to 37.5 % brightness. */
export function darkenRows(target: RenderTarget, y0: number, y1: number): void {
  const { width, px } = target
  const from = Math.max(0, y0) * width, to = Math.min(target.height, y1) * width
  for (let i = from; i < to; i++) {
    const p = px[i]
    px[i] = (((p >>> 2) & 0x3f3f3f) + ((p >>> 3) & 0x1f1f1f) + 0xff000000) >>> 0
  }
}

const WHITE = packRgb(240, 240, 240)
const AMBER = packRgb(255, 190, 60)
export const OSD_MARK = 'SIMULADO'

/** Draws the OSD strip. Returns its height in pixels. */
export function drawOsd(target: RenderTarget, label: string, timeText: string): number {
  let scale = Math.max(1, Math.floor(target.height / 360))
  const fits = (s: number): boolean => textWidth(label, s) + textWidth(OSD_MARK, s) + textWidth(timeText, s) + 8 * s <= target.width
  while (scale > 1 && !fits(scale)) scale--
  const pad = 3 * scale
  const strip = GLYPH_H * scale + 2 * pad
  darkenRows(target, 0, strip)
  drawText(target, pad, pad, label, scale, WHITE)
  drawText(target, target.width - pad - textWidth(timeText, scale), pad, timeText, scale, WHITE)
  drawText(target, Math.floor((target.width - textWidth(OSD_MARK, scale)) / 2), pad, OSD_MARK, scale, AMBER)
  return strip
}

import { inflateSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { encodePng, PNG_SIGNATURE } from './png.ts'
import { createRenderTarget } from './target.ts'

describe('encodePng', () => {
  it('writes a PNG signature, the size and all pixels', () => {
    const t = createRenderTarget(7, 3)
    t.rgba.fill(200)
    const png = encodePng(t)
    expect([...png.subarray(0, 8)]).toEqual([...PNG_SIGNATURE])
    expect(png.subarray(12, 16).toString('ascii')).toBe('IHDR')
    expect(png.readUInt32BE(16)).toBe(7)
    expect(png.readUInt32BE(20)).toBe(3)
    expect(png[24]).toBe(8)
    expect(png[25]).toBe(6)
    const idatAt = png.indexOf('IDAT')
    const len = png.readUInt32BE(idatAt - 4)
    const raw = inflateSync(png.subarray(idatAt + 4, idatAt + 4 + len))
    expect(raw.length).toBe(3 * (1 + 7 * 4))
    expect(raw[1]).toBe(200)
    expect(png.subarray(png.length - 8, png.length - 4).toString('ascii')).toBe('IEND')
  })

  it('rejects an invalid target size', () => {
    expect(() => createRenderTarget(0, 10)).toThrow(RangeError)
    expect(() => createRenderTarget(10.5, 10)).toThrow(RangeError)
  })
})

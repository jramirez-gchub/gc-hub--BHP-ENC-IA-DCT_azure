import { describe, expect, it } from 'vitest'
import { failedMlacRequirements, MLAC_REQUIREMENT_LABELS } from './tower'
import { framePoint } from './tower-aim'

const at = (offsetX: number, offsetY: number) => ({ offsetX, offsetY })

describe('framePoint', () => {
  it('maps the center of the box to the center of the frame', () => {
    expect(framePoint(at(100, 50), { width: 200, height: 100 }, { width: 3840, height: 1080 }, 'contain')).toEqual({ x: 0.5, y: 0.5 })
  })

  it('refuses a click on the bars of a contained video', () => {
    // 4:1 media in a 2:1 box: the media is 200x50, with bars of 25 above and below.
    const box = { width: 200, height: 100 }
    const media = { width: 4000, height: 1000 }
    expect(framePoint(at(100, 10), box, media, 'contain')).toBeNull()
    expect(framePoint(at(0, 25), box, media, 'contain')).toEqual({ x: 0, y: 0 })
  })

  it('counts the cropped part of a covered image', () => {
    // 4:1 media covering a 2:1 box: it is 400x100 and 100 are cut on each side.
    expect(framePoint(at(0, 0), { width: 200, height: 100 }, { width: 4000, height: 1000 }, 'cover')).toEqual({ x: 0.25, y: 0 })
  })

  it('returns null while the media has no size', () => {
    expect(framePoint(at(1, 1), { width: 200, height: 100 }, { width: 0, height: 0 }, 'cover')).toBeNull()
  })
})

describe('failedMlacRequirements', () => {
  it('names the requirements that do not pass, each with a text for the operator', () => {
    const failed = failedMlacRequirements({ requirements: [{ id: 'cameras', ok: true }, { id: 'gpu_matcher', ok: false }] })
    expect(failed).toEqual(['gpu_matcher'])
    expect(failed.map(id => MLAC_REQUIREMENT_LABELS[id])).not.toContain(undefined)
  })
})

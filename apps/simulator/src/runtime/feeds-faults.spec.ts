import { describe, expect, it } from 'vitest'
import { p01 } from '../testing/fixtures.ts'
import { CameraFeeds } from './feeds.ts'
import { Simulation } from './simulation.ts'

function rig() {
  const sim = new Simulation({ scenario: p01(), seed: 1 })
  const feeds = new CameraFeeds(sim, { width: 64, height: 36 })
  const frames: Uint8ClampedArray[] = []
  const off = feeds.subscribe('p01-ptz1', target => { frames.push(new Uint8ClampedArray(target.rgba)) })
  return { sim, feeds, frames, off }
}

const same = (a: Uint8ClampedArray, b: Uint8ClampedArray): boolean => a.length === b.length && a.every((v, i) => v === b[i])

describe('feed fault modes', () => {
  it('down: no frame is delivered and the mode listeners hear about it; normal restores delivery', () => {
    const { sim, feeds, frames } = rig()
    const heard: string[] = []
    feeds.onModeChange((id, mode) => heard.push(`${id}:${mode.kind}`))
    sim.stepOnce()
    expect(frames).toHaveLength(1)
    feeds.setMode('p01-ptz1', { kind: 'down' })
    sim.stepOnce()
    sim.stepOnce()
    expect(frames).toHaveLength(1)
    expect(feeds.mode('p01-ptz1')).toEqual({ kind: 'down' })
    feeds.setMode('p01-ptz1', { kind: 'normal' })
    sim.stepOnce()
    expect(frames).toHaveLength(2)
    expect(heard).toEqual(['p01-ptz1:down', 'p01-ptz1:normal'])
  })

  it('freeze: frames keep coming but the picture does not change, even when the camera moves', () => {
    const { sim, feeds, frames } = rig()
    sim.stepOnce()
    feeds.setMode('p01-ptz1', { kind: 'freeze' })
    sim.world.ptzAbsolute('p01-ptz1', { pan: 30 })
    for (let i = 0; i < 20; i++) sim.stepOnce()
    expect(frames).toHaveLength(21)
    expect(frames.slice(1).every(f => same(f, frames[0] as Uint8ClampedArray))).toBe(true)
    feeds.setMode('p01-ptz1', { kind: 'normal' })
    for (let i = 0; i < 5; i++) sim.stepOnce()
    expect(same(frames.at(-1) as Uint8ClampedArray, frames[0] as Uint8ClampedArray)).toBe(false)
  })

  it('slow: a new picture every `divisor` ticks, the stream rate stays the same', () => {
    const { sim, feeds, frames } = rig()
    sim.stepOnce()
    feeds.setMode('p01-ptz1', { kind: 'slow', divisor: 5 })
    sim.world.ptzContinuous('p01-ptz1', { panVel: 1, tiltVel: 0, zoomVel: 0 }, 5)
    for (let i = 0; i < 10; i++) sim.stepOnce()
    expect(frames).toHaveLength(11)
    let distinct = 1
    for (let i = 2; i < frames.length; i++) if (!same(frames[i] as Uint8ClampedArray, frames[i - 1] as Uint8ClampedArray)) distinct++
    expect(distinct).toBeLessThanOrEqual(3)
    expect(distinct).toBeGreaterThanOrEqual(2)
  })

  it('is deterministic: the same seed and the same steps give the same frames', () => {
    const a = rig()
    const b = rig()
    for (const r of [a, b]) {
      r.sim.stepOnce()
      r.feeds.setMode('p01-ptz1', { kind: 'slow', divisor: 3 })
      for (let i = 0; i < 9; i++) r.sim.stepOnce()
    }
    expect(a.frames.every((f, i) => same(f, b.frames[i] as Uint8ClampedArray))).toBe(true)
  })
})

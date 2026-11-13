import { afterEach, describe, expect, it, vi } from 'vitest'
import { p01 } from '../testing/fixtures.ts'
import { TICK_HZ } from '../world/types.ts'
import { CameraFeeds } from './feeds.ts'
import { Simulation } from './simulation.ts'

afterEach(() => { vi.useRealTimers() })

describe('Simulation', () => {
  it('runs 15 ticks per second of the injected clock', () => {
    vi.useFakeTimers()
    const sim = new Simulation({ scenario: p01(), seed: 1, now: () => Date.now() })
    const ticks: number[] = []
    sim.onTick(world => ticks.push(world.tick))
    sim.start()
    vi.advanceTimersByTime(2000)
    sim.pause()
    expect(sim.world.tick).toBeGreaterThanOrEqual(2 * TICK_HZ - 1)
    expect(sim.world.tick).toBeLessThanOrEqual(2 * TICK_HZ)
    expect(ticks.at(-1)).toBe(sim.world.tick)
    vi.advanceTimersByTime(1000)
    expect(sim.world.tick).toBe(ticks.at(-1))
  })

  it('drops missed ticks after a stall instead of running a burst', () => {
    let now = 0
    vi.useFakeTimers()
    const sim = new Simulation({ scenario: p01(), seed: 1, now: () => now, maxCatchUpTicks: 3 })
    sim.start()
    now = 5000 // a 5 s stall
    vi.advanceTimersByTime(100)
    sim.pause()
    expect(sim.world.tick).toBeLessThanOrEqual(3)
  })

  it('reset builds a new world and notifies', () => {
    const sim = new Simulation({ scenario: p01(), seed: 1 })
    const seen: number[] = []
    sim.onReset(world => seen.push(world.tick))
    sim.stepOnce()
    sim.stepOnce()
    const before = sim.world
    sim.reset()
    expect(sim.world).not.toBe(before)
    expect(sim.world.tick).toBe(0)
    expect(seen).toEqual([0])
  })

  it('a listener that throws does not stop the other listeners', () => {
    const errors: unknown[] = []
    const sim = new Simulation({ scenario: p01(), seed: 1, onError: error => errors.push(error) })
    let called = 0
    sim.onTick(() => { throw new Error('boom') })
    sim.onTick(() => { called++ })
    sim.stepOnce()
    expect(called).toBe(1)
    expect(errors).toHaveLength(1)
  })
})

describe('CameraFeeds', () => {
  it('renders a camera only while it has a subscriber, once per tick', () => {
    const sim = new Simulation({ scenario: p01(), seed: 1 })
    const feeds = new CameraFeeds(sim, { width: 64, height: 36 })
    sim.stepOnce()
    expect(feeds.activeCameras()).toEqual([])
    const frames: number[] = []
    const other: number[] = []
    const off = feeds.subscribe('p01-ptz1', (frame, world) => { frames.push(world.tick); expect(frame.rgba.length).toBe(64 * 36 * 4) })
    const offOther = feeds.subscribe('p01-ptz1', (_frame, world) => other.push(world.tick))
    sim.stepOnce()
    sim.stepOnce()
    expect(frames).toEqual([2, 3])
    expect(other).toEqual([2, 3])
    expect(feeds.subscriberCount('p01-ptz1')).toBe(2)
    off()
    offOther()
    sim.stepOnce()
    expect(frames).toEqual([2, 3])
    expect(feeds.activeCameras()).toEqual([])
  })

  it('skips a camera that is not in the world', () => {
    const sim = new Simulation({ scenario: p01(), seed: 1 })
    const feeds = new CameraFeeds(sim, { width: 64, height: 36 })
    let frames = 0
    feeds.subscribe('nope', () => { frames++ })
    sim.stepOnce()
    expect(frames).toBe(0)
  })
})

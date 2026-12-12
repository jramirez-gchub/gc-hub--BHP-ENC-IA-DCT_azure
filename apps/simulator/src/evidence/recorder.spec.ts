import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createDetector } from '../detector/detector.ts'
import type { Detector } from '../detector/detector.ts'
import { fakeSpawner, makeHarness, readNdjson, tick } from '../detector/test-support.ts'
import type { Harness } from '../detector/test-support.ts'
import { createLedger } from '../ledger/ledger.ts'
import { spawnProcess } from './spawner.ts'
import type { Spawner } from './spawner.ts'
import { minimalScenario, testCamera } from '../testing/fixtures.ts'
import type { ScenarioInput } from '../scenario/schema.ts'

type Pt = [number, number]
const cam = testCamera({ id: 'cama', height: 4, tilt: 5 })
const bareHead = (id: number, x: number) => ({ id, helmet: false, route: { points: [[x, 20]] as Pt[] } })

let h: Harness | null = null
let det: Detector | null = null
afterEach(async () => {
  vi.useRealTimers()
  await det?.dispose()
  det = null
  h?.cleanup()
  h = null
})

function setup(input: Partial<ScenarioInput>, spawn: Spawner, size: Record<string, string> = {}) {
  const harness = makeHarness(minimalScenario({ cameras: [cam], ...input }), size)
  h = harness
  const ledger = createLedger({ dir: join(harness.dir, 'ledger') })
  const detector = createDetector(harness.ctx, { ledger, spawn })
  det = detector
  return { harness, detector, ledger }
}

function evidenceDir(harness: Harness): string {
  return join(harness.dir, 'evidence')
}

describe('evidence with a fake encoder', () => {
  it('records a thumbnail and a 6 s clip, renames the files and adds ledger lines', async () => {
    const spawner = fakeSpawner()
    const { harness, detector, ledger } = setup({ persons: [bareHead(1, 0)] }, spawner.spawn)
    const changes: boolean[] = []
    detector.onChange(f => changes.push(f.evidence.clip))
    harness.step(15) // opens at tick 15
    const [finding] = detector.list()
    expect(detector.evidencePath(finding.id, 'clip')).toBeNull()
    harness.step(1)
    await tick()
    expect(finding.evidence.thumbnail).toBe(true) // one-frame encoder
    expect(finding.evidence.clip).toBe(false)
    harness.step(95)
    await tick()
    expect(finding.evidence.clip).toBe(true)

    const clip = spawner.processes.find(p => p.args.includes('libx264'))
    const thumb = spawner.processes.find(p => p.args.includes('mjpeg'))
    if (!clip || !thumb) throw new Error('missing encoder')
    expect(clip.command).toBe('ffmpeg')
    expect(clip.args).toEqual(expect.arrayContaining(['baseline', '-bf', '0', 'yuv420p', '+faststart', '640x360']))
    // A bounded number of encoder threads: memory does not grow with the CPU cores of the host.
    expect(clip.args.slice(clip.args.indexOf('-threads'), clip.args.indexOf('-threads') + 2)).toEqual(['-threads', '2'])
    expect(clip.written).toHaveLength(90)
    expect(clip.written.every(f => f.length === 640 * 360 * 4)).toBe(true)
    expect(thumb.written).toHaveLength(1)
    expect(clip.ended).toBe(true)
    expect(harness.ctx.feeds.subscriberCount('cama')).toBe(0)

    const clipPath = detector.evidencePath(finding.id, 'clip') ?? ''
    const thumbPath = detector.evidencePath(finding.id, 'thumbnail') ?? ''
    expect(clipPath).toBe(join(evidenceDir(harness), `${finding.id}.mp4`))
    expect(existsSync(clipPath) && existsSync(thumbPath)).toBe(true)
    expect(readdirSync(evidenceDir(harness)).some(n => n.endsWith('.tmp'))).toBe(false)
    expect(changes).toContain(true)

    await ledger.flush()
    const events = readNdjson(ledger.path).map(l => [l.event, l.evidence])
    expect(events).toEqual([
      ['finding.opened', undefined], ['evidence.ready', 'thumbnail'], ['evidence.ready', 'clip'],
    ])
  })

  it('with more than 2 findings at once the third gets a thumbnail only', async () => {
    const spawner = fakeSpawner()
    const { harness, detector } = setup(
      { persons: [bareHead(1, -4), bareHead(2, 0), bareHead(3, 4)] },
      spawner.spawn,
    )
    harness.step(120)
    await tick()
    const list = detector.list()
    expect(list).toHaveLength(3)
    expect(list.filter(f => f.evidence.clip)).toHaveLength(2)
    expect(list.filter(f => f.evidence.thumbnail)).toHaveLength(3)
    expect(spawner.processes.filter(p => p.args.includes('libx264'))).toHaveLength(2)
    expect(h?.log.records.some(r => r.message.includes('recording slots are full'))).toBe(true)
  })

  it('frees the slot after a recording ends', async () => {
    const spawner = fakeSpawner()
    const { harness, detector } = setup({ persons: [bareHead(1, 0)] }, spawner.spawn)
    harness.step(120)
    await tick()
    const world = harness.ctx.simulation.world
    world.setPersonFlag(1, 'helmet', true)
    harness.step(40)
    harness.step(480) // cooldown of 30 s
    world.setPersonFlag(1, 'helmet', false)
    harness.step(130)
    await tick()
    expect(detector.list().filter(f => f.evidence.clip)).toHaveLength(2)
  })

  it('logs a missing ffmpeg once and the findings still work without evidence', async () => {
    const spawner = fakeSpawner({ errorCode: 'ENOENT' })
    const { harness, detector } = setup({ persons: [bareHead(1, 0)] }, spawner.spawn)
    harness.step(40)
    await tick()
    const world = harness.ctx.simulation.world
    world.setPersonFlag(1, 'helmet', true)
    harness.step(520) // cooldown of 30 s
    world.setPersonFlag(1, 'helmet', false)
    harness.step(40)
    await tick()
    expect(detector.list()).toHaveLength(2)
    expect(detector.list().every(f => !f.evidence.clip && !f.evidence.thumbnail)).toBe(true)
    expect(h?.log.records.filter(r => r.message.includes('ffmpeg not found'))).toHaveLength(1)
    expect(readdirSync(evidenceDir(harness))).toEqual([])
  })

  it('handles backpressure: queued frames are written in order after the drain', async () => {
    const spawner = fakeSpawner()
    const { harness, detector } = setup({ persons: [bareHead(1, 0)] }, spawner.spawn)
    harness.step(16)
    await tick()
    const clip = spawner.processes.find(p => p.args.includes('libx264'))
    if (!clip) throw new Error('no clip encoder')
    clip.stall = true
    harness.step(5)
    const before = clip.written.length
    expect(before).toBeLessThanOrEqual(3)
    clip.drain()
    harness.step(1)
    expect(clip.written.length).toBeGreaterThan(before)
    expect(detector.list()).toHaveLength(1)
  })

  it('kills an encoder that does not finish and cleans the temporary files', async () => {
    vi.useFakeTimers()
    const spawner = fakeSpawner({ auto: false })
    const { harness, detector } = setup({ persons: [bareHead(1, 0)] }, spawner.spawn)
    harness.step(16)
    const clip = spawner.processes.find(p => p.args.includes('libx264'))
    if (!clip) throw new Error('no clip encoder')
    vi.advanceTimersByTime(31_000)
    expect(clip.killed).toBe(true)
    await vi.advanceTimersByTimeAsync(10)
    expect(detector.list()[0].evidence.clip).toBe(false)
    expect(harness.ctx.feeds.subscriberCount('cama')).toBe(0)
    expect(readdirSync(evidenceDir(harness)).some(n => n.endsWith('.mp4.tmp'))).toBe(false)
  })

  it('dispose stops the recorders and removes temporary files', async () => {
    const spawner = fakeSpawner({ auto: false })
    const { harness, detector } = setup({ persons: [bareHead(1, 0)] }, spawner.spawn)
    harness.step(40)
    await detector.dispose()
    det = null
    expect(spawner.processes.filter(p => p.args.includes('libx264')).every(p => p.killed)).toBe(true)
    expect(harness.ctx.feeds.subscriberCount('cama')).toBe(0)
    expect(readdirSync(evidenceDir(harness)).filter(n => n.endsWith('.tmp'))).toEqual([])
  })
})

const ffmpegOk = spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status === 0
  && spawnSync('ffprobe', ['-version'], { stdio: 'ignore' }).status === 0

describe.skipIf(!ffmpegOk)('evidence with the real ffmpeg', () => {
  it('writes an H.264 clip without B-frames of about 6 s and a JPEG thumbnail', async () => {
    const { harness, detector } = setup({ persons: [bareHead(1, 0)] }, spawnProcess)
    harness.step(15)
    const [finding] = detector.list()
    for (let i = 0; i < 100; i++) {
      harness.step(1)
      await new Promise(resolve => setTimeout(resolve, 8))
    }
    for (let i = 0; i < 400 && !(finding.evidence.clip && finding.evidence.thumbnail); i++) {
      await new Promise(resolve => setTimeout(resolve, 50))
    }
    expect(finding.evidence).toEqual({ thumbnail: true, clip: true })
    const clip = detector.evidencePath(finding.id, 'clip') ?? ''
    const thumb = detector.evidencePath(finding.id, 'thumbnail') ?? ''
    const probe = spawnSync('ffprobe', [
      '-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=codec_name,profile,has_b_frames,width,height,pix_fmt:format=duration',
      '-of', 'json', clip,
    ], { encoding: 'utf8' })
    const info = JSON.parse(probe.stdout) as { streams: Record<string, unknown>[], format: { duration: string } }
    expect(info.streams[0]).toMatchObject({ codec_name: 'h264', has_b_frames: 0, width: 640, height: 360, pix_fmt: 'yuv420p' })
    expect(String(info.streams[0].profile)).toContain('Baseline')
    expect(Math.abs(Number(info.format.duration) - 6)).toBeLessThan(0.5)
    const head = readFileSync(thumb).subarray(0, 3)
    expect([...head]).toEqual([0xff, 0xd8, 0xff])
  }, 60_000)
})

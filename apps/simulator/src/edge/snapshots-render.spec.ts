import { randomUUID } from 'node:crypto'
import { rmSync, writeFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { EncoderProcess, ExitResult, Spawner } from '../evidence/spawner.ts'
import { p01 } from '../testing/fixtures.ts'
import { CameraFeeds } from '../runtime/feeds.ts'
import { Simulation } from '../runtime/simulation.ts'
import { worldFrameGrabber } from './index.ts'
import type { ProcessSpawner } from './process.ts'
import { jpegFromRawArgs, SNAPSHOT_WIDTH, snapshotArgs, Snapshots } from './snapshots.ts'
import { silentLogger, tempDir } from './test-support.ts'

const dirs: string[] = []
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })

const request = (cameraId: string) => ({ issuedBy: { sub: 'u', name: 'U' }, reason: null, expiresAt: '2026-11-10T12:05:00Z', jti: randomUUID(), cameraId })

/** Fake ffmpeg: keeps what it gets on stdin and writes a small JPEG to its output (the last argument). */
function fakeEncoder(code = 0) {
  const runs: { args: readonly string[], bytes: number }[] = []
  const spawn: Spawner = (_command, args) => {
    let bytes = 0
    let exit: ((result: ExitResult) => void) | null = null
    const proc: EncoderProcess = {
      write: chunk => { bytes += chunk.length; return true },
      onDrain: () => {},
      end: () => {
        runs.push({ args, bytes })
        if (code === 0) writeFileSync(args.at(-1) ?? '', Buffer.from([0xFF, 0xD8, 0xFF, 0xE0, 1, 2, 3, 4]))
        queueMicrotask(() => exit?.({ code }))
      },
      onExit: callback => { exit = callback },
      kill: () => {},
    }
    return proc
  }
  return { spawn, runs }
}

function rig(code = 0) {
  const dir = tempDir()
  dirs.push(dir)
  const simulation = new Simulation({ scenario: p01(), seed: 1 })
  const feeds = new CameraFeeds(simulation, { width: 1280, height: 720 })
  const ctx = { config: { width: 1280, height: 720 }, simulation, feeds } as unknown as Parameters<typeof worldFrameGrabber>[0]
  const encoder = fakeEncoder(code)
  const rtsp: string[] = []
  const spawner: ProcessSpawner = (command) => {
    rtsp.push(command)
    throw new Error('the rendered mode must not open a stream')
  }
  const uploads: string[] = []
  const snapshots = new Snapshots({
    pointId: 'P-01', dir, grab: worldFrameGrabber(ctx, 'P-01'), encoder: encoder.spawn, spawner, ffmpegPath: 'ffmpeg',
    cloudUrl: 'http://web:3100', token: 't'.repeat(32), clock: () => new Date('2026-11-10T12:00:00Z'), log: silentLogger(), uploadDelayMs: 1,
    fetch: (url) => { uploads.push(url); return Promise.resolve({ status: 201 }) },
  })
  return { snapshots, encoder, rtsp, uploads, feeds, simulation }
}

describe('ffmpeg threads of a snapshot', () => {
  // ffmpeg starts one thread per CPU core for the codec and for the filters. The snapshots of every camera run at the
  // same time, so on a host with many cores they reach the process limit of the container (`pids_limit`) and fail.
  const pairs = (args: string[], flag: string): string[] => args.flatMap((a, i) => a === flag ? [args[i + 1] ?? ''] : [])

  it('encodes the rendered frame with one codec thread and one filter thread', () => {
    const args = jpegFromRawArgs(640, 360, '/tmp/out.jpg')
    expect(pairs(args, '-threads')).toEqual(['1'])
    expect(pairs(args, '-filter_threads')).toEqual(['1'])
    expect(args.indexOf('-threads')).toBeGreaterThan(args.indexOf('-i'))
    expect(args.at(-1)).toBe('/tmp/out.jpg')
  })

  it('reads the stream and encodes its frame with one thread for the decoder, the encoder and the filters', () => {
    const args = snapshotArgs('rtsp://mediamtx:8554/p-01-pan-1', '/tmp/out.jpg')
    expect(pairs(args, '-threads')).toEqual(['1', '1'])
    expect(pairs(args, '-filter_threads')).toEqual(['1'])
    expect(args.indexOf('-threads')).toBeLessThan(args.indexOf('-i'))
    expect(args.lastIndexOf('-threads')).toBeGreaterThan(args.indexOf('-i'))
    expect(args.at(-1)).toBe('/tmp/out.jpg')
  })
})

describe('rendered snapshots', () => {
  it('renders the camera once at 640 px and encodes the JPEG with one short ffmpeg run fed by stdin', async () => {
    const r = rig()
    const requestId = randomUUID()
    const outcome = await r.snapshots.take(request('P-01-PAN-1'), requestId)
    expect(outcome).toMatchObject({ status: 'ok', result: { thumbnail: { bytes: 8 }, capturedAt: '2026-11-10T12:00:00.000Z', anonymized: true } })
    expect(r.encoder.runs).toHaveLength(1)
    expect(r.encoder.runs[0]?.bytes).toBe(SNAPSHOT_WIDTH * 360 * 4)
    expect(r.encoder.runs[0]?.args).toEqual(jpegFromRawArgs(640, 360, r.encoder.runs[0]?.args.at(-1) ?? ''))
    expect(r.encoder.runs[0]?.args).toContain('pipe:0')
    expect(r.rtsp).toEqual([])
    await vi.waitFor(() => expect(r.uploads).toEqual([`http://web:3100/api/edge/v1/snapshots/${requestId}`]))
    expect(r.snapshots.taken).toBe(1)
  })

  it('answers unknown_camera, camera_offline for a camera whose feed is down, and failed when the encoder fails', async () => {
    const r = rig()
    expect(await r.snapshots.take(request('P-02-PTZ-1'), randomUUID())).toMatchObject({ status: 'rejected', errorCode: 'unknown_camera' })
    r.feeds.setMode('p01-ptz2', { kind: 'down' })
    expect(await r.snapshots.take(request('P-01-PTZ-2'), randomUUID())).toMatchObject({ status: 'rejected', errorCode: 'camera_offline' })
    const failing = rig(1)
    expect(await failing.snapshots.take(request('P-01-PTZ-1'), randomUUID())).toMatchObject({ status: 'failed', errorCode: 'internal' })
    expect(failing.uploads).toEqual([])
  })
})

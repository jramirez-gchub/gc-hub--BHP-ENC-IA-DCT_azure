import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { fakeSpawner } from '../detector/test-support.ts'
import { minimalInput, testCamera } from '../testing/fixtures.ts'
import { EncoderError, generateScene, middleFrame, PACK_README, packFiles } from './generate.ts'
import { parseScene } from './scene.ts'
import type { Sidecar } from './sidecar.ts'

const W = 128
const H = 72
const SECONDS = 2
const FRAMES = 30

function scene(base = 'V99_prueba') {
  return parseScene({
    base, description: 'test', camera: 'cam', seconds: SECONDS,
    scenario: minimalInput({
      id: 'prueba',
      cameras: [testCamera({ tilt: 8 })],
      persons: [{ id: 1, helmet: false, route: { points: [[0, 12], [3, 16]], loop: true } }, { id: 2, route: { points: [[-4, 14]] } }],
    }),
  })
}

const dirs: string[] = []
function tmp(): string {
  const d = mkdtempSync(join(tmpdir(), 'media-pack-'))
  dirs.push(d)
  return d
}
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }) })

const read = (dir: string, base = 'V99_prueba'): Sidecar => JSON.parse(readFileSync(packFiles(dir, base).sidecar, 'utf8')) as Sidecar

describe('generateScene', () => {
  it('writes the three files with the names of the app and a sidecar in the app format', async () => {
    const out = tmp()
    const spawner = fakeSpawner()
    const r = await generateScene(scene(), { outDir: out, ffmpegPath: 'ffmpeg', spawn: spawner.spawn, width: W, height: H })
    expect(readdirSync(out).sort()).toEqual(['V99_prueba.json', 'V99_prueba.mp4', 'V99_prueba_miniatura.jpg'])
    expect(r).toMatchObject({ base: 'V99_prueba', skipped: false, seconds: SECONDS, frames: FRAMES })
    const s = read(out)
    expect(s).toMatchObject({ fps: 15, width: W, height: H })
    expect(s.frames_data).toHaveLength(FRAMES)
    expect(s.frames_data.map(f => f.f)).toEqual([...Array(FRAMES).keys()])
    const person = s.frames_data[10]?.objects.find(o => o.id === 'P1')
    expect(person).toMatchObject({ cls: 'persona', helmet: false, vest: true })
    expect(person?.bbox.every(Number.isInteger)).toBe(true)
    expect(s.events.some(e => e.type === 'sin_casco' && e.track_id === 'P1')).toBe(true)
    expect(s.events.some(e => e.track_id === 'P2')).toBe(false)
  })

  it('encodes H.264 yuv420p with faststart and a keyframe every second, and pipes every frame', async () => {
    const spawner = fakeSpawner()
    await generateScene(scene(), { outDir: tmp(), ffmpegPath: 'ffmpeg', spawn: spawner.spawn, width: W, height: H })
    const [video, thumb] = spawner.processes
    const args = video?.args ?? []
    expect(args).toEqual(expect.arrayContaining(['libx264', 'yuv420p', '+faststart', 'rawvideo', 'rgba', `${W}x${H}`]))
    expect(args[args.indexOf('-g') + 1]).toBe('15')
    expect(args[args.indexOf('-framerate') + 1]).toBe('15')
    expect(video?.written).toHaveLength(FRAMES)
    expect(video?.written.every(c => c.byteLength === W * H * 4)).toBe(true)
    expect(thumb?.args).toEqual(expect.arrayContaining(['mjpeg', '-frames:v']))
    expect(spawner.processes).toHaveLength(2)
  })

  it('uses the middle frame of the video as the thumbnail', async () => {
    expect(middleFrame(FRAMES)).toBe(15)
    expect(middleFrame(361)).toBe(180)
    const spawner = fakeSpawner()
    const out = tmp()
    await generateScene(scene(), { outDir: out, ffmpegPath: 'ffmpeg', spawn: spawner.spawn, width: W, height: H })
    const [video, thumb] = spawner.processes
    expect(thumb?.written).toHaveLength(1)
    expect(Buffer.from(thumb?.written[0] ?? []).equals(Buffer.from(video?.written[middleFrame(FRAMES)] ?? []))).toBe(true)
    // The app reads frames_data[floor(length / 2)]: that frame must be the one of the thumbnail.
    expect(read(out).frames_data[Math.floor(FRAMES / 2)]?.f).toBe(15)
  })

  it('skips a complete scene, replaces it with force and never leaves temporary files', async () => {
    const out = tmp()
    const first = fakeSpawner()
    await generateScene(scene(), { outDir: out, ffmpegPath: 'ffmpeg', spawn: first.spawn, width: W, height: H })
    const again = fakeSpawner()
    const r = await generateScene(scene(), { outDir: out, ffmpegPath: 'ffmpeg', spawn: again.spawn, width: W, height: H })
    expect(r.skipped).toBe(true)
    expect(again.processes).toHaveLength(0)
    const forced = fakeSpawner()
    expect((await generateScene(scene(), { outDir: out, ffmpegPath: 'ffmpeg', spawn: forced.spawn, width: W, height: H, force: true })).skipped).toBe(false)
    expect(forced.processes).toHaveLength(2)
    // A scene with a missing file is rendered again.
    rmSync(packFiles(out, 'V99_prueba').thumbnail)
    const repair = fakeSpawner()
    await generateScene(scene(), { outDir: out, ffmpegPath: 'ffmpeg', spawn: repair.spawn, width: W, height: H })
    expect(repair.processes).toHaveLength(2)
    expect(readdirSync(out).filter(n => n.endsWith('.tmp'))).toEqual([])
  })

  it('gives the same sidecar bytes on every run (deterministic)', async () => {
    const hash = async (): Promise<string> => {
      const out = tmp()
      await generateScene(scene(), { outDir: out, ffmpegPath: 'ffmpeg', spawn: fakeSpawner().spawn, width: W, height: H })
      return createHash('sha256').update(readFileSync(packFiles(out, 'V99_prueba').sidecar)).digest('hex')
    }
    expect(await hash()).toBe(await hash())
  })

  it('leaves no file when the encoder fails or is missing', async () => {
    const out = tmp()
    await expect(generateScene(scene(), { outDir: out, ffmpegPath: 'ffmpeg', spawn: fakeSpawner({ errorCode: 'ENOENT' }).spawn, width: W, height: H })).rejects.toThrow(EncoderError)
    expect(readdirSync(out)).toEqual([])
    expect(existsSync(packFiles(out, 'V99_prueba').sidecar)).toBe(false)
  })

  it('waits for the encoder when it asks for it (backpressure)', async () => {
    const spawner = fakeSpawner()
    const run = generateScene(scene(), { outDir: tmp(), ffmpegPath: 'ffmpeg', spawn: spawner.spawn, width: W, height: H })
    const video = spawner.processes[0]
    if (!video) throw new Error('no encoder')
    video.stall = true
    await new Promise(resolve => setTimeout(resolve, 50))
    const stalledAt = video.written.length
    expect(stalledAt).toBeLessThan(FRAMES)
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(video.written.length).toBe(stalledAt)
    video.drain()
    await run
    expect(video.written).toHaveLength(FRAMES)
  })
})

describe('media folder README', () => {
  it('is the same text as the tracked README of infra/ola1-media', () => {
    const tracked = readFileSync(fileURLToPath(new URL('../../../../infra/ola1-media/README.md', import.meta.url)), 'utf8')
    expect(tracked).toBe(PACK_README)
  })
})

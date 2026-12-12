import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import type { FindingRecipe } from '../history/types.ts'
import { clipArgs, jpegArgs } from './encode.ts'
import { episodeTruth, renderEvidence, renderKey } from './render.ts'
import { CLIP_FRAMES } from './stage.ts'
import { fakeSpawner, fixture, silentLog, tempDir } from './test-support.ts'
import type { Fixture } from './test-support.ts'
import type { EpisodeDeps } from './types.ts'

let fx: Fixture
beforeAll(async () => { fx = await fixture() })

let temp: ReturnType<typeof tempDir> | null = null
afterEach(() => { temp?.cleanup(); temp = null })

function deps(spawn: EpisodeDeps['spawn'], extra: Partial<EpisodeDeps> = {}): EpisodeDeps {
  temp = tempDir()
  return { faena: fx.faena, cacheDir: join(temp.dir, 'cache'), ffmpegPath: 'ffmpeg', ...(spawn === undefined ? {} : { spawn }), log: silentLog, ...extra }
}

const pick = (type: string, condition: FindingRecipe['condition']): FindingRecipe =>
  fx.recipes.find(r => r.eventTypeId === type && r.condition === condition) as FindingRecipe

describe('renderEvidence (fake ffmpeg)', () => {
  it('renders a thumbnail: one frame, the JPEG settings of the recorder, the boxes of the same frame', async () => {
    const fake = fakeSpawner()
    const d = deps(fake.spawn)
    const recipe = pick('no_helmet', 'normal')
    const result = await renderEvidence(recipe, 'thumbnail', d)
    expect(fake.runs).toHaveLength(1)
    const run = fake.runs[0]
    expect(run?.frames).toHaveLength(1)
    expect(run?.frames[0]?.length).toBe(1280 * 720 * 4)
    expect(run?.args.slice(0, -1)).toEqual(jpegArgs(1280, 720, '').slice(0, -1))
    expect(run?.args).toContain('yuvj420p')
    expect(result.frame).toEqual({ width: 1280, height: 720 })
    expect(result.durationMs).toBeUndefined()
    expect(result.path).toBe(join(d.cacheDir, recipe.pointId, `${recipe.findingId}.jpg`))
    expect(result.bytes).toBeGreaterThan(0)
    expect(result.boxes[0]?.kind).toBe('person')
    expect(existsSync(result.path)).toBe(true)
  })

  it('renders a clip of 6 s at 15 fps with Constrained Baseline and the boxes of the thumbnail frame', async () => {
    const fake = fakeSpawner()
    const d = deps(fake.spawn)
    const recipe = pick('person_vehicle_proximity', 'normal')
    const clip = await renderEvidence(recipe, 'clip', d)
    const run = fake.runs[0]
    expect(run?.frames).toHaveLength(CLIP_FRAMES)
    expect(CLIP_FRAMES).toBe(90)
    expect(run?.args.slice(0, -1)).toEqual(clipArgs(1280, 720, '').slice(0, -1))
    for (const flag of ['baseline', 'yuv420p', '+faststart', '15']) expect(run?.args).toContain(flag)
    const threads = run?.args.indexOf('-threads') ?? -1
    expect(run?.args.slice(threads, threads + 2)).toEqual(['-threads', '2'])
    expect(clip.durationMs).toBe(6000)
    expect(clip.path.endsWith('.mp4')).toBe(true)
    const thumbnail = await renderEvidence(recipe, 'thumbnail', d)
    expect(thumbnail.boxes).toEqual(clip.boxes)
    expect(clip.boxes.some(b => b.kind === 'vehicle')).toBe(true)
  })

  it('gives the same boxes as episodeTruth, and a subject that is in the boxes first', async () => {
    const d = deps(fakeSpawner().spawn)
    for (const type of ['no_vest', 'restricted_zone_entry', 'phone_use']) {
      const recipe = pick(type, 'backlight')
      const truth = episodeTruth(recipe, { faena: fx.faena })
      const result = await renderEvidence(recipe, 'thumbnail', d)
      expect(result.boxes).toEqual(truth.boxes)
      expect(truth.boxes[0]?.bbox).toEqual(truth.subject.bbox)
      expect(truth.subject.visiblePx).toBeGreaterThan(900)
      expect(truth.subject.bbox[3]).toBeGreaterThanOrEqual(36)
      expect(truth.frame).toEqual(result.frame)
    }
  })

  it('has as many person boxes as the group has people in view', async () => {
    const group = fx.recipes.find(r => r.groupSize === 3) as FindingRecipe
    const truth = episodeTruth(group, { faena: fx.faena })
    const persons = truth.boxes.filter(b => b.kind === 'person').length
    expect(persons).toBeGreaterThanOrEqual(1)
    expect(persons).toBeLessThanOrEqual(3)
  })

  it('does not render twice: a second call is a cache hit', async () => {
    const fake = fakeSpawner()
    const d = deps(fake.spawn)
    const recipe = pick('no_vest', 'night')
    const first = await renderEvidence(recipe, 'thumbnail', d)
    const second = await renderEvidence(recipe, 'thumbnail', d)
    expect(fake.runs).toHaveLength(1)
    expect(second).toEqual(first)
  })

  it('renders again when the same finding id comes with another recipe (a new seed), with the boxes of the new episode', async () => {
    const fake = fakeSpawner()
    const d = deps(fake.spawn)
    const old = pick('no_vest', 'normal')
    const other = fx.recipes.find(r => r.pointId === old.pointId && r.eventTypeId !== old.eventTypeId && r.cameraId !== old.cameraId) as FindingRecipe
    // The history keeps the finding ids of a point across seeds (`deterministicUuid(seed, point, index)`).
    const current: FindingRecipe = { ...other, findingId: old.findingId }
    const first = await renderEvidence(old, 'thumbnail', d)
    const second = await renderEvidence(current, 'thumbnail', d)
    expect(fake.runs).toHaveLength(2)
    expect(second.path).toBe(first.path)
    expect(second.boxes).toEqual(episodeTruth(current, { faena: fx.faena }).boxes)
    expect(second.boxes).not.toEqual(first.boxes)
    // The same recipe again is a hit; the old recipe again is a miss (the file now belongs to the new one).
    await renderEvidence(current, 'thumbnail', d)
    expect(fake.runs).toHaveLength(2)
    await renderEvidence(old, 'thumbnail', d)
    expect(fake.runs).toHaveLength(3)
  })

  it('renders again for another frame size or another site', async () => {
    const fake = fakeSpawner()
    const d = deps(fake.spawn)
    const recipe = pick('no_helmet', 'normal')
    await renderEvidence(recipe, 'thumbnail', d)
    await renderEvidence(recipe, 'thumbnail', { ...d, width: 640, height: 360 })
    expect(fake.runs).toHaveLength(2)
    expect(renderKey(recipe, { width: 1280, height: 720 }, fx.faena)).not.toBe(renderKey(recipe, { width: 1280, height: 720 }, { ...fx.faena, points: fx.faena.points.slice(1) }))
    expect(renderKey(recipe, { width: 1280, height: 720 }, fx.faena)).toBe(renderKey({ ...recipe }, { width: 1280, height: 720 }, fx.faena))
  })

  it('renders once for concurrent calls of the same finding', async () => {
    const fake = fakeSpawner()
    const d = deps(fake.spawn)
    const recipe = pick('phone_use', 'dust')
    const results = await Promise.all([1, 2, 3].map(() => renderEvidence(recipe, 'thumbnail', d)))
    expect(fake.runs).toHaveLength(1)
    expect(new Set(results.map(r => r.sha256)).size).toBe(1)
  })

  it('evicts by the limit of the cache', async () => {
    const d = deps(fakeSpawner().spawn, { cacheMaxBytes: 300 })
    const a = fx.recipes[0] as FindingRecipe
    const b = fx.recipes[1] as FindingRecipe
    const first = await renderEvidence(a, 'thumbnail', d)
    await renderEvidence(b, 'thumbnail', d)
    expect(existsSync(first.path)).toBe(false)
  })

  it('rejects a recipe with an id that is not a UUID and a point that is not P-NN (path safety)', async () => {
    const d = deps(fakeSpawner().spawn)
    const recipe = fx.recipes[0] as FindingRecipe
    await expect(renderEvidence({ ...recipe, findingId: '../../etc/passwd' }, 'thumbnail', d)).rejects.toThrow('invalid recipe')
    await expect(renderEvidence({ ...recipe, pointId: 'P-01/../..' }, 'thumbnail', d)).rejects.toThrow('invalid recipe')
    await expect(renderEvidence({ ...recipe, extra: 1 } as FindingRecipe, 'thumbnail', d)).rejects.toThrow('invalid recipe')
    expect(existsSync(d.cacheDir)).toBe(false)
  })

  it('rejects an invalid frame size', async () => {
    const d = deps(fakeSpawner().spawn, { width: 10, height: 10 })
    await expect(renderEvidence(fx.recipes[0] as FindingRecipe, 'thumbnail', d)).rejects.toThrow('invalid frame size')
  })

  it('supports another frame size', async () => {
    const fake = fakeSpawner()
    const d = deps(fake.spawn, { width: 640, height: 360 })
    const result = await renderEvidence(pick('no_helmet', 'normal'), 'thumbnail', d)
    expect(result.frame).toEqual({ width: 640, height: 360 })
    expect(fake.runs[0]?.frames[0]?.length).toBe(640 * 360 * 4)
    expect(result.boxes[0]?.bbox[3]).toBeGreaterThanOrEqual(18)
  })

  it('fails when ffmpeg fails and leaves no file behind', async () => {
    const d = deps(fakeSpawner({ fail: true }).spawn)
    const recipe = fx.recipes[3] as FindingRecipe
    await expect(renderEvidence(recipe, 'thumbnail', d)).rejects.toThrow('ffmpeg failed')
    const folder = join(d.cacheDir, recipe.pointId)
    expect(existsSync(folder) ? readdirSync(folder) : []).toEqual([])
  })

  it('stays inside the budgets of this machine with generous bounds (thumbnail without encoding, clip with a fake encoder)', async () => {
    const recipes = fx.recipes.filter((_, i) => i % 41 === 0).slice(0, 12)
    const t0 = performance.now()
    for (const recipe of recipes) episodeTruth(recipe, { faena: fx.faena })
    const thumbMs = (performance.now() - t0) / recipes.length
    expect(thumbMs).toBeLessThan(400)
    const d = deps(fakeSpawner().spawn)
    const t1 = performance.now()
    await renderEvidence(pick('no_helmet', 'normal'), 'clip', d)
    expect(performance.now() - t1).toBeLessThan(6000)
  })
})

const hasFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0

describe.skipIf(!hasFfmpeg)('renderEvidence (real ffmpeg)', () => {
  it('writes a real JPEG and a real MP4, and the same recipe gives the same JPEG bytes', async () => {
    const d = deps(undefined)
    const recipe = pick('no_helmet', 'normal')
    const jpg = await renderEvidence(recipe, 'thumbnail', d)
    const bytes = readFileSync(jpg.path)
    expect([...bytes.subarray(0, 3)]).toEqual([0xff, 0xd8, 0xff])
    expect(jpg.bytes).toBe(bytes.length)
    const probe = spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', jpg.path], { encoding: 'utf8' })
    if (probe.status === 0) expect(probe.stdout.trim()).toBe('1280,720')
    const mp4 = await renderEvidence(recipe, 'clip', d)
    expect(readFileSync(mp4.path).subarray(4, 8).toString('latin1')).toBe('ftyp')
    expect(mp4.durationMs).toBe(6000)
    const info = spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_name,profile,pix_fmt,r_frame_rate,nb_frames', '-of', 'default=nw=1', mp4.path], { encoding: 'utf8' })
    if (info.status === 0) {
      expect(info.stdout).toContain('codec_name=h264')
      expect(info.stdout).toContain('profile=Constrained Baseline')
      expect(info.stdout).toContain('pix_fmt=yuv420p')
      expect(info.stdout).toContain('r_frame_rate=15/1')
      expect(info.stdout).toContain('nb_frames=90')
    }
    const again = await renderEvidence({ ...recipe }, 'thumbnail', deps(undefined))
    expect(again.sha256).toBe(jpg.sha256)
  }, 60_000)

  it('fails with a clear error when ffmpeg is not found', async () => {
    const d = deps(undefined, { ffmpegPath: '/nonexistent/ffmpeg' })
    await expect(renderEvidence(pick('no_vest', 'normal'), 'thumbnail', d)).rejects.toThrow('ffmpeg not found')
  })
})

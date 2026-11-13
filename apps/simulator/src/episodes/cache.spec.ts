import { existsSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { EpisodeCache } from './cache.ts'
import type { Produced } from './cache.ts'
import { tempDir } from './test-support.ts'

const ID_A = '11111111-1111-4111-8111-111111111111'
const ID_B = '22222222-2222-4222-8222-222222222222'
const ID_C = '33333333-3333-4333-8333-333333333333'
const produced: Produced = { frame: { width: 1280, height: 720 }, boxes: [{ kind: 'person', bbox: [1, 2, 3, 4] }] }

let temp: ReturnType<typeof tempDir> | null = null
afterEach(() => { temp?.cleanup(); temp = null })

function make(maxBytes?: number): EpisodeCache {
  temp = tempDir()
  return new EpisodeCache(join(temp.dir, 'cache'), maxBytes)
}

const writer = (size: number) => (tmp: string): Promise<Produced> => {
  writeFileSync(tmp, Buffer.alloc(size, 7))
  return Promise.resolve(produced)
}

describe('episode cache', () => {
  it('misses, renders once and then hits without rendering', async () => {
    const cache = make()
    let calls = 0
    const produce = (tmp: string): Promise<Produced> => { calls++; return writer(100)(tmp) }
    const first = await cache.getOrCreate('P-01', ID_A, 'thumbnail', produce)
    const second = await cache.getOrCreate('P-01', ID_A, 'thumbnail', produce)
    expect(calls).toBe(1)
    expect(second).toEqual(first)
    expect(first.path).toBe(join(cache.dir, 'P-01', `${ID_A}.jpg`))
    expect(first.bytes).toBe(100)
    expect(first.sha256).toMatch(/^[0-9a-f]{64}$/)
    expect(first.boxes).toEqual(produced.boxes)
    expect(readdirSync(join(cache.dir, 'P-01')).sort()).toEqual([`${ID_A}.jpg`, `${ID_A}.jpg.json`])
  })

  it('uses .mp4 for a clip and keeps the duration', async () => {
    const cache = make()
    const result = await cache.getOrCreate('P-02', ID_A, 'clip', tmp => writer(50)(tmp).then(p => ({ ...p, durationMs: 6000 })))
    expect(result.path.endsWith(`${ID_A}.mp4`)).toBe(true)
    expect(result.durationMs).toBe(6000)
  })

  it('renders again when the file is gone or its size changed', async () => {
    const cache = make()
    let calls = 0
    const produce = (tmp: string): Promise<Produced> => { calls++; return writer(100)(tmp) }
    const first = await cache.getOrCreate('P-01', ID_A, 'thumbnail', produce)
    writeFileSync(first.path, 'short')
    await cache.getOrCreate('P-01', ID_A, 'thumbnail', produce)
    expect(calls).toBe(2)
    rmSync(first.path)
    await cache.getOrCreate('P-01', ID_A, 'thumbnail', produce)
    expect(calls).toBe(3)
  })

  it('shares one render between concurrent calls of the same id (single flight)', async () => {
    const cache = make()
    let calls = 0
    let release: () => void = () => undefined
    const gate = new Promise<void>(resolve => { release = resolve })
    const produce = async (tmp: string): Promise<Produced> => { calls++; await gate; return writer(10)(tmp) }
    const all = [1, 2, 3, 4].map(() => cache.getOrCreate('P-01', ID_A, 'thumbnail', produce))
    release()
    const results = await Promise.all(all)
    expect(calls).toBe(1)
    expect(new Set(results.map(r => r.sha256)).size).toBe(1)
  })

  it('renders different ids and kinds independently', async () => {
    const cache = make()
    let calls = 0
    const produce = (tmp: string): Promise<Produced> => { calls++; return writer(10)(tmp) }
    await Promise.all([
      cache.getOrCreate('P-01', ID_A, 'thumbnail', produce),
      cache.getOrCreate('P-01', ID_B, 'thumbnail', produce),
      cache.getOrCreate('P-01', ID_A, 'clip', produce),
    ])
    expect(calls).toBe(3)
  })

  it('evicts the least recently used files when it is over its limit', async () => {
    const cache = make(2500)
    await cache.getOrCreate('P-01', ID_A, 'thumbnail', writer(1000))
    await cache.getOrCreate('P-01', ID_B, 'thumbnail', writer(1000))
    // A is used again: B becomes the least recently used.
    expect(cache.lookup('P-01', ID_A, 'thumbnail')).not.toBeNull()
    await cache.getOrCreate('P-01', ID_C, 'thumbnail', writer(1000))
    expect(cache.lookup('P-01', ID_B, 'thumbnail')).toBeNull()
    expect(existsSync(cache.files('P-01', ID_B, 'thumbnail').file)).toBe(false)
    expect(existsSync(cache.files('P-01', ID_B, 'thumbnail').sidecar)).toBe(false)
    expect(cache.lookup('P-01', ID_A, 'thumbnail')).not.toBeNull()
    expect(cache.lookup('P-01', ID_C, 'thumbnail')).not.toBeNull()
    expect(cache.totalBytes).toBeLessThanOrEqual(2500)
  })

  it('keeps the file it just wrote even when it alone is over the limit', async () => {
    const cache = make(10)
    const result = await cache.getOrCreate('P-01', ID_A, 'thumbnail', writer(500))
    expect(existsSync(result.path)).toBe(true)
  })

  it('reads the files already on disk when it starts', async () => {
    const cache = make()
    await cache.getOrCreate('P-01', ID_A, 'thumbnail', writer(300))
    const reopened = new EpisodeCache(cache.dir, 400)
    await reopened.getOrCreate('P-01', ID_B, 'thumbnail', writer(300))
    expect(reopened.lookup('P-01', ID_A, 'thumbnail')).toBeNull()
    expect(reopened.lookup('P-01', ID_B, 'thumbnail')).not.toBeNull()
  })

  it('removes the temporary file when the producer fails and leaves no entry', async () => {
    const cache = make()
    const failing = async (tmp: string): Promise<Produced> => { writeFileSync(tmp, 'partial'); throw new Error('encoder failed') }
    await expect(cache.getOrCreate('P-01', ID_A, 'thumbnail', failing)).rejects.toThrow('encoder failed')
    expect(readdirSync(join(cache.dir, 'P-01'))).toEqual([])
    expect(cache.lookup('P-01', ID_A, 'thumbnail')).toBeNull()
    // The id can be rendered again.
    await expect(cache.getOrCreate('P-01', ID_A, 'thumbnail', writer(5))).resolves.toBeDefined()
  })

  it.each([
    ['../etc', ID_A], ['P-01/../..', ID_A], ['P-1', ID_A], ['p-01', ID_A], ['P-01', '../../x'], ['P-01', `${ID_A}/../x`],
    ['P-01', 'not-a-uuid'], ['P-01', ''], ['', ID_A], ['P-01\u0000', ID_A], ['P-01', `${ID_A}.jpg`],
  ])('rejects the ids %s and %s (path safety)', async (pointId, findingId) => {
    const cache = make()
    expect(() => cache.files(pointId, findingId, 'thumbnail')).toThrow('invalid evidence id')
    await expect(Promise.resolve().then(() => cache.getOrCreate(pointId, findingId, 'clip', writer(1)))).rejects.toThrow('invalid evidence id')
  })

  it('writes only inside its folder and normalizes the case of the id', () => {
    const cache = make()
    const { file, sidecar } = cache.files('P-03', ID_A.toUpperCase(), 'clip')
    expect(file).toBe(join(cache.dir, 'P-03', `${ID_A}.mp4`))
    expect(sidecar).toBe(`${file}.json`)
  })
})

// Import of the development seed (ADR 0020): the frozen bundle, invalid lines, an incomplete manifest, file limits.
import { appendFile, cp, mkdtemp, readFile, rm, symlink, truncate, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { seed } from '@gchub/edge-contract'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { SEED_DIR, SEED_MANIFEST } from '../tests/seed-data'
import { importSeed, readSeedFile, readSeedManifest, startSeedLoader } from './seed'
import { Ola1Store } from './store'

const dirs: string[] = []
async function copyOfSeed(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'ola1-seed-'))
  dirs.push(dir)
  await cp(SEED_DIR, dir, { recursive: true })
  return dir
}

beforeAll(() => {
  vi.spyOn(console, 'info').mockImplementation(() => undefined)
})
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

describe('the frozen bundle', () => {
  it('loads every file with the counts of its manifest, and never logs a value of a record', async () => {
    const manifest = await readSeedManifest(SEED_DIR)
    expect(manifest.ok).toBe(true)
    const store = new Ola1Store()
    const log = vi.mocked(console.info)
    log.mockClear()
    const result = await importSeed(store, SEED_DIR, (manifest as { manifest: seed.SeedManifest }).manifest)
    for (const [file, n] of Object.entries(SEED_MANIFEST.counts)) expect(result.counts[file], file).toMatchObject({ loaded: n, invalid: 0, refusedFile: null })
    expect(store.inventory.size).toBe(SEED_MANIFEST.points.length)
    expect(store.seedScopes.get('u-analyst-03')).toEqual(['P-01', 'P-02'])
    expect(log).not.toHaveBeenCalled()
  })
})

describe('invalid input', () => {
  it('skips and counts invalid lines, and keeps the valid ones', async () => {
    const dir = await copyOfSeed()
    await appendFile(join(dir, 'outages.ndjson'), '{not json\n{"pointId":"P-01","start":"2026-11-01T00:00:00Z","end":null,"cause":"link","note":"x","personId":"p-1"}\n' + `${'x'.repeat(17 * 1024)}\n`)
    const manifest = (await readSeedManifest(dir)) as { manifest: seed.SeedManifest }
    const log = vi.mocked(console.info)
    log.mockClear()
    const store = new Ola1Store()
    const result = await importSeed(store, dir, manifest.manifest)
    expect(result.counts.outages).toMatchObject({ loaded: SEED_MANIFEST.counts.outages, invalid: 3 })
    const line = log.mock.calls.map(c => String(c[0])).find(l => l.includes('seed_lines_invalid'))!
    expect(JSON.parse(line)).toMatchObject({ file: 'outages.ndjson', count: 3, reasons: 'invalid_json:1,invalid_record:1,too_long:1' })
    expect(line).not.toContain('personId')
  })

  it('counts a record of a point without inventory as invalid', async () => {
    const dir = await copyOfSeed()
    await appendFile(join(dir, 'outages.ndjson'), '{"pointId":"P-42","start":"2026-11-01T00:00:00Z","end":null,"cause":"link","note":"x"}\n')
    const result = await importSeed(new Ola1Store(), dir, ((await readSeedManifest(dir)) as { manifest: seed.SeedManifest }).manifest)
    expect(result.counts.outages).toMatchObject({ loaded: SEED_MANIFEST.counts.outages, invalid: 1 })
  })

  it('refuses a file over its byte limit before reading it, and a symbolic link', async () => {
    const dir = await copyOfSeed()
    const spec = seed.seedFiles.find(s => s.key === 'maintenance')!
    await truncate(join(dir, spec.name), spec.maxBytes + 1)
    expect((await readSeedFile(dir, spec)).refused).toBe('too_large')
    await rm(join(dir, 'incidents.ndjson'))
    await symlink(join(SEED_DIR, 'incidents.ndjson'), join(dir, 'incidents.ndjson'))
    expect((await readSeedFile(dir, seed.seedFiles.find(s => s.key === 'incidents')!)).refused).toBe('not_a_file')
    const result = await importSeed(new Ola1Store(), dir, ((await readSeedManifest(dir)) as { manifest: seed.SeedManifest }).manifest)
    expect(result.counts.maintenance).toMatchObject({ loaded: 0, refusedFile: 'too_large' })
    expect(result.counts.incidents).toMatchObject({ loaded: 0, refusedFile: 'not_a_file' })
  })

  it('accepts a bundle without the optional health file', async () => {
    const dir = await copyOfSeed()
    await rm(join(dir, 'health.ndjson'))
    const result = await importSeed(new Ola1Store(), dir, ((await readSeedManifest(dir)) as { manifest: seed.SeedManifest }).manifest)
    expect(result.counts.health).toMatchObject({ loaded: 0, refusedFile: null })
  })
})

describe('the manifest and the loader', () => {
  it('refuses a missing, invalid, too long or incomplete manifest', async () => {
    const dir = await copyOfSeed()
    const text = await readFile(join(dir, 'manifest.json'), 'utf8')
    await writeFile(join(dir, 'manifest.json'), JSON.stringify({ ...JSON.parse(text), complete: undefined }))
    expect(await readSeedManifest(dir)).toEqual({ ok: false, reason: 'incomplete' })
    await writeFile(join(dir, 'manifest.json'), '{"seedVersion":2}')
    expect(await readSeedManifest(dir)).toEqual({ ok: false, reason: 'invalid' })
    await writeFile(join(dir, 'manifest.json'), 'x'.repeat(9000))
    expect(await readSeedManifest(dir)).toEqual({ ok: false, reason: 'too_long' })
    await rm(join(dir, 'manifest.json'))
    expect(await readSeedManifest(dir)).toEqual({ ok: false, reason: 'missing' })
  })

  it('waits for complete: true, starts empty after the wait, logs the wait once and loads the seed later', async () => {
    const dir = await copyOfSeed()
    const text = await readFile(join(dir, 'manifest.json'), 'utf8')
    await writeFile(join(dir, 'manifest.json'), JSON.stringify({ ...JSON.parse(text), complete: undefined }))
    const log = vi.mocked(console.info)
    log.mockClear()
    const store = new Ola1Store()
    const loader = startSeedLoader(store, { dir, waitMs: 50, retryMs: 20 })
    expect(await loader.ready).toBe(false)
    expect(store.inventory.size).toBe(0)
    await new Promise(resolve => setTimeout(resolve, 60))
    await writeFile(join(dir, 'manifest.json'), text)
    const result = await loader.loaded
    expect(result.counts.findings?.loaded).toBe(SEED_MANIFEST.counts.findings)
    expect(store.findings).toHaveLength(SEED_MANIFEST.counts.findings!)
    const lines = log.mock.calls.map(c => JSON.parse(String(c[0])) as { action: string, reason?: string })
    expect(lines.filter(l => l.action === 'seed_waiting')).toEqual([expect.objectContaining({ reason: 'incomplete' })])
    expect(lines.some(l => l.action === 'seed_loaded')).toBe(true)
    // No path of the folder in any line.
    expect(log.mock.calls.map(c => String(c[0])).join('\n')).not.toContain(dir)
  })

  it('loads a new bundle into a new store when the simulator writes it again (another generatedAt), and keeps the store while it writes', async () => {
    const dir = await copyOfSeed()
    const text = await readFile(join(dir, 'manifest.json'), 'utf8')
    const replaced: Ola1Store[] = []
    const store = new Ola1Store()
    const loader = startSeedLoader(store, { dir, waitMs: 1000, retryMs: 20, onReplace: next => replaced.push(next) })
    await loader.loaded
    // The writer starts again: no manifest for a while, then a complete one of another run.
    await rm(join(dir, 'manifest.json'))
    await new Promise(resolve => setTimeout(resolve, 60))
    expect(replaced).toHaveLength(0)
    await writeFile(join(dir, 'manifest.json'), JSON.stringify({ ...JSON.parse(text), generatedAt: '2026-11-10T18:05:00Z' }))
    await vi.waitFor(() => expect(replaced).toHaveLength(1), { timeout: 5000 })
    expect(replaced[0]).not.toBe(store)
    expect(replaced[0]!.findings).toHaveLength(SEED_MANIFEST.counts.findings!)
    loader.stop()
  })
})


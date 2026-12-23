// Import of the development seed (ADR 0020): the frozen bundle, invalid lines, an incomplete manifest, file limits.
import { appendFile, cp, mkdtemp, readFile, rm, symlink, truncate, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { seed } from '@gchub/edge-contract'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { SEED_DIR, SEED_MANIFEST } from '../tests/seed-data'
import { buildSeedStore, importSeed, LineSplitter, normalizeSeedInstants, readSeedFile, readSeedManifest, startSeedLoader } from './seed'
import { TowerStore } from './store'

const dirs: string[] = []
async function copyOfSeed(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'tower-seed-'))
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
    const store = new TowerStore()
    const log = vi.mocked(console.info)
    log.mockClear()
    const result = await importSeed(store, SEED_DIR, (manifest as { manifest: seed.SeedManifest }).manifest)
    for (const [file, n] of Object.entries(SEED_MANIFEST.counts)) expect(result.counts[file], file).toMatchObject({ loaded: n, invalid: 0, refusedFile: null })
    expect(store.inventory.size).toBe(SEED_MANIFEST.points.length)
    expect(store.seedScopes.get('u-analyst-03')).toEqual(['P-01', 'P-02'])
    expect(log).not.toHaveBeenCalled()
  })

  it('keeps every instant in the millisecond form of the live data and of a load (the bundle has "...45Z")', async () => {
    const raw = await readFile(join(SEED_DIR, 'findings.ndjson'), 'utf8')
    expect(raw).toMatch(/"capturedAt":"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z"/)
    const store = new TowerStore()
    await importSeed(store, SEED_DIR, ((await readSeedManifest(SEED_DIR)) as { manifest: seed.SeedManifest }).manifest)
    const instants: string[] = []
    const walk = (value: unknown): void => {
      if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(value)) instants.push(value)
      else if (Array.isArray(value)) value.forEach(walk)
      else if (value && typeof value === 'object') Object.values(value).forEach(walk)
    }
    walk({ findings: store.findings, outages: store.outages, incidents: store.incidents, maintenance: store.maintenance, audit: store.seedAudit, health: [...store.healthLog.values()], samples: [...store.samples.values()] })
    expect(instants.length).toBeGreaterThan(10_000)
    expect(instants.filter(i => !/\.\d{3}Z$/.test(i))).toEqual([])
  })
})

describe('normalizeSeedInstants', () => {
  it('rewrites only UTC instants, at any depth, and leaves dates, times, offsets and invalid instants as they are', () => {
    const record = { at: '2026-10-11T18:32:45Z', nested: { list: ['2026-10-11T18:32:45.5Z', 'x'], day: '2026-10-11', time: '06:30' }, offset: '2026-10-11T18:32:45-03:00', bad: '2026-13-45T99:99:99Z', n: 3, none: null }
    normalizeSeedInstants(record)
    expect(record).toEqual({ at: '2026-10-11T18:32:45.000Z', nested: { list: ['2026-10-11T18:32:45.500Z', 'x'], day: '2026-10-11', time: '06:30' }, offset: '2026-10-11T18:32:45-03:00', bad: '2026-13-45T99:99:99Z', n: 3, none: null })
  })
})

describe('invalid input', () => {
  it('skips and counts invalid lines, and keeps the valid ones', async () => {
    const dir = await copyOfSeed()
    await appendFile(join(dir, 'outages.ndjson'), '{not json\n{"pointId":"P-01","start":"2026-11-01T00:00:00Z","end":null,"cause":"link","note":"x","personId":"p-1"}\n' + `${'x'.repeat(17 * 1024)}\n`)
    const manifest = (await readSeedManifest(dir)) as { manifest: seed.SeedManifest }
    const log = vi.mocked(console.info)
    log.mockClear()
    const store = new TowerStore()
    const result = await importSeed(store, dir, manifest.manifest)
    expect(result.counts.outages).toMatchObject({ loaded: SEED_MANIFEST.counts.outages, invalid: 3 })
    const line = log.mock.calls.map(c => String(c[0])).find(l => l.includes('seed_lines_invalid'))!
    expect(JSON.parse(line)).toMatchObject({ file: 'outages.ndjson', count: 3, reasons: 'invalid_json:1,invalid_record:1,too_long:1' })
    expect(line).not.toContain('personId')
  })

  it('counts a record of a point without inventory as invalid', async () => {
    const dir = await copyOfSeed()
    await appendFile(join(dir, 'outages.ndjson'), '{"pointId":"P-42","start":"2026-11-01T00:00:00Z","end":null,"cause":"link","note":"x"}\n')
    const result = await importSeed(new TowerStore(), dir, ((await readSeedManifest(dir)) as { manifest: seed.SeedManifest }).manifest)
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
    const result = await importSeed(new TowerStore(), dir, ((await readSeedManifest(dir)) as { manifest: seed.SeedManifest }).manifest)
    expect(result.counts.maintenance).toMatchObject({ loaded: 0, refusedFile: 'too_large' })
    expect(result.counts.incidents).toMatchObject({ loaded: 0, refusedFile: 'not_a_file' })
  })

  it('accepts a bundle without the optional health file', async () => {
    const dir = await copyOfSeed()
    await rm(join(dir, 'health.ndjson'))
    const result = await importSeed(new TowerStore(), dir, ((await readSeedManifest(dir)) as { manifest: seed.SeedManifest }).manifest)
    expect(result.counts.health).toMatchObject({ loaded: 0, refusedFile: null })
  })
})

describe('authorization never comes from the history', () => {
  const auditLine = (target: string, reason: string) => JSON.stringify({ id: `a-${target}`, at: '2026-11-10T17:00:00Z', action: 'user_scope_update', user: { sub: 'admin', name: 'Ana Admin' }, role: 'admin', target: { kind: 'user', id: target }, reason, result: 'ok' })

  it('ignores a scope change written in a seed audit line, and marks every seed audit row as seed', async () => {
    const dir = await copyOfSeed()
    await appendFile(join(dir, 'audit.ndjson'), `${auditLine('u-analyst-03', 'P-01, P-02 -> todos')}\n${auditLine('analista', 'todos -> P-03')}\n${auditLine('u-test-new', 'ninguno -> todos')}\n`)
    const store = new TowerStore()
    const result = await importSeed(store, dir, ((await readSeedManifest(dir)) as { manifest: seed.SeedManifest }).manifest)
    expect(result.counts.audit).toMatchObject({ loaded: SEED_MANIFEST.counts.audit! + 3, invalid: 0 })
    expect([...store.seedScopes.entries()]).toEqual([['u-analyst-03', ['P-01', 'P-02']]])
    expect(store.seedAudit.every(a => a.source === 'seed')).toBe(true)
    // The actors of the history are kept users (never evicted from the list of known users).
    expect(store.knownUsers.get('admin')?.seed).toBe(true)
  })

  it('takes the initial scopes only from scopes.ndjson, and refuses a line with a point that is not in the inventory', async () => {
    const dir = await copyOfSeed()
    await appendFile(join(dir, 'scopes.ndjson'), [
      '{"sub":"u-test-a","pointScope":["P-42"]}',
      '{"sub":"u-test-b","pointScope":["P-03","P-04"]}',
      '{"sub":"u-analyst-03","pointScope":"all"}',
      '{"sub":"u-test-c","pointScope":["P-01"],"role":"admin"}',
      '{"sub":"u-test-d","pointScope":[]}',
    ].join('\n') + '\n')
    const store = new TowerStore()
    const result = await importSeed(store, dir, ((await readSeedManifest(dir)) as { manifest: seed.SeedManifest }).manifest)
    // Unknown point and a second line of the same user: refused by the app. Unknown field and empty list: by the schema.
    expect(result.counts.scopes).toMatchObject({ loaded: 2, invalid: 4 })
    expect(Object.fromEntries(store.seedScopes)).toEqual({ 'u-analyst-03': ['P-01', 'P-02'], 'u-test-b': ['P-03', 'P-04'] })
  })

  it(`stops ${seed.SEED_MAX_SCOPES} lines into scopes.ndjson`, async () => {
    const dir = await copyOfSeed()
    const lines = Array.from({ length: seed.SEED_MAX_SCOPES + 5 }, (_, i) => `{"sub":"u-test-${i}","pointScope":["P-01"]}`)
    await writeFile(join(dir, 'scopes.ndjson'), `${lines.join('\n')}\n`)
    const res = await readSeedFile(dir, seed.seedFiles.find(s => s.key === 'scopes')!)
    expect(res.records).toHaveLength(seed.SEED_MAX_SCOPES)
    expect(res.invalid).toEqual({ too_many_lines: 1 })
  })
})

describe('robust reading', () => {
  const spec = (key: seed.SeedFileSpec['key']) => seed.seedFiles.find(s => s.key === key)!

  it('refuses a file that grows past its limit after the check (it counts the bytes while it reads)', async () => {
    const dir = await copyOfSeed()
    const file = join(dir, 'maintenance.ndjson')
    const size = (await readFile(file)).byteLength
    const small = { ...spec('maintenance'), maxBytes: size + 100 }
    let grown = false
    const grow = { tick: async () => {
      if (grown) return
      grown = true
      await appendFile(file, `${'{"x":1}\n'.repeat(500)}`)
    } }
    const res = await readSeedFile(dir, small, grow)
    expect(grown).toBe(true)
    expect(res).toEqual({ records: [], invalid: {}, refused: 'too_large' })
  })

  it('refuses a symbolic link for the manifest too', async () => {
    const dir = await copyOfSeed()
    await rm(join(dir, 'manifest.json'))
    await symlink(join(SEED_DIR, 'manifest.json'), join(dir, 'manifest.json'))
    expect(await readSeedManifest(dir)).toEqual({ ok: false, reason: 'not_a_file' })
  })

  it('cuts an over-long last line without a newline, and keeps the lines before it', async () => {
    const dir = await copyOfSeed()
    await appendFile(join(dir, 'outages.ndjson'), 'x'.repeat(200 * 1024))
    const res = await readSeedFile(dir, spec('outages'))
    expect(res.records).toHaveLength(SEED_MANIFEST.counts.outages!)
    expect(res.invalid).toEqual({ too_long: 1 })
  })

  it('splits lines across chunks and drops an over-long line as soon as it passes the limit', () => {
    const splitter = new LineSplitter(8)
    expect(splitter.push(Buffer.from('ab'))).toEqual([])
    expect(splitter.push(Buffer.from('c\r\n12345678'))).toEqual(['abc'])
    expect(splitter.push(Buffer.from('9xxxxxxxxxxxxxxxxxxx'))).toEqual([])
    expect(splitter.push(Buffer.from('yyy\n\nok\n'))).toEqual([null, 'ok'])
    expect(splitter.push(Buffer.from('ñ'))).toEqual([])
    expect(splitter.end()).toEqual(['ñ'])
  })

  it('keeps the event loop free while it reads and applies a large valid bundle (a timer keeps firing)', async () => {
    const dir = await copyOfSeed()
    // About 12 MB of valid observation lines more (they go past the bucket bound of P-01: counted, not stored).
    const base = Date.parse('2026-09-01T00:00:00Z')
    const lines: string[] = []
    for (let i = 0; i < 60_000; i++) {
      const start = base + i * 300_000
      lines.push(JSON.stringify({ pointId: 'P-01', zoneId: 'Z-P01-ACC', periodStart: new Date(start).toISOString(), periodEnd: new Date(start + 300_000).toISOString(), condition: 'normal', observations: 4, compliant: 3, noHelmet: 1, noVest: 0, dataGap: false }))
    }
    await appendFile(join(dir, 'observations.ndjson'), `${lines.join('\n')}\n`)
    let ticks = 0
    let last = performance.now()
    let longest = 0
    const timer = setInterval(() => {
      const now = performance.now()
      longest = Math.max(longest, now - last)
      last = now
      ticks++
    }, 5)
    const started = performance.now()
    const { store, result } = await buildSeedStore(dir, ((await readSeedManifest(dir)) as { manifest: seed.SeedManifest }).manifest)
    const took = performance.now() - started
    clearInterval(timer)
    expect(result.counts.findings?.loaded).toBe(SEED_MANIFEST.counts.findings)
    expect(store.findings).toHaveLength(SEED_MANIFEST.counts.findings!)
    // The load takes long enough to measure, and the timer never waits much longer than a slice.
    expect(took).toBeGreaterThan(100)
    expect(ticks).toBeGreaterThan(took / 50)
    expect(longest).toBeLessThan(150)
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
    const store = new TowerStore()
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
    const replaced: TowerStore[] = []
    const store = new TowerStore()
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


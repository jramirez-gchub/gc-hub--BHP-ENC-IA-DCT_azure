import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { silentLogger } from '../edge/test-support.ts'
import { loadFaena } from '../faena/load.ts'
import { prepareSeed } from './seed.ts'

const dirs: string[] = []
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })

describe('prepareSeed', () => {
  it('reuses a recent seed of this generator, and writes a new one over a seed without scopes.ndjson (older generator)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sim-seed-'))
    dirs.push(dir)
    const faena = await loadFaena()
    const now = new Date('2026-11-10T18:00:00Z')
    const options = { faena, dir, maxAgeMin: 60, seed: 1, now, days: 2, log: silentLogger() }
    expect((await prepareSeed(options)).reused).toBe(false)
    expect(readFileSync(join(dir, 'scopes.ndjson'), 'utf8')).toBe('{"sub":"u-analyst-03","pointScope":["P-01","P-02"]}\n')
    expect((await prepareSeed({ ...options, now: new Date(now.getTime() + 60_000) })).reused).toBe(true)
    // A manifest of an older generator: no `scopes` count. It is never reused.
    const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')) as { counts: Record<string, number> }
    delete manifest.counts.scopes
    writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest))
    rmSync(join(dir, 'scopes.ndjson'))
    expect((await prepareSeed({ ...options, now: new Date(now.getTime() + 120_000) })).reused).toBe(false)
    expect(readFileSync(join(dir, 'scopes.ndjson'), 'utf8')).toContain('u-analyst-03')
  })
})

import { mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { readNdjson } from '../detector/test-support.ts'
import { createLedger } from './ledger.ts'
import type { LedgerEntry } from './ledger.ts'

let dir = ''
afterEach(() => { if (dir) rmSync(dir, { recursive: true, force: true }) })

const entry = (n: number): LedgerEntry => ({
  event: 'finding.opened', findingId: `f${n}`, type: 'sin_casco', severity: 'critico', point: 'P-01',
  cameraId: 'cam', zoneId: null, tick: n, simTime: '2026-11-12T08:00:00-03:00',
})

describe('ledger', () => {
  it('creates the folder and a 0600 file named after the start time, and writes lines in order', async () => {
    dir = mkdtempSync(join(tmpdir(), 'sim-ledger-'))
    let n = 0
    const ledger = createLedger({ dir: join(dir, 'a', 'ledger'), now: () => new Date(Date.UTC(2026, 0, 1, 0, 0, n++)) })
    expect(ledger.path).toMatch(/ledger-2026-01-01T00-00-00-000Z\.ndjson$/)
    for (let i = 0; i < 50; i++) ledger.append(entry(i))
    await ledger.close()
    ledger.append(entry(99)) // ignored after close
    expect(statSync(ledger.path).mode & 0o777).toBe(0o600)
    const lines = readNdjson(ledger.path)
    expect(lines.map(l => l.tick)).toEqual(Array.from({ length: 50 }, (_, i) => i))
    expect(typeof lines[0].wallTime).toBe('string')
  })
})

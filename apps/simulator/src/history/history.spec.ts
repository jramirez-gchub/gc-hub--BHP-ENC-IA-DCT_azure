import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { seed } from '@gchub/edge-contract'
import type { Inventory } from '@gchub/edge-contract'
import { loadFaena } from '../faena/load.ts'
import type { Faena } from '../faena/load.ts'
import { pointInPolygon } from '../world/zones.ts'
import { generateHistory } from './generate.ts'
import { findingRecipeSchema } from './types.ts'
import type { History } from './types.ts'
import { ALL_DEV_USERS, reviewersOf } from './users.ts'
import { serializeRecipes, serializeSeedBundle, writeRecipes, writeSeedBundle } from './write.ts'

const NOW = new Date('2026-11-10T15:00:00-03:00')
const DAY = 86_400_000
const ms = (iso: string): number => Date.parse(iso)

let faena: Faena
let history: History
let generationMs = 0

beforeAll(async () => {
  faena = await loadFaena()
  const t0 = performance.now()
  history = generateHistory({ faena, now: NOW, days: 30, seed: 1 })
  generationMs = performance.now() - t0
})

const inventoryOf = (pointId: string): Inventory => {
  const found = history.inventory.find(i => i.pointId === pointId)
  if (found === undefined) throw new Error(`no inventory for ${pointId}`)
  return found
}
const outagesOf = (pointId: string) => history.outages.filter(o => o.pointId === pointId)
const during = (t: number, o: { start: string, end: string | null }): boolean => t >= ms(o.start) && t < (o.end === null ? NOW.getTime() : ms(o.end))

describe('history generator', () => {
  it('gives the same bundle for the same inputs and another bundle for another seed', () => {
    const again = serializeSeedBundle(generateHistory({ faena, now: NOW, days: 30, seed: 1 }))
    const first = serializeSeedBundle(history)
    expect([...again.files]).toEqual([...first.files])
    const other = serializeSeedBundle(generateHistory({ faena, now: NOW, days: 30, seed: 2 }))
    expect(other.files.get('findings.ndjson')).not.toBe(first.files.get('findings.ndjson'))
    expect(other.files.get('inventory.ndjson')).toBe(first.files.get('inventory.ndjson'))
  })

  it('takes less than 5 s', () => {
    expect(generationMs).toBeLessThan(5000)
  })

  it('writes lines that validate against the seed schemas and a complete manifest', () => {
    const bundle = serializeSeedBundle(history)
    for (const spec of seed.seedFiles) {
      const text = bundle.files.get(spec.name) ?? ''
      const lines = text.split('\n').filter(line => line !== '')
      expect(lines.length, spec.name).toBe(bundle.manifest.counts[spec.key])
      for (const line of lines) {
        const parsed = seed.parseSeedLine(spec.schema, line, spec.maxLineBytes)
        expect(parsed.ok, `${spec.name}: ${parsed.ok ? '' : parsed.issues.join('; ')}`).toBe(true)
      }
    }
    const manifest = seed.parseSeedManifest(bundle.files.get(seed.SEED_MANIFEST_FILE) ?? '')
    expect(manifest.ok && seed.isSeedReady(manifest.value)).toBe(true)
    expect(bundle.manifest.points).toHaveLength(10)
  })

  it('writes the initial scope of the scoped development user only (scopes.ndjson)', () => {
    expect(history.scopes).toEqual([{ sub: 'u-analyst-03', pointScope: ['P-01', 'P-02'] }])
    const text = serializeSeedBundle(history).files.get('scopes.ndjson')
    expect(text).toBe('{"sub":"u-analyst-03","pointScope":["P-01","P-02"]}\n')
  })

  it('rejects invalid options', () => {
    expect(() => generateHistory({ faena, now: new Date('nope') })).toThrow(RangeError)
    expect(() => generateHistory({ faena, now: NOW, days: 0 })).toThrow(RangeError)
    expect(() => generateHistory({ faena, now: NOW, days: 61 })).toThrow(RangeError)
    expect(() => generateHistory({ faena, now: NOW, seed: -1 })).toThrow(RangeError)
  })
})

describe('history invariants', () => {
  it('keeps every time inside the window and not after now', () => {
    const start = NOW.getTime() - 30 * DAY, now = NOW.getTime()
    const inWindow = (iso: string | null): boolean => iso === null || (ms(iso) >= start && ms(iso) <= now)
    for (const f of history.findings) {
      for (const t of [f.capturedAt, f.detectedAt, f.publishedAt, f.closedAt, f.review.decidedAt, f.preserved?.at ?? null]) expect(inWindow(t), f.findingId).toBe(true)
    }
    for (const o of history.observations) expect(inWindow(o.periodStart) && inWindow(o.periodEnd)).toBe(true)
    for (const o of history.outages) expect(inWindow(o.start) && inWindow(o.end)).toBe(true)
    for (const t of history.telemetry) expect(ms(t.observedAt) > now - DAY && ms(t.observedAt) <= now).toBe(true)
    for (const h of history.health) expect(ms(h.observedAt) >= now - 7 * DAY && ms(h.observedAt) <= now).toBe(true)
    for (const i of history.incidents) expect(inWindow(i.openedAt) && inWindow(i.resolvedAt)).toBe(true)
    for (const a of history.audit) expect(inWindow(a.at)).toBe(true)
    for (const m of history.maintenance) expect(m.status === 'scheduled' ? ms(m.start) > now : ms(m.end) <= now).toBe(true)
  })

  it('publishes after the capture, counts compliant under observations and is sorted by capture time', () => {
    for (const f of history.findings) {
      if (f.publishedAt !== null) expect(ms(f.publishedAt)).toBeGreaterThanOrEqual(ms(f.capturedAt))
      expect(ms(f.detectedAt)).toBeGreaterThanOrEqual(ms(f.capturedAt))
    }
    for (const o of history.observations) expect(o.compliant).toBeLessThanOrEqual(o.observations)
    const times = history.findings.map(f => f.capturedAt)
    expect([...times].sort()).toEqual(times)
    expect(new Set(history.findings.map(f => f.findingId)).size).toBe(history.findings.length)
  })

  it('places a finding only in a zone where its type is active, with a camera of the zone and a location inside it', () => {
    for (const f of history.findings) {
      const zone = inventoryOf(f.pointId).zones.find(z => z.zoneId === f.zoneId)
      expect(zone, f.zoneId ?? 'null').toBeDefined()
      expect(zone?.activeEventTypeIds).toContain(f.eventTypeId)
      expect(zone?.cameraIds).toContain(f.cameraId)
      expect(pointInPolygon(zone?.polygon ?? [], f.location.x, f.location.y)).toBe(true)
    }
  })

  it('has findings only at operating points after their activation', () => {
    for (const f of history.findings) {
      const inventory = inventoryOf(f.pointId)
      expect(inventory.activation).toBe('operating')
      expect(ms(f.capturedAt)).toBeGreaterThanOrEqual(ms(inventory.activatedAt ?? '2100-01-01T00:00:00Z'))
    }
    const notActivated = history.inventory.filter(i => i.activation === 'not_activated').map(i => i.pointId)
    expect(notActivated).toEqual(['P-05', 'P-06', 'P-07', 'P-08', 'P-09', 'P-10'])
    for (const list of [history.observations, history.telemetry, history.health, history.outages]) {
      expect(list.some(item => notActivated.includes(item.pointId))).toBe(false)
    }
  })

  it('drops findings and telemetry while the edge is off, and queues findings during a link outage', () => {
    for (const f of history.findings) {
      const t = ms(f.capturedAt)
      const outages = outagesOf(f.pointId)
      expect(outages.some(o => o.cause !== 'link' && during(t, o)), f.findingId).toBe(false)
      const link = outages.find(o => o.cause === 'link' && during(t, o))
      expect(f.queuedLocally).toBe(link !== undefined)
      if (link !== undefined) {
        if (link.end === null) expect(f.publishedAt).toBeNull()
        else expect(ms(f.publishedAt ?? '1970-01-01T00:00:00Z')).toBeGreaterThan(ms(link.end))
      } else {
        expect(f.publishedAt).not.toBeNull()
      }
    }
    for (const t of history.telemetry) {
      expect(outagesOf(t.pointId).some(o => o.cause !== 'link' && during(ms(t.observedAt), o))).toBe(false)
    }
    for (const o of history.observations) {
      const blocked = outagesOf(o.pointId).some(out => out.cause !== 'link' && ms(out.start) < ms(o.periodEnd) && (out.end === null || ms(out.end) > ms(o.periodStart)))
      if (blocked) expect(o.dataGap).toBe(true)
    }
  })

  it('keeps 2 to 3 queued findings only at the point with an ongoing outage', () => {
    const ongoing = history.outages.filter(o => o.end === null)
    expect(ongoing.map(o => [o.pointId, o.cause])).toEqual([['P-04', 'link']])
    const queued = history.findings.filter(f => f.publishedAt === null)
    expect(queued.length).toBeGreaterThanOrEqual(2)
    expect(queued.length).toBeLessThanOrEqual(3)
    expect(queued.every(f => f.pointId === 'P-04' && f.review.status === 'pending')).toBe(true)
    expect(history.incidents.find(i => i.pointId === 'P-04' && i.status === 'open')?.component).toBe('link')
  })

  it('has reviews only by analysts of the development IdP in scope, after the publication', () => {
    const subs = new Set(ALL_DEV_USERS.map(u => u.sub))
    for (const f of history.findings) {
      const r = f.review
      if (r.status === 'pending') continue
      expect(reviewersOf(f.pointId).map(u => u.sub)).toContain(r.decidedBy?.sub)
      expect(ms(r.decidedAt ?? '')).toBeGreaterThanOrEqual(ms(f.publishedAt ?? '2100-01-01T00:00:00Z'))
    }
    for (const a of history.audit) expect(subs.has(a.user.sub)).toBe(true)
    // The last minutes keep a few pending reviews.
    const recent = history.findings.filter(f => ms(f.capturedAt) > NOW.getTime() - 60 * 60_000)
    expect(recent.some(f => f.review.status === 'pending')).toBe(true)
  })

  it('writes empty honest boxes: the real boxes come with the evidence episode', () => {
    expect(history.findings.every(f => f.boxes.length === 0 && f.evidence.thumbnail === null && f.evidence.clip === null)).toBe(true)
  })

  it('has no worker identifier anywhere in the bundle', () => {
    const forbidden = new Set(['personId', 'trackId', 'ids', 'worker', 'workerId', 'person', 'people', 'actorId'])
    const scan = (value: unknown, path: string): void => {
      if (Array.isArray(value)) value.forEach((v, i) => scan(v, `${path}[${i}]`))
      else if (value !== null && typeof value === 'object') {
        for (const [key, v] of Object.entries(value)) {
          expect(forbidden.has(key), `${path}.${key}`).toBe(false)
          scan(v, `${path}.${key}`)
        }
      }
    }
    const bundle = serializeSeedBundle(history)
    for (const [name, text] of bundle.files) {
      for (const line of text.split('\n').filter(Boolean)) scan(JSON.parse(line), name)
    }
    for (const recipe of history.recipes) scan(recipe, 'recipes')
  })
})

describe('history statistics of the month', () => {
  it('stays inside the expected ranges', () => {
    const perDay = history.findings.length / 30
    expect(perDay).toBeGreaterThan(60)
    expect(perDay).toBeLessThan(110)
    const totals = new Map<string, [number, number]>()
    for (const o of history.observations) {
      const t = totals.get(o.zoneId) ?? [0, 0]
      totals.set(o.zoneId, [t[0] + o.observations, t[1] + o.compliant])
    }
    let observed = 0, compliant = 0
    for (const [zoneId, [o, c]] of totals) {
      expect(c / o, zoneId).toBeGreaterThan(0.85)
      expect(c / o, zoneId).toBeLessThan(0.98)
      observed += o
      compliant += c
    }
    expect(compliant / observed).toBeGreaterThan(0.9)
    expect(compliant / observed).toBeLessThan(0.97)
    const published = history.findings.filter(f => f.publishedAt !== null)
    const onTime = published.filter(f => ms(f.publishedAt ?? '') - ms(f.capturedAt) <= 120_000)
    expect(onTime.length / published.length).toBeGreaterThanOrEqual(0.9)
    const dismissed = history.findings.filter(f => f.review.status === 'dismissed').length / history.findings.length
    expect(dismissed).toBeGreaterThan(0.04)
    expect(dismissed).toBeLessThan(0.2)
    expect(history.findings.some(f => f.modelVersion === 'epp-v1.2')).toBe(true)
    expect(history.findings.some(f => f.modelVersion === 'epp-v1.3')).toBe(true)
  })

  it('ends with the battery of P-03 under 25 % and keeps the battery inside 3 to 100 %', () => {
    const p03 = history.telemetry.filter(t => t.pointId === 'P-03')
    expect(p03.at(-1)?.batteryPct).toBeLessThan(25)
    for (const t of history.telemetry) expect(t.batteryPct).toBeGreaterThanOrEqual(3)
    expect(history.telemetry.filter(t => t.pointId === 'P-01')).toHaveLength(288)
  })
})

describe('history across a DST change', () => {
  // Chile moved from UTC-4 to UTC-3 at 2026-09-06 04:00Z (local 00:00 -> 01:00).
  const now = new Date('2026-09-08T12:00:00-03:00')
  const hourOf = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Santiago', hour: 'numeric', hourCycle: 'h23' })
  const localHourOf = (iso: string): number => Number(hourOf.format(new Date(iso)))

  it('uses the local hour of each instant for the night condition and keeps hourly periods', () => {
    const h = generateHistory({ faena, now, days: 30, seed: 1 })
    const zone = h.observations.filter(o => o.zoneId === 'Z-P01-ACC')
    expect(zone).toHaveLength(30 * 24)
    for (const o of h.observations) {
      expect(ms(o.periodEnd) - ms(o.periodStart)).toBeLessThanOrEqual(3_600_000)
      const hour = localHourOf(o.periodStart)
      expect(o.condition === 'night', `${o.periodStart} local ${hour}`).toBe(hour >= 20 || hour < 7)
    }
    // No local hour 00 on 2026-09-06: the clock jumped from 23:59 to 01:00.
    const sixth = zone.filter(o => o.periodStart >= '2026-09-06T03:00:00Z' && o.periodStart < '2026-09-06T06:00:00Z').map(o => localHourOf(o.periodStart))
    expect(sixth).toEqual([23, 1, 2])
    for (const f of h.findings) expect(f.condition === 'night').toBe(localHourOf(f.capturedAt) >= 20 || localHourOf(f.capturedAt) < 7)
  })
})

describe('bundle and recipe files', () => {
  let dir: string
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'sim-history-'))
  })
  afterAll(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  it('writes the files of the bundle, the manifest last, and no temporary file', async () => {
    const out = join(dir, 'seed')
    const { manifest, bytes } = await writeSeedBundle(out, history)
    expect(manifest.complete).toBe(true)
    const names = readdirSync(out).sort()
    expect(names).toEqual([...seed.seedFiles.map(s => s.name), seed.SEED_MANIFEST_FILE].sort())
    expect(Object.keys(bytes).sort()).toEqual(names)
    const bundle = serializeSeedBundle(history)
    for (const name of names) expect(readFileSync(join(out, name), 'utf8')).toBe(bundle.files.get(name))
  })

  it('writes one recipe per finding outside the seed folder and refuses a path inside it', async () => {
    const out = join(dir, 'seed')
    await expect(writeRecipes(join(out, 'recipes.ndjson'), history, out)).rejects.toThrow(/outside/)
    expect(existsSync(join(out, 'recipes.ndjson'))).toBe(false)
    mkdirSync(join(dir, 'links'), { recursive: true })
    symlinkSync(out, join(dir, 'links', 'to-seed'))
    await expect(writeRecipes(join(dir, 'links', 'to-seed', 'recipes.ndjson'), history, out)).rejects.toThrow(/outside/)
    expect(existsSync(join(out, 'recipes.ndjson'))).toBe(false)
    const path = join(dir, 'private', 'recipes.ndjson')
    await writeRecipes(path, history, out)
    const lines = readFileSync(path, 'utf8').split('\n').filter(Boolean)
    expect(lines).toHaveLength(history.findings.length)
    expect(lines.map(line => findingRecipeSchema.parse(JSON.parse(line)).findingId)).toEqual(history.findings.map(f => f.findingId))
    expect(serializeRecipes(history)).toBe(readFileSync(path, 'utf8'))
    const first = history.recipes[0]
    const finding = history.findings[0]
    expect(first?.simCameraId).toMatch(/^p\d{2}-(?:ptz[1-3]|top)$/)
    expect(first?.capturedAt).toBe(finding?.capturedAt)
    expect(first?.zoneId).toBe(finding?.zoneId)
  })
})

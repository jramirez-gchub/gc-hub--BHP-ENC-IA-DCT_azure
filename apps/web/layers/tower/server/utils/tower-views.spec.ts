// Views of P1, P2, P4 and P5 on the frozen seed (fixtures/seed): invariants and consistency between screens.
// No canned response: every expected value is computed here from the raw NDJSON of the bundle, or is an invariant.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import { findingsQuerySchema, summaryQuerySchema } from '../../shared/tower'
import { findPersonFields, pct, resolveWindow } from '../../shared/tower-compute'
import type { TowerStore } from '../store/store'
import { resetTowerState, resetTowerStore } from '../tests/state'
import { SEED_DIR, SEED_MANIFEST, SEED_NOW, seedFindings } from '../tests/seed-data'
import { findingDetail, findingsPage, pointDetail, pointsList, snapshotCounts, summary } from './tower-views'
import { recordSnapshotReceipt } from '../edge/live'

let ds: TowerStore
beforeAll(async () => {
  ds = await resetTowerStore()
  resetTowerState()
})

const raw = (name: string) => readFileSync(join(SEED_DIR, name), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l))

describe('the frozen seed in the store', () => {
  it('loads every line of the bundle (no invalid line, no unknown point)', () => {
    expect(ds.seed?.nowMs).toBe(SEED_NOW)
    for (const [file, n] of Object.entries(SEED_MANIFEST.counts)) {
      expect(ds.seed?.counts[file], file).toEqual({ loaded: n, invalid: 0 })
    }
    expect(ds.findings).toHaveLength(SEED_MANIFEST.counts.findings!)
    expect(ds.points.map(p => p.id)).toEqual(SEED_MANIFEST.points)
  })

  it('numbers the findings in capture order (H-00001 is the oldest)', () => {
    const sorted = [...ds.findings].sort((a, b) => a.code.localeCompare(b.code))
    expect(sorted[0]?.code).toBe('H-00001')
    for (let i = 1; i < sorted.length; i++) expect(Date.parse(sorted[i]!.capturedAt)).toBeGreaterThanOrEqual(Date.parse(sorted[i - 1]!.capturedAt))
  })

  it('computes the latency as publishedAt - capturedAt (KPI-15), never from a stored field', () => {
    for (const f of ds.findings.slice(0, 200)) {
      if (f.publishedAt === null) expect(f.latencySeconds).toBeNull()
      else expect(f.latencySeconds).toBe(Math.max(0, Math.round((Date.parse(f.publishedAt) - Date.parse(f.capturedAt)) / 1000)))
    }
  })
})

describe('consistency between screens (same period and scope)', () => {
  it.each([['all'], [['P-01', 'P-02']]] as const)('P1 counts equal P2 counts (scope %j)', (scope) => {
    for (const period of ['current_shift', 'today', '7d', '30d'] as const) {
      const s = summary(ds, summaryQuerySchema.parse({ period }), scope === 'all' ? 'all' : [...scope])
      const page = findingsPage(ds, findingsQuerySchema.parse({ period }), scope === 'all' ? 'all' : [...scope])
      // P2 uses the same window when the period is explicit.
      expect(s.kpis.find(k => k.id === 'IND-01')?.value, period).toBe(page.counts.critical)
      expect(s.kpis.find(k => k.id === 'IND-10')?.value, period).toBe(page.counts.pending)
    }
  })

  it('P1 KPI-15 = critical findings with latency <= 120 s / critical findings with latency (raw seed)', () => {
    const s = summary(ds, summaryQuerySchema.parse({ period: '7d' }), 'all')
    const w = resolveWindow({ period: '7d' }, SEED_NOW, '7d')
    const critical = seedFindings().filter((f) => {
      const at = Date.parse(f.capturedAt)
      return f.severity === 'critical' && f.publishedAt !== null && at >= w.from && at <= w.to
    })
    const latencies = critical.map(f => Math.max(0, Math.round((Date.parse(f.publishedAt!) - Date.parse(f.capturedAt)) / 1000)))
    expect(critical.length).toBeGreaterThan(0)
    expect(s.kpis.find(k => k.id === 'KPI-15')?.value).toBe(pct(latencies.filter(l => l <= 120).length, latencies.length))
  })

  it('P1 IND-03 = compliant / observations of the EPP zones (raw seed observations)', () => {
    const s = summary(ds, summaryQuerySchema.parse({ period: '7d' }), 'all')
    const w = resolveWindow({ period: '7d' }, SEED_NOW, '7d')
    const epp = new Set(raw('inventory.ndjson').flatMap((p: { zones: { zoneId: string, activeEventTypeIds: string[] }[] }) => p.zones.filter(z => z.activeEventTypeIds.includes('no_helmet')).map(z => z.zoneId)))
    const obs = raw('observations.ndjson').filter((o: { zoneId: string, periodStart: string }) => epp.has(o.zoneId) && Date.parse(o.periodStart) >= w.from && Date.parse(o.periodStart) < w.to)
    const compliant = obs.reduce((n: number, o: { compliant: number }) => n + o.compliant, 0)
    const total = obs.reduce((n: number, o: { observations: number }) => n + o.observations, 0)
    expect(s.kpis.find(k => k.id === 'IND-03')?.value).toBe(pct(compliant, total))
  })
})

describe('points (P4, P5) from the inventory, presence and telemetry', () => {
  it('lists the 10 points of the inventory: 4 activated, 6 without activation and without data', () => {
    const { items, kpis } = pointsList(ds, 'all')
    expect(items).toHaveLength(10)
    const active = items.filter(p => p.status !== 'not_activated')
    expect(active.map(p => p.id)).toEqual(['P-01', 'P-02', 'P-03', 'P-04'])
    for (const p of items.filter(i => i.status === 'not_activated')) {
      expect(p.cameras, p.id).toBeUndefined()
      expect(p.link, p.id).toBeUndefined()
    }
    expect(kpis.find(k => k.id === 'IND-24')).toMatchObject({ status: 'no_data', value: null, noDataReason: expect.stringContaining('No hay snapshots programados') })
  })


  it('computes IND-24 from the snapshots received today against the expected ones (cadence of the scheduler)', async () => {
    const live = ['P-01', 'P-02']
    for (const id of live) ds.updatePresence(id, { live: true })
    const cameras = live.flatMap(id => ds.inventory.get(id)!.data.cameras.map(c => c.cameraId))
    const nowMs = ds.now
    // 10 periods of 30 s since the scheduler started, inside the current local day.
    ds.setSnapshotSchedule({ sinceMs: nowMs - 300_000, periodMs: 30_000 })
    expect(snapshotCounts(ds, live, nowMs)).toEqual({ received: 0, expected: 10 * cameras.length })
    expect(pointsList(ds, 'all').kpis.find(k => k.id === 'IND-24')).toMatchObject({ value: 0, status: 'warning' })
    // Every camera received 9 of the 10 snapshots.
    for (const id of cameras) for (let i = 1; i <= 9; i++) recordSnapshotReceipt(ds, id, nowMs - i * 30_000)
    expect(snapshotCounts(ds, live, nowMs)).toEqual({ received: 9 * cameras.length, expected: 10 * cameras.length })
    // Only the points with a live link count: P-03 and P-04 have none.
    expect(snapshotCounts(ds, ['P-03', 'P-04'], nowMs)).toEqual({ received: 0, expected: 0 })
    // Before the first period there is nothing to compare.
    ds.setSnapshotSchedule({ sinceMs: nowMs - 5_000, periodMs: 30_000 })
    expect(snapshotCounts(ds, live, nowMs)?.expected).toBe(0)
    // The next cases share the store: a new store from the same seed (the fields change only through methods).
    ds = await resetTowerStore()
  })

  it('shows the end state of the history: P-04 offline by its open link outage, P-03 with low battery', () => {
    const items = pointsList(ds, 'all').items
    const p04 = items.find(p => p.id === 'P-04')!
    const openOutage = raw('outages.ndjson').find((o: { pointId: string, end: string | null }) => o.pointId === 'P-04' && o.end === null)
    expect(p04).toMatchObject({ status: 'offline', statusReason: openOutage.note, cameras: { online: 0, total: 5 } })
    expect(items.find(p => p.id === 'P-03')?.energy?.batterySocPct).toBeLessThan(25)
    expect(items.find(p => p.id === 'P-01')).toMatchObject({ status: 'operating', link: { type: 'satellite', label: 'Satelital' }, energy: { autonomyDays: null } })
  })

  it('builds the detail of a point with the cameras and zones of its inventory, and no snapshot yet', () => {
    const detail = pointDetail(ds, 'P-01')
    const inventory = raw('inventory.ndjson').find((p: { pointId: string }) => p.pointId === 'P-01')
    expect(detail.cameras.map(c => c.id)).toEqual(inventory.cameras.map((c: { cameraId: string }) => c.cameraId))
    expect(detail.zones.map(z => z.id).sort()).toEqual(inventory.zones.map((z: { zoneId: string }) => z.zoneId).sort())
    expect(detail.cameras.every(c => c.snapshot === null)).toBe(true)
    // No live ingestion: no live video.
    expect(detail.cameras.every(c => !c.live.available && c.live.reasonUnavailable)).toBe(true)
    expect(detail.cameras.find(c => c.code === 'PTZ-1')?.ptz?.presets.length).toBeGreaterThan(0)
  })
})

describe('finding detail (P2-3)', () => {
  it('marks the files of a history finding as on demand, with the trace of the history', () => {
    const decided = ds.findings.find(f => f.review.status === 'confirmed' && f.publishedAt)!
    const detail = findingDetail(ds, decided)
    expect(detail.evidence).toMatchObject({ anonymized: true, anonymizedAt: 'edge', image: 'on_demand', clip: 'on_demand', boxes: [] })
    expect(detail.trace.map(t => t.step)).toEqual(expect.arrayContaining(['captured', 'detected', 'published', 'decided']))
    const preserved = ds.findings.find(f => f.preservation)!
    expect(findingDetail(ds, preserved).trace.some(t => t.step === 'preserved')).toBe(true)
  })
})

describe('point scope (05_roles_permisos.md §3)', () => {
  const scope = ['P-01', 'P-02']

  it('gives a user with P-01 and P-02 no data of P-03 or P-04 in P1, P2 and P4', () => {
    const responses = [
      summary(ds, summaryQuerySchema.parse({ period: '30d' }), scope),
      findingsPage(ds, findingsQuerySchema.parse({ period: '30d', pageSize: 100 }), scope),
      pointsList(ds, scope),
    ]
    for (const r of responses) expect(JSON.stringify(r)).not.toMatch(/\bP-0[34]\b/)
    // Aggregates too: the critical count of P1 is the count of P-01 and P-02 only.
    const all = findingsPage(ds, findingsQuerySchema.parse({ period: '30d' }), 'all').counts.critical
    const mine = findingsPage(ds, findingsQuerySchema.parse({ period: '30d' }), scope).counts.critical
    expect(mine).toBeLessThan(all)
  })
})

describe('privacy (PR-1, PR-6)', () => {
  it('has no person-level fields in any response', () => {
    const responses = [
      summary(ds, summaryQuerySchema.parse({ period: '30d' }), 'all'),
      findingsPage(ds, findingsQuerySchema.parse({ period: '30d', pageSize: 100 }), 'all'),
      ...ds.findings.slice(-50).map(f => findingDetail(ds, f)),
      pointsList(ds, 'all'),
      ...['P-01', 'P-02', 'P-03', 'P-04'].map(id => pointDetail(ds, id)),
    ]
    for (const response of responses) expect([...findPersonFields(response)]).toEqual([])
  })
})

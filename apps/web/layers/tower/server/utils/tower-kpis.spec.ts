// P7 on the frozen seed: computed KPI against hand-computed values of the raw bundle, the "Sin datos" indicators,
// and a hand-checked availability on a tiny store. No canned response.
import { beforeEach, describe, expect, it } from 'vitest'
import { availability, findPersonFields, pct } from '../../shared/tower-compute'
import { countByStatus, histogramPosition, kpiMargin, kpisQuerySchema } from '../../shared/tower-kpis'
import type { TowerStore } from '../store/store'
import { resetTowerState, resetTowerStore } from '../tests/state'
import { SEED_NOW, seedFindings, seedMonths } from '../tests/seed-data'
import { kpis, monthOf, monthRange, monthsWithData } from './tower-kpis'
import { monthStartOf } from './tower-points'

let ds: TowerStore
beforeEach(async () => {
  ds = await resetTowerStore()
  resetTowerState()
})
const MONTHS = seedMonths()

describe('kpisQuerySchema', () => {
  it('accepts a month YYYY-MM and rejects other values', () => {
    expect(kpisQuerySchema.parse({ month: '2027-02' })).toEqual({ month: '2027-02' })
    expect(kpisQuerySchema.parse({})).toEqual({})
    for (const month of ['2027-13', '2027-2', '27-02', '2027-02-01']) expect(kpisQuerySchema.safeParse({ month }).success).toBe(false)
    expect(kpisQuerySchema.safeParse({ month: '2027-02', pointId: 'P-01' }).success).toBe(false)
  })
})

describe('kpi helpers', () => {
  it('counts the KPI by status', () => {
    expect(countByStatus([{ status: 'ok' }, { status: 'ok' }, { status: 'warning' }, { status: 'tbd' }, { status: 'neutral' }, {}])).toEqual({ ok: 2, warning: 1, critical: 0, tbd: 1 })
  })

  it('computes the margin against the target', () => {
    expect(kpiMargin({ value: 98.1, target: 97, unit: 'percent' })).toEqual({ delta: 1.1, lowerIsBetter: false })
    expect(kpiMargin({ value: 1, target: 0, unit: 'count' })).toEqual({ delta: 1, lowerIsBetter: true })
    expect(kpiMargin({ value: null, target: 95, unit: 'percent' })).toBeNull()
    expect(kpiMargin({ value: 90, target: null, unit: 'percent' })).toBeNull()
  })

  it('places a latency on the histogram axis', () => {
    const buckets = kpis(ds, MONTHS.current).latency.histogram
    expect(histogramPosition(buckets, 0)).toBe(0)
    // 120 s is the edge between the on-time and the late buckets.
    expect(histogramPosition(buckets, 120)).toBeCloseTo(4 / 6)
    expect(histogramPosition(buckets, 45)).toBeCloseTo(1.5 / 6)
    expect(histogramPosition(buckets, 500)).toBeCloseTo(5.5 / 6)
  })

  it('gives the local month range', () => {
    expect(new Date(monthRange('2026-11').from).toISOString()).toBe('2026-11-01T03:00:00.000Z')
    expect(new Date(monthRange('2026-12').to).toISOString()).toBe('2027-01-01T03:00:00.000Z')
  })
})

describe('local month of now (America/Santiago)', () => {
  // The last day of a month, after 12:00 UTC (09:00 or 08:00 local), shifting UTC by 12 h gave the next month.
  it.each([
    ['2026-11-30T15:56:00Z', '2026-11'],
    ['2026-11-30T23:59:00Z', '2026-11'],
    ['2026-12-01T02:59:00Z', '2026-11'],
    ['2026-12-01T03:00:00Z', '2026-12'],
    ['2027-01-31T20:00:00Z', '2027-01'],
    ['2026-12-31T12:30:00Z', '2026-12'],
  ])('at %s the month is %s', (at, month) => {
    expect(monthOf(monthStartOf(Date.parse(at)))).toBe(month)
  })
})

describe('availability (KPI-11), hand-checked', () => {
  const day = 86_400_000
  const from = Date.parse('2026-11-01T03:00:00Z')
  const point = { id: 'P-01', activatedAt: '2026-10-01T12:00:00Z' }

  it('is 1 - down / committed, from the activation, with an open outage up to the end', () => {
    // 10 days committed, 1 day down (12 h closed + 12 h open at the end).
    const outages = [
      { pointId: 'P-01', start: new Date(from + 2 * day).toISOString(), end: new Date(from + 2.5 * day).toISOString(), cause: 'link', note: '' },
      { pointId: 'P-01', start: new Date(from + 9.5 * day).toISOString(), end: null, cause: 'link', note: '' },
    ]
    expect(availability([point], outages, from, from + 10 * day)).toBe(90)
  })

  it('leaves out approved maintenance windows and maintenance outages', () => {
    const maintenance = [{ pointId: 'P-01', start: new Date(from).toISOString(), end: new Date(from + day).toISOString() }]
    const outages = [
      { pointId: 'P-01', start: new Date(from).toISOString(), end: new Date(from + day).toISOString(), cause: 'maintenance', note: '' },
      { pointId: 'P-01', start: new Date(from + 2 * day).toISOString(), end: new Date(from + 2.9 * day).toISOString(), cause: 'energy', note: '' },
    ]
    // Committed 9 days (10 minus the window), down 0.9 day.
    expect(availability([point], outages, from, from + 10 * day, maintenance)).toBe(90)
    expect(availability([{ id: 'P-02', activatedAt: null }], outages, from, from + day)).toBeNull()
  })
})

describe('kpis (P7) on the frozen seed', () => {
  it('lists the months with data, newest first, and keeps a closed month fixed and the open month up to now', () => {
    expect(monthsWithData(ds)).toEqual([MONTHS.current, MONTHS.previous])
    const closed = kpis(ds, MONTHS.previous)
    const open = kpis(ds, MONTHS.current)
    expect(closed).toMatchObject({ status: 'closed', closedAt: new Date(monthRange(MONTHS.previous).to).toISOString() })
    expect(closed.period.to).toBe(new Date(monthRange(MONTHS.previous).to).toISOString())
    expect(open).toMatchObject({ status: 'open', closedAt: null })
    expect(open.period.to).toBe(new Date(SEED_NOW).toISOString())
    expect(open.formulas['KPI-15']).toContain('2 min')
  })

  it('computes KPI-15 and the histogram from the critical findings of the month (raw seed)', () => {
    const res = kpis(ds, MONTHS.current)
    const { from } = monthRange(MONTHS.current)
    const latencies = seedFindings()
      .filter(f => f.severity === 'critical' && f.publishedAt !== null && Date.parse(f.capturedAt) >= from && Date.parse(f.capturedAt) < SEED_NOW)
      .map(f => Math.max(0, Math.round((Date.parse(f.publishedAt!) - Date.parse(f.capturedAt)) / 1000)))
    const kpi15 = res.performance.find(k => k.id === 'KPI-15')!
    expect(kpi15).toMatchObject({ value: pct(latencies.filter(l => l <= 120).length, latencies.length), events: latencies.length })
    expect(res.latency.total).toBe(latencies.length)
    expect(res.latency.histogram.reduce((n, b) => n + b.count, 0)).toBe(latencies.length)
    expect(res.latency.late).toBe(latencies.filter(l => l > 120).length)
  })

  it('computes KPI-12 from the human decisions and KPI-11 from the outages since activation', () => {
    const res = kpis(ds, MONTHS.current)
    const kpi12 = res.performance.find(k => k.id === 'KPI-12')!
    expect(kpi12.value).toBeGreaterThan(0)
    expect(kpi12.value).toBeLessThanOrEqual(100)
    const kpi11 = res.performance.find(k => k.id === 'KPI-11' && !k.key)!
    expect(res.availability.byPoint.map(p => p.pointId)).toEqual(['P-01', 'P-02', 'P-03', 'P-04'])
    expect(kpi11.value).toBe(res.availability.aggregated.value)
    // P-04 has an open link outage at the end of the history: it is the lowest.
    const lowest = [...res.availability.byPoint].sort((a, b) => a.value - b.value)[0]
    expect(lowest?.pointId).toBe('P-04')
  })

  it('gives every row of a table a unique key (KPI-11 has 2 rows: the page keys the rows by `key ?? id`)', () => {
    const res = kpis(ds, MONTHS.current)
    for (const rows of [res.performance, res.business]) {
      const keys = rows.map(k => ('key' in k ? k.key : undefined) ?? k.id)
      expect(new Set(keys).size).toBe(keys.length)
    }
    expect(res.performance.filter(k => k.id === 'KPI-11').map(k => k.key ?? k.id)).toEqual(['KPI-11', 'KPI-11-points-below'])
  })

  it('returns "Sin datos" with a reason for every indicator without a source, and invents no number', () => {
    const res = kpis(ds, MONTHS.current)
    const all = [...res.performance, ...res.business]
    const noData = all.filter(k => k.status === 'no_data')
    expect(noData.map(k => k.id).sort()).toEqual(['KPI-01', 'KPI-02', 'KPI-03', 'KPI-06', 'KPI-10', 'KPI-13', 'KPI-16'])
    for (const k of noData) {
      expect(k.value, k.id).toBeNull()
      expect(k.noDataReason, k.id).toMatch(/^Sin fuente: /)
    }
    expect(res.campaigns).toEqual([])
    expect(res.campaignsNote).toMatch(/^Sin fuente: /)
    expect(res.performance.find(k => k.id === 'KPI-14')?.status).toBe('tbd')
    expect(countByStatus(res.performance).ok + countByStatus(res.performance).warning + countByStatus(res.performance).critical).toBeGreaterThan(0)
  })

  it('computes KPI-07 from the SLA times of the incidents of the month', () => {
    const kpi07 = kpis(ds, MONTHS.previous).business.find(k => k.id === 'KPI-07')!
    const incidents = ds.incidents.filter(i => i.openedAt >= new Date(monthRange(MONTHS.previous).from).toISOString() && i.openedAt < new Date(monthRange(MONTHS.previous).to).toISOString())
    const closed = incidents.filter(i => i.status === 'resolved' || Date.parse(i.sla.resolutionDueAt) < monthRange(MONTHS.previous).to)
    const inSla = closed.filter(i => i.resolvedAt && Date.parse(i.resolvedAt) <= Date.parse(i.sla.resolutionDueAt))
    expect(kpi07.value).toBe(pct(inSla.length, closed.length))
  })

  it('has no person-level field', () => {
    expect([...findPersonFields(kpis(ds, MONTHS.current))]).toEqual([])
  })
})

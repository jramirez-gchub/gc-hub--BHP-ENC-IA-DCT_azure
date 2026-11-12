import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { beforeAll, describe, expect, it } from 'vitest'
import { findPersonFields } from '../../shared/ola1-compute'
import { countByStatus, histogramPosition, kpiMargin, kpisQuerySchema } from '../../shared/ola1-kpis'
import { kpis, monthRange } from './ola1-kpis'
import type { Ola1Dataset } from './ola1-mock'
import { loadOla1Dataset } from './ola1-mock'

const FIXTURES = fileURLToPath(new URL('../../../../../../fixtures/ola1', import.meta.url))
const fixture = (name: string) => JSON.parse(readFileSync(`${FIXTURES}/api/${name}`, 'utf8'))

let ds: Ola1Dataset
beforeAll(async () => {
  ds = await loadOla1Dataset(FIXTURES)
})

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
    const buckets = fixture('kpis.2027-02.json').latency.histogram
    expect(histogramPosition(buckets, 0)).toBe(0)
    // 120 s is the edge between the on-time and the late buckets.
    expect(histogramPosition(buckets, 120)).toBeCloseTo(4 / 6)
    expect(histogramPosition(buckets, 45)).toBeCloseTo(1.5 / 6)
    expect(histogramPosition(buckets, 500)).toBeCloseTo(5.5 / 6)
  })

  it('gives the local month range', () => {
    expect(new Date(monthRange('2027-02').from).toISOString()).toBe('2027-02-01T03:00:00.000Z')
    expect(new Date(monthRange('2027-12').to).toISOString()).toBe('2028-01-01T03:00:00.000Z')
  })
})

describe('kpis (P7)', () => {
  it.each(['2027-01', '2027-02'])('serves month %s like the fixture', (month) => {
    const expected = fixture(`kpis.${month}.json`)
    const res = kpis(ds, ds.api.kpis.get(month)!, 'all')
    for (const key of ['month', 'status', 'closedAt', 'source', 'performance', 'latency', 'availability', 'campaigns', 'business'] as const) expect(res[key]).toEqual(expected[key])
    expect(res.months).toEqual(['2027-02', '2027-01'])
    expect(res.formulas['KPI-15']).toContain('2 min')
  })

  it('keeps a closed month fixed and an open month up to now', () => {
    const closed = kpis(ds, ds.api.kpis.get('2027-01')!, 'all')
    const open = kpis(ds, ds.api.kpis.get('2027-02')!, 'all')
    expect(closed.status).toBe('closed')
    expect(closed.period.to).toBe('2027-02-01T03:00:00.000Z')
    expect(open.status).toBe('open')
    expect(open.period.to).toBe(new Date(ds.now).toISOString())
  })

  it('shows per-point values only inside the user scope', () => {
    const res = kpis(ds, ds.api.kpis.get('2027-02')!, ['P-01', 'P-02'])
    expect(res.availability.byPoint.map(p => p.pointId)).toEqual(['P-01', 'P-02'])
    expect(res.performance.find(k => k.key === 'KPI-11-points-below')?.detail).toEqual([])
    expect(res.availability.aggregated).toEqual(ds.api.kpis.get('2027-02')!.availability.aggregated)
  })

  it('has no person-level field', () => {
    expect([...findPersonFields(kpis(ds, ds.api.kpis.get('2027-02')!, 'all'))]).toEqual([])
  })
})

// P6 on the frozen seed: the formula of IND-03 against the raw observations, the filters, a live lapse that moves the
// numbers, and the point scope. No canned response.
import { beforeEach, describe, expect, it } from 'vitest'
import { complianceQuerySchema, heatBin } from '../../shared/tower-compliance'
import { findPersonFields, pct } from '../../shared/tower-compute'
import type { TowerStore } from '../store/store'
import { resetTowerState, resetTowerStore } from '../tests/state'
import { SEED_NOW } from '../tests/seed-data'
import { compliance, complianceWindow } from './tower-compliance'

let ds: TowerStore
beforeEach(async () => {
  ds = await resetTowerStore()
  resetTowerState()
})
const view = (query: Record<string, string> = {}, scope: 'all' | string[] = 'all') => compliance(ds, complianceQuerySchema.parse(query), scope)

describe('complianceQuerySchema', () => {
  it('accepts the analysis filters and rejects unknown values', () => {
    expect(complianceQuerySchema.parse({ typeIds: 'no_helmet,no_vest', condition: 'dust' })).toMatchObject({ typeIds: ['no_helmet', 'no_vest'], condition: 'dust' })
    expect(complianceQuerySchema.safeParse({ condition: 'rain' }).success).toBe(false)
    expect(complianceQuerySchema.safeParse({ period: 'current_shift' }).success).toBe(false)
    expect(complianceQuerySchema.safeParse({ personId: '1' }).success).toBe(false)
  })
})

describe('heatBin', () => {
  it('puts a rate in its class', () => {
    expect([0, 1.9, 2, 5.9, 6, 11.9, 12, 40].map(v => heatBin(v))).toEqual([0, 0, 1, 2, 3, 4, 5, 5])
  })
})

describe('compliance (P6)', () => {
  it.each(['today', '7d', '30d'])('computes IND-03 = compliant / observations of the EPP zones (%s)', (period) => {
    const res = view({ period })
    const w = complianceWindow({ period: period as '7d' }, ds.now)
    const epp = new Set(ds.zones.filter(z => z.activeEventTypeIds.includes('no_helmet')).map(z => z.id))
    const buckets = ds.buckets.filter(b => epp.has(b.zoneId) && Date.parse(b.hourStart) >= w.from && Date.parse(b.hourStart) < w.to)
    const observations = buckets.reduce((n, b) => n + b.observations, 0)
    expect(observations).toBeGreaterThan(0)
    expect(res.kpis[0]).toMatchObject({ id: 'IND-03', value: pct(buckets.reduce((n, b) => n + b.compliant, 0), observations) })
    expect(res.kpis[1]).toMatchObject({ id: 'IND-09', value: observations })
    // The table by zone adds up to the same observations.
    expect(res.byZone.reduce((n, z) => n + z.observations, 0)).toBe(observations)
  })

  it('moves the numbers when a live lapse arrives (observations of the edge)', async () => {
    // 15 min after the end of the history: room for a live period of 5 min.
    ds = await resetTowerStore(SEED_NOW + 15 * 60_000)
    const zone = ds.zones.find(z => z.pointId === 'P-02' && z.activeEventTypeIds.includes('no_helmet'))!
    const before = view({ period: 'today', zoneIds: zone.id }).kpis
    const start = SEED_NOW + 5 * 60_000
    const lapse = { pointId: 'P-02', zoneId: zone.id, periodStart: new Date(start).toISOString(), periodEnd: new Date(start + 5 * 60_000).toISOString(), condition: 'normal' as const, observations: 10, compliant: 2, noHelmet: 8, noVest: 0, dataGap: false }
    expect(ds.mergeObservations(lapse)).toBe('merged')
    const after = view({ period: 'today', zoneIds: zone.id }).kpis
    expect(after[1]!.value).toBe((before[1]!.value as number) + 10)
    expect(after[0]!.value as number).toBeLessThan(before[0]!.value as number)
    // The same period again replaces itself: no double count.
    expect(ds.mergeObservations(lapse)).toBe('replaced')
    expect(view({ period: 'today', zoneIds: zone.id }).kpis[1]!.value).toBe((before[1]!.value as number) + 10)
  })

  it('refuses a live period that overlaps a period of the history (it would count the same people twice)', () => {
    const zone = ds.zones.find(z => z.pointId === 'P-02' && z.activeEventTypeIds.includes('no_helmet'))!
    const start = SEED_NOW - 30 * 60_000
    expect(ds.mergeObservations({ pointId: 'P-02', zoneId: zone.id, periodStart: new Date(start).toISOString(), periodEnd: new Date(start + 300_000).toISOString(), condition: 'normal', observations: 5, compliant: 5, noHelmet: 0, noVest: 0, dataGap: false })).toBe('overlap')
    expect(ds.refused.observations_overlap).toBe(1)
  })

  it('shows no delta if the previous period has no data', () => {
    const start = SEED_NOW - 30 * 86_400_000
    const tile = view({ period: 'custom', from: new Date(start - 5 * 86_400_000).toISOString(), to: new Date(start + 2 * 86_400_000).toISOString() }).kpis[0]!
    expect(tile.deltaPts).toBeUndefined()
    expect(tile.secondary).toBe('sin período anterior para comparar')
  })

  it('uses whole local days', () => {
    const w = complianceWindow({ period: '7d' }, ds.now)
    expect(w.days).toBe(7)
    expect(new Date(w.from).toISOString()).toBe('2026-11-04T03:00:00.000Z')
    expect(complianceWindow({ period: 'today' }, ds.now).days).toBe(1)
  })

  it('marks cells with fewer than 20 observations as low sample', () => {
    const cells = view({ period: 'today' }).heatmap.rows.flatMap(r => r.hours)
    expect(cells.every(c => c.lowSample === c.observations < 20)).toBe(true)
  })

  it('applies the zone, condition and type filters', () => {
    const all = view()
    const zone = view({ zoneIds: 'Z-P03-ACO' })
    expect(zone.heatmap.rows.map(r => r.zoneId)).toEqual(['Z-P03-ACO'])
    expect(zone.kpis[1]!.value).toBe(all.byZone.find(z => z.zoneId === 'Z-P03-ACO')!.observations)
    // The zone table keeps every zone, so the user can change the filter from it.
    expect(zone.byZone).toHaveLength(all.byZone.length)

    const dust = view({ condition: 'dust' })
    expect(dust.kpis[1]!.value as number).toBeLessThan(all.kpis[1]!.value as number)
    expect(dust.byCondition).toEqual(all.byCondition)

    const helmet = view({ typeIds: 'no_helmet' })
    expect(helmet.kpis[0]!.value as number).toBeGreaterThan(all.kpis[0]!.value as number)
    expect(helmet.kpis[2]!.value).toBe(all.byType.find(t => t.typeId === 'no_helmet')!.count)
    expect(helmet.byType).toEqual(all.byType)
  })

  it('shows only the zones inside the user scope', () => {
    const scoped = view({}, ['P-01'])
    expect(new Set(scoped.byZone.map(z => z.pointId))).toEqual(new Set(['P-01']))
    expect(scoped.heatmap.rows.every(r => r.pointId === 'P-01')).toBe(true)
    expect(view({}, []).kpis[1]!.value).toBe(0)
  })

  it('has no person-level field', () => {
    expect([...findPersonFields(view({ period: '30d' }))]).toEqual([])
    expect(view().privacy.personLevelData).toBe(false)
  })
})

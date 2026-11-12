import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { beforeAll, describe, expect, it } from 'vitest'
import { complianceQuerySchema, heatBin } from '../../shared/ola1-compliance'
import { findPersonFields } from '../../shared/ola1-compute'
import { compliance, complianceWindow } from './ola1-compliance'
import type { Ola1Dataset } from './ola1-mock'
import { loadOla1Dataset } from './ola1-mock'

const FIXTURES = fileURLToPath(new URL('../../../../../../fixtures/ola1', import.meta.url))
const fixture = (name: string) => JSON.parse(readFileSync(`${FIXTURES}/api/${name}`, 'utf8'))

let ds: Ola1Dataset
beforeAll(async () => {
  ds = await loadOla1Dataset(FIXTURES)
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
  it.each(['7d', '30d'])('builds the default %s response like the fixture', (period) => {
    const expected = fixture(`analytics.compliance.${period}.json`)
    const res = view({ period })
    expect(res.period.from).toBe(expected.period.from)
    expect(res.heatmap).toEqual(expected.heatmap)
    expect(res.daily).toEqual(expected.daily)
    expect(res.byType).toEqual(expected.byType)
    expect(res.byCondition).toEqual(expected.byCondition)
    expect(res.byZone).toEqual(expected.byZone)
    expect(res.privacy).toEqual(expected.privacy)
    expected.kpis.forEach((tile: Record<string, unknown>, i: number) => {
      // The 30d fixture compares with a period without data (the dataset has 30 days): its delta is not valid.
      const { deltaPts: _delta, secondary: _secondary, ...rest } = tile
      expect(res.kpis[i]).toMatchObject(period === '30d' && tile.id === 'IND-03' ? rest : tile)
    })
  })

  it('shows no delta if the previous period has no data', () => {
    const tile = view({ period: '30d' }).kpis[0]!
    expect(tile.deltaPts).toBeUndefined()
    expect(tile.secondary).toBe('sin período anterior para comparar')
  })

  it('uses whole local days', () => {
    const w = complianceWindow({ period: '7d' }, ds.now)
    expect(w.days).toBe(7)
    expect(new Date(w.from).toISOString()).toBe('2027-02-05T03:00:00.000Z')
    expect(complianceWindow({ period: 'today' }, ds.now).days).toBe(1)
  })

  it('marks cells with fewer than 20 observations as low sample', () => {
    const cells = view({ period: 'today' }).heatmap.rows.flatMap(r => r.hours)
    expect(cells.some(c => c.lowSample)).toBe(true)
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

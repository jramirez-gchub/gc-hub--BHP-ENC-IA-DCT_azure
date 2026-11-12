import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { beforeAll, describe, expect, it } from 'vitest'
import { findPersonFields } from '../../shared/ola1-compute'
import { spatialQuerySchema } from '../../shared/ola1-spatial'
import type { Ola1Dataset } from './ola1-mock'
import { loadOla1Dataset } from './ola1-mock'
import { spatial } from './ola1-spatial'

const FIXTURES = fileURLToPath(new URL('../../../../../../fixtures/ola1', import.meta.url))
const fixture = (name: string) => JSON.parse(readFileSync(`${FIXTURES}/api/${name}`, 'utf8'))

let ds: Ola1Dataset
beforeAll(async () => {
  ds = await loadOla1Dataset(FIXTURES)
})
const view = (query: Record<string, string>, scope: 'all' | string[] = 'all') => {
  const q = spatialQuerySchema.parse(query)
  return spatial(ds, ds.api.spatial.get(q.pointId)!, q, scope)
}

describe('spatial (P3)', () => {
  it('builds the default plan like spatial.P-01.json', () => {
    const expected = fixture('spatial.P-01.json')
    const res = view({ pointId: 'P-01' })
    expect(res.plan).toEqual(expected.plan)
    expect(res.zones).toEqual(expected.zones)
    expect(res.coverage).toEqual(expected.coverage)
    expect(res.equipment).toEqual(expected.equipment)
    expect(res.heatmap).toEqual(expected.heatmap)
    expect(res.period.from).toBe(expected.period.from)
    expect(res.events.map(e => e.id)).toEqual(expected.events.map((e: { id: string }) => e.id))
    expect(res.events[0]).toMatchObject(expected.events[0])
    expect(res.events[0]).toHaveProperty('zoneName')
  })

  it('filters the events by shift, zone and period', () => {
    const all = view({ pointId: 'P-01', period: '7d' })
    const night = view({ pointId: 'P-01', period: '7d', shift: 'night' })
    const zone = view({ pointId: 'P-01', period: '7d', zoneIds: 'Z-P01-ACC' })
    expect(all.events.length).toBeGreaterThan(night.events.length)
    expect(night.events.length).toBeGreaterThan(0)
    expect(zone.events.every(e => e.zoneId === 'Z-P01-ACC')).toBe(true)
    expect(all.events.every(e => e.x >= -50 && e.x <= 50 && e.y >= -50 && e.y <= 50)).toBe(true)
  })

  it('returns no events for a point outside the user scope', () => {
    expect(view({ pointId: 'P-03', period: '30d' }, ['P-01']).events).toEqual([])
    expect(view({ pointId: 'P-03', period: '30d' }, ['P-03']).events.length).toBeGreaterThan(0)
  })

  it('has no person-level field and no internal file name', () => {
    const res = view({ pointId: 'P-01', period: '30d' })
    expect([...findPersonFields(res)]).toEqual([])
    expect(JSON.stringify(res)).not.toMatch(/syntheticSource|_miniatura/)
  })
})

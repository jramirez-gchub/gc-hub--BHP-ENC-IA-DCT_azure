import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { beforeAll, describe, expect, it } from 'vitest'
import { findingsQuerySchema, summaryQuerySchema } from '../../shared/ola1'
import { findPersonFields } from '../../shared/ola1-compute'
import type { Ola1Dataset } from './ola1-mock'
import { loadOla1Dataset } from './ola1-mock'
import { findingDetail, findingsPage, pointDetail, pointsList, summary } from './ola1-views'

const FIXTURES = fileURLToPath(new URL('../../../../../../fixtures/ola1', import.meta.url))
const fixture = (name: string) => JSON.parse(readFileSync(`${FIXTURES}/api/${name}`, 'utf8'))

let ds: Ola1Dataset
beforeAll(async () => {
  ds = await loadOla1Dataset(FIXTURES)
})

describe('contract against fixtures/ola1/api', () => {
  it('builds the default findings list like findings.list.json', () => {
    const expected = fixture('findings.list.json')
    const page = findingsPage(ds, findingsQuerySchema.parse({}), 'all')
    expect(page.total).toBe(expected.total)
    expect(page.counts).toEqual(expected.counts)
    expect(page.items.map(i => i.id)).toEqual(expected.items.map((i: { id: string }) => i.id))
    expect(page.items[0]).toEqual(expected.items[0])
  })

  it('builds the finding detail like findings.detail.pending.json', () => {
    const expected = fixture('findings.detail.pending.json')
    const detail = findingDetail(ds, ds.findingsById.get(expected.id)!)
    for (const key of ['code', 'typeRule', 'pointName', 'zoneKind', 'review', 'retentionUntil', 'location', 'requirementIds']) {
      expect(detail[key as keyof typeof detail], key).toEqual(expected[key])
    }
  })

  it('returns 6 KPI tiles in the fixed order of P1', () => {
    const s = summary(ds, summaryQuerySchema.parse({}), 'all')
    expect(s.kpis.map(k => k.id)).toEqual(fixture('summary.json').kpis.map((k: { id: string }) => k.id))
    expect(s.hourly).toHaveLength(12)
    expect(s.feed.every(f => f.severity === 'critical')).toBe(true)
  })

  it('always lists 10 points for a user with full scope', () => {
    expect(pointsList(ds, 'all').items).toHaveLength(10)
  })
})

describe('point scope (05_roles_permisos.md §3)', () => {
  const scope = ['P-01', 'P-02']

  it('filters findings and counts', () => {
    const page = findingsPage(ds, findingsQuerySchema.parse({ period: '30d', pageSize: 100 }), scope)
    expect(page.total).toBeGreaterThan(0)
    expect(page.items.every(i => scope.includes(i.pointId))).toBe(true)
  })

  it('hides out-of-scope points in the summary and the fleet', () => {
    const s = summary(ds, summaryQuerySchema.parse({ period: '7d' }), scope)
    expect(s.map.points.some(p => p.id === 'P-03' || p.id === 'P-04')).toBe(false)
    expect(s.feed.every(f => scope.includes(f.pointId))).toBe(true)
    expect(pointsList(ds, scope).items.some(p => p.id === 'P-04')).toBe(false)
  })
})

describe('privacy (PR-1, PR-6)', () => {
  it('has no person-level fields and no internal media names in any response', () => {
    const responses = [
      summary(ds, summaryQuerySchema.parse({ period: '30d' }), 'all'),
      findingsPage(ds, findingsQuerySchema.parse({ period: '30d', pageSize: 100 }), 'all'),
      ...ds.findings.slice(-50).map(f => findingDetail(ds, f)),
      pointsList(ds, 'all'),
      ...[...ds.api.pointDetails.values()].map(d => pointDetail(ds, d)),
    ]
    for (const response of responses) {
      expect([...findPersonFields(response)]).toEqual([])
      expect(JSON.stringify(response)).not.toContain('syntheticSource')
    }
  })
})

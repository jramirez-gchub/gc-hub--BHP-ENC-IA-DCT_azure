import { describe, expect, it } from 'vitest'
import type { DatasetBucket, DatasetFinding } from './tower-compute'
import {
  availability,
  complianceRate,
  dataAgeMinutes,
  findPersonFields,
  isStale,
  localDayStart,
  onTimeRate,
  precedingWindows,
  resolveWindow,
  shiftOf,
  shiftStart,
} from './tower-compute'

// 11-feb-2027 14:36 in Santiago (summer, UTC-3).
const NOW = Date.parse('2027-02-11T17:36:00Z')

describe('time zone America/Santiago', () => {
  it('finds local midnight', () => {
    expect(new Date(localDayStart(NOW)).toISOString()).toBe('2027-02-11T03:00:00.000Z')
  })

  it('handles winter time (UTC-4)', () => {
    expect(new Date(localDayStart(Date.parse('2027-07-15T15:00:00Z'))).toISOString()).toBe('2027-07-15T04:00:00.000Z')
  })

  it('assigns shifts by capture time', () => {
    expect(shiftOf(NOW)).toBe('day')
    expect(shiftOf(Date.parse('2027-02-11T23:30:00Z'))).toBe('night') // 20:30 local
    expect(shiftOf(Date.parse('2027-02-11T10:59:00Z'))).toBe('night') // 07:59 local
  })

  it('starts the night shift on the previous day before 08:00', () => {
    expect(new Date(shiftStart(Date.parse('2027-02-11T09:00:00Z'))).toISOString()).toBe('2027-02-10T23:00:00.000Z')
    expect(new Date(shiftStart(NOW)).toISOString()).toBe('2027-02-11T11:00:00.000Z')
  })
})

describe('resolveWindow', () => {
  it('uses the screen default', () => {
    const w = resolveWindow({}, NOW, 'current_shift')
    expect(new Date(w.from).toISOString()).toBe('2027-02-11T11:00:00.000Z')
    expect(w.label).toContain('Turno día')
  })

  it('cuts a custom range at "now"', () => {
    const w = resolveWindow({ period: 'custom', from: '2027-02-10T00:00:00Z', to: '2027-02-20T00:00:00Z' }, NOW, 'today')
    expect(w.to).toBe(NOW)
  })

  it('builds preceding windows of the same length, oldest first', () => {
    const windows = precedingWindows({ from: 100, to: 200, label: '', period: 'today' }, 2)
    expect(windows).toEqual([[-100, 0], [0, 100], [100, 200]])
  })
})

const finding = (severity: 'critical' | 'non_critical', latencySeconds: number | null) => ({ severity, latencySeconds }) as DatasetFinding

describe('KPI-15 publication on time', () => {
  it('counts critical findings published in <= 120 s', () => {
    expect(onTimeRate([finding('critical', 120), finding('critical', 121), finding('non_critical', 500)])).toBe(50)
  })

  it('returns null without critical findings, never 0', () => {
    expect(onTimeRate([finding('non_critical', 30)])).toBeNull()
  })
})

describe('IND-03 EPP compliance', () => {
  const bucket = (zoneId: string, observations: number, compliant: number) => ({ zoneId, observations, compliant }) as DatasetBucket

  it('uses only zones with the EPP rule', () => {
    const rate = complianceRate([bucket('Z-A', 100, 90), bucket('Z-B', 100, 10)], new Set(['Z-A']))
    expect(rate).toEqual({ rate: 90, observations: 100 })
  })

  it('returns null without observations', () => {
    expect(complianceRate([], new Set(['Z-A'])).rate).toBeNull()
  })
})

describe('KPI-11 availability', () => {
  const point = { id: 'P-01', activatedAt: '2027-02-01T00:00:00Z' } as never
  const from = Date.parse('2027-01-01T00:00:00Z')
  const to = Date.parse('2027-02-02T00:00:00Z')

  it('counts committed time from activation', () => {
    const outage = { pointId: 'P-01', start: '2027-02-01T12:00:00Z', end: '2027-02-01T18:00:00Z' } as never
    expect(availability([point], [outage], from, to)).toBe(75)
  })

  it('closes an open outage at the end of the window', () => {
    const outage = { pointId: 'P-01', start: '2027-02-01T18:00:00Z', end: null } as never
    expect(availability([point], [outage], from, to)).toBe(75)
  })
})

describe('data freshness (FD-3)', () => {
  const env = { generatedAt: '2027-02-11T17:36:00Z', dataAsOf: '2027-02-11T17:32:00Z' }

  it('adds the time spent in the browser', () => {
    expect(dataAgeMinutes(env, 1_000, 1_000)).toBe(4)
    expect(isStale(dataAgeMinutes(env, 1_000, 1_000 + 27 * 60_000))).toBe(true)
  })

  it('is not stale at 30 min', () => {
    expect(isStale(30)).toBe(false)
  })
})

describe('findPersonFields', () => {
  it('finds forbidden keys at any depth', () => {
    expect([...findPersonFields({ a: [{ b: { personId: 1 } }], faceId: 'x' })].sort()).toEqual(['faceId', 'personId'])
  })
})

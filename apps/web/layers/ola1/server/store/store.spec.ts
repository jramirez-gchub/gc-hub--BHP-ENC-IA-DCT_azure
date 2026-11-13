// The store of the layer (ADR 0020): bounds, idempotent merge of observations, precedence of the inventory.
import type { Inventory } from '@gchub/edge-contract'
import { describe, expect, it } from 'vitest'
import { scopeFromAuditReason } from './seed'
import { Ola1Store, STORE_LIMITS } from './store'
import type { StoredFinding } from './store'

const inventory = (pointId: string, name = `Punto ${pointId}`): Inventory => ({
  pointId,
  name,
  front: 'Frente',
  activation: 'operating',
  activatedAt: '2026-10-01T12:00:00Z',
  location: { lat: -24, lon: -69 },
  softwareVersion: 's',
  modelVersion: 'm',
  rulesVersion: 'r',
  cameras: [],
  zonesVersion: 1,
  zones: [{ zoneId: `Z-P${pointId.slice(2)}-ACC`, kind: 'monitoring', name: 'Acceso', polygon: [[0, 0], [1, 0], [1, 1]], cameraIds: [], activeEventTypeIds: ['no_helmet'] }],
})

const obs = (startIso: string, minutes: number, observations: number, compliant: number) => ({
  pointId: 'P-01',
  zoneId: 'Z-P01-ACC',
  periodStart: startIso,
  periodEnd: new Date(Date.parse(startIso) + minutes * 60_000).toISOString(),
  condition: 'normal' as const,
  observations,
  compliant,
  noHelmet: observations - compliant,
  noVest: 0,
  dataGap: false,
})

describe('observations: merge by hour, idempotent by zone and period start', () => {
  it('adds the 5-minute periods of an hour into one bucket and keeps the condition of the newest period', () => {
    const ds = new Ola1Store()
    expect(ds.mergeObservations(obs('2026-11-12T13:00:00Z', 5, 10, 9))).toBe('merged')
    expect(ds.mergeObservations({ ...obs('2026-11-12T13:05:00Z', 5, 6, 3), condition: 'dust' })).toBe('merged')
    expect(ds.buckets).toHaveLength(1)
    expect(ds.buckets[0]).toMatchObject({ hourStart: '2026-11-12T13:00:00.000Z', observations: 16, compliant: 12, noHelmet: 4, condition: 'dust', shift: 'day' })
  })

  it('replaces the same period (a retry) instead of counting it twice', () => {
    const ds = new Ola1Store()
    ds.mergeObservations(obs('2026-11-12T13:00:00Z', 5, 10, 9))
    expect(ds.mergeObservations(obs('2026-11-12T13:00:00Z', 5, 12, 10))).toBe('replaced')
    expect(ds.buckets[0]).toMatchObject({ observations: 12, compliant: 10 })
  })

  it('refuses a period that overlaps another period of the bucket (a seed hour and a live 5 min)', () => {
    const ds = new Ola1Store()
    ds.mergeObservations(obs('2026-11-12T13:00:00Z', 60, 100, 90))
    expect(ds.mergeObservations(obs('2026-11-12T13:10:00Z', 5, 10, 9))).toBe('overlap')
    expect(ds.buckets[0]?.observations).toBe(100)
    expect(ds.refused.observations_overlap).toBe(1)
  })

  it('separates zones and hours, and caches the bucket list until a new bucket', () => {
    const ds = new Ola1Store()
    ds.mergeObservations(obs('2026-11-12T13:00:00Z', 5, 1, 1))
    const list = ds.buckets
    ds.mergeObservations(obs('2026-11-12T13:05:00Z', 5, 1, 1))
    expect(ds.buckets).toBe(list)
    ds.mergeObservations(obs('2026-11-12T14:00:00Z', 5, 1, 1))
    expect(ds.buckets).toHaveLength(2)
  })
})

describe('inventory: a point exists when an inventory says so', () => {
  it('replaces a seed inventory with a live one, and never a live one with a seed one', () => {
    const ds = new Ola1Store()
    ds.setInventory(inventory('P-01', 'Seed'), 'seed', 1)
    expect(ds.knowsPoint('P-01')).toBe(true)
    ds.setInventory(inventory('P-01', 'En vivo'), 'live', 2)
    ds.setInventory(inventory('P-01', 'Seed otra vez'), 'seed', 3)
    expect(ds.inventory.get('P-01')).toMatchObject({ source: 'live', data: { name: 'En vivo' } })
    expect(ds.points.map(p => [p.id, p.activation, p.inventoryActivation])).toEqual([['P-01', 'active', 'operating']])
    expect(ds.zonesById.get('Z-P01-ACC')).toMatchObject({ pointId: 'P-01', kindLabel: 'Zona de monitoreo' })
  })

  it('keeps the zones of an older inventory for the history, and lists only the current zones of the point', () => {
    const ds = new Ola1Store()
    ds.setInventory(inventory('P-01'), 'seed', 1)
    ds.setInventory({ ...inventory('P-01'), zones: [] }, 'live', 2)
    expect(ds.zonesById.has('Z-P01-ACC')).toBe(true)
    expect(ds.currentZones('P-01')).toEqual([])
  })

  it(`refuses more than ${STORE_LIMITS.points} points`, () => {
    const ds = new Ola1Store()
    for (let i = 1; i <= STORE_LIMITS.points; i++) expect(ds.setInventory(inventory(`P-${String(i).padStart(2, '0')}`), 'live', i)).toBe(true)
    expect(ds.setInventory(inventory('P-99'), 'live', 99)).toBe(false)
    expect(ds.refused.points_full).toBe(1)
  })
})

describe('other bounds', () => {
  it(`refuses more than ${STORE_LIMITS.zones} zone ids`, () => {
    const ds = new Ola1Store()
    const letters = (i: number) => String.fromCharCode(65 + (i % 26), 65 + Math.floor(i / 26) % 26, 65 + Math.floor(i / 676) % 26)
    let n = 0
    for (let p = 1; n < STORE_LIMITS.zones + 5; p++) {
      const pointId = `P-${String(p).padStart(2, '0')}`
      const zones = Array.from({ length: 20 }, () => ({ zoneId: `Z-P${pointId.slice(2)}-${letters(n++)}`, kind: 'monitoring' as const, name: 'Z', polygon: [[0, 0], [1, 0], [1, 1]] as [number, number][], cameraIds: [], activeEventTypeIds: [] }))
      ds.setInventory({ ...inventory(pointId), zones }, 'live', p)
      if (p >= 15) break
    }
    expect(ds.zonesById.size).toBeLessThanOrEqual(STORE_LIMITS.zones)
  })

  it('refuses a duplicate finding and counts it', () => {
    const ds = new Ola1Store()
    const f = { id: 'a', code: 'H-00007', capturedAt: '2026-11-12T13:00:00Z' } as StoredFinding
    expect(ds.addFinding(f)).toBe(true)
    expect(ds.addFinding({ ...f })).toBe(false)
    expect(ds.refused.finding_duplicate).toBe(1)
    // The next code continues after the highest code.
    expect(ds.nextCode()).toBe('H-00008')
  })

  it('keeps one telemetry sample per minute and at most a day of samples per point', () => {
    const ds = new Ola1Store()
    const sample = (ms: number, battery: number) => ({ at: new Date(ms).toISOString(), noData: false, batterySocPct: battery, solarW: null, loadW: null, linkType: 'lte', linkLatencyMs: null, edgeTempC: null, inferenceFps: null, camerasOnline: 4, linkTxKb: null, storageUsedPct: null })
    const t = Date.parse('2026-11-12T00:00:00Z')
    ds.addSample('P-01', sample(t, 1))
    ds.addSample('P-01', sample(t + 10_000, 2))
    expect(ds.samples.get('P-01')).toEqual([sample(t + 10_000, 2)])
    for (let i = 1; i <= STORE_LIMITS.samplesPerPoint + 5; i++) ds.addSample('P-01', sample(t + i * 60_000, i))
    expect(ds.samples.get('P-01')).toHaveLength(STORE_LIMITS.samplesPerPoint)
    // An older sample never goes after a newer one.
    ds.addSample('P-01', sample(t, 0))
    expect(ds.samples.get('P-01')!.at(-1)?.batterySocPct).toBe(STORE_LIMITS.samplesPerPoint + 5)
  })
})

describe('scopeFromAuditReason', () => {
  it('reads the scope after a scope change of the audit, and nothing else', () => {
    expect(scopeFromAuditReason('all -> P-01, P-02')).toEqual(['P-01', 'P-02'])
    expect(scopeFromAuditReason('P-01 -> todos')).toBe('all')
    expect(scopeFromAuditReason('todos -> ninguno')).toEqual([])
    expect(scopeFromAuditReason('Investigación de incidente')).toBeNull()
    expect(scopeFromAuditReason('all -> P-01, <script>')).toBeNull()
    expect(scopeFromAuditReason(null)).toBeNull()
  })
})

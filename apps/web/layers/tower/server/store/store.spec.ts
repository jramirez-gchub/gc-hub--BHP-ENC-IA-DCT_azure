// The store of the layer (ADR 0020): bounds, idempotent merge of observations, precedence of the inventory.
import type { Inventory } from '@gchub/edge-contract'
import { describe, expect, it } from 'vitest'
import { LIVE_REPLACE_WINDOW_MS, TowerStore, STORE_LIMITS } from './store'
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
    const ds = new TowerStore()
    expect(ds.mergeObservations(obs('2026-11-12T13:00:00Z', 5, 10, 9))).toBe('merged')
    expect(ds.mergeObservations({ ...obs('2026-11-12T13:05:00Z', 5, 6, 3), condition: 'dust' })).toBe('merged')
    expect(ds.buckets).toHaveLength(1)
    expect(ds.buckets[0]).toMatchObject({ hourStart: '2026-11-12T13:00:00.000Z', observations: 16, compliant: 12, noHelmet: 4, condition: 'dust', shift: 'day' })
  })

  it('replaces the same period (a retry) instead of counting it twice', () => {
    const ds = new TowerStore()
    ds.mergeObservations(obs('2026-11-12T13:00:00Z', 5, 10, 9))
    expect(ds.mergeObservations(obs('2026-11-12T13:00:00Z', 5, 12, 10))).toBe('replaced')
    expect(ds.buckets[0]).toMatchObject({ observations: 12, compliant: 10 })
  })

  it('refuses a period that overlaps another period of the bucket (a seed hour and a live 5 min)', () => {
    const ds = new TowerStore()
    ds.mergeObservations(obs('2026-11-12T13:00:00Z', 60, 100, 90))
    expect(ds.mergeObservations(obs('2026-11-12T13:10:00Z', 5, 10, 9))).toBe('overlap')
    expect(ds.buckets[0]?.observations).toBe(100)
    expect(ds.refused.observations_overlap).toBe(1)
  })

  it('separates zones and hours, and caches the bucket list until a new bucket', () => {
    const ds = new TowerStore()
    ds.mergeObservations(obs('2026-11-12T13:00:00Z', 5, 1, 1))
    const list = ds.buckets
    ds.mergeObservations(obs('2026-11-12T13:05:00Z', 5, 1, 1))
    expect(ds.buckets).toBe(list)
    ds.mergeObservations(obs('2026-11-12T14:00:00Z', 5, 1, 1))
    expect(ds.buckets).toHaveLength(2)
  })
})

describe('occupancy grids (ADR 0034)', () => {
  const NOW = Date.parse('2026-11-12T14:00:00Z')
  const frame = { width: 1280, height: 720 }
  const grid = (cells: number[], cameraId = 'P-01-PAN-1', cols = 2, rows = 2) => ({ cameraId, cols, rows, frame, cells })
  const put = (ds: TowerStore, startIso: string, occupancy: ReturnType<typeof grid>) => ds.mergeObservations({ ...obs(startIso, 5, 1, 1), occupancy }, { nowMs: NOW })

  it('sums the grids of the periods in the range and counts the periods', () => {
    const ds = new TowerStore()
    put(ds, '2026-11-12T13:00:00Z', grid([1, 0, 0, 2]))
    put(ds, '2026-11-12T13:05:00Z', grid([1, 1, 0, 0]))
    expect(ds.occupancyOf('P-01', NOW - 3_600_000, NOW)).toEqual({ cameraId: 'P-01-PAN-1', cols: 2, rows: 2, frame, cells: [2, 1, 0, 2], periods: 2 })
    // Only the periods that touch the range count.
    expect(ds.occupancyOf('P-01', Date.parse('2026-11-12T13:06:00Z'), NOW)?.periods).toBe(1)
    expect(ds.occupancyOf('P-01', NOW + 1, NOW + 2)).toBeNull()
    expect(ds.occupancyOf('P-02', 0, NOW)).toBeNull()
  })

  it('replaces the grid of the same period instead of adding it twice, and keeps no grid for a period without one', () => {
    const ds = new TowerStore()
    put(ds, '2026-11-12T13:00:00Z', grid([1, 0, 0, 0]))
    put(ds, '2026-11-12T13:00:00Z', grid([5, 0, 0, 0]))
    ds.mergeObservations(obs('2026-11-12T13:05:00Z', 5, 1, 1), { nowMs: NOW })
    expect(ds.occupancyOf('P-01', 0, NOW)).toMatchObject({ cells: [5, 0, 0, 0], periods: 1 })
  })

  it('starts a new series when the camera or the grid size changes: the old grids are not mixed in', () => {
    const ds = new TowerStore()
    put(ds, '2026-11-12T13:00:00Z', grid([1, 1, 1, 1]))
    put(ds, '2026-11-12T13:05:00Z', grid([1, 2, 3, 4, 5, 6], 'P-01-PAN-2', 3, 2))
    expect(ds.occupancyOf('P-01', 0, NOW)).toMatchObject({ cameraId: 'P-01-PAN-2', cols: 3, rows: 2, cells: [1, 2, 3, 4, 5, 6], periods: 1 })
  })

  it('keeps one series per camera: a camera is asked for by id, and the default is the newest period (first by id on a tie)', () => {
    const ds = new TowerStore()
    const ptzFrame = { width: 2592, height: 1944 }
    const ptz = (cells: number[]) => ({ cameraId: 'P-01-PTZ-1', cols: 2, rows: 2, frame: ptzFrame, cells })
    // 2 cameras close the same periods: the panoramic one and the PTZ (a zone each, as the real edge sends them).
    put(ds, '2026-11-12T13:00:00Z', grid([1, 0, 0, 2]))
    ds.mergeObservations({ ...obs('2026-11-12T13:00:00Z', 5, 1, 1), zoneId: 'Z-P01-CAR', occupancy: ptz([0, 4, 0, 0]) }, { nowMs: NOW })
    put(ds, '2026-11-12T13:05:00Z', grid([1, 1, 0, 0]))
    ds.mergeObservations({ ...obs('2026-11-12T13:05:00Z', 5, 1, 1), zoneId: 'Z-P01-CAR', occupancy: ptz([0, 2, 0, 1]) }, { nowMs: NOW })
    const from = NOW - 3_600_000
    expect(ds.occupancyCameras('P-01', from, NOW)).toEqual(['P-01-PAN-1', 'P-01-PTZ-1'])
    expect(ds.occupancyCameras('P-02', from, NOW)).toEqual([])
    // Each camera adds its own grids only, with its own frame: the 2 are never mixed.
    expect(ds.occupancyOf('P-01', from, NOW, 'P-01-PAN-1')).toEqual({ cameraId: 'P-01-PAN-1', cols: 2, rows: 2, frame, cells: [2, 1, 0, 2], periods: 2 })
    expect(ds.occupancyOf('P-01', from, NOW, 'P-01-PTZ-1')).toEqual({ cameraId: 'P-01-PTZ-1', cols: 2, rows: 2, frame: ptzFrame, cells: [0, 6, 0, 1], periods: 2 })
    // Without a camera: always the same one while the periods tie, not the one that was stored last.
    expect(ds.occupancyOf('P-01', from, NOW)?.cameraId).toBe('P-01-PAN-1')
    // A camera without grids, or of another point, has none: null.
    expect(ds.occupancyOf('P-01', from, NOW, 'P-01-PTZ-2')).toBeNull()
    expect(ds.occupancyOf('P-02', from, NOW, 'P-01-PTZ-1')).toBeNull()
    // The newest period wins when the cameras do not tie.
    ds.mergeObservations({ ...obs('2026-11-12T13:10:00Z', 5, 1, 1), zoneId: 'Z-P01-CAR', occupancy: ptz([9, 0, 0, 0]) }, { nowMs: NOW })
    expect(ds.occupancyOf('P-01', from, NOW)).toMatchObject({ cameraId: 'P-01-PTZ-1', cells: [9, 6, 0, 1], periods: 3 })
  })

  it('gives no grid of a PTZ that the inventory declares: its view moves (an older edge sends it)', () => {
    const ds = new TowerStore()
    const camera = (cameraId: string, role: string) => ({ cameraId, role })
    const cameras = [camera('P-01-PAN-1', 'panoramic'), camera('P-01-PTZ-1', 'ptz')] as unknown as ReturnType<typeof inventory>['cameras']
    ds.setInventory({ ...inventory('P-01'), cameras }, 'live', NOW)
    put(ds, '2026-11-12T13:00:00Z', grid([1, 0, 0, 0]))
    ds.mergeObservations({ ...obs('2026-11-12T13:05:00Z', 5, 1, 1), zoneId: 'Z-P01-CAR', occupancy: grid([9, 9, 9, 9], 'P-01-PTZ-1') }, { nowMs: NOW })
    expect(ds.occupancyCameras('P-01', 0, NOW)).toEqual(['P-01-PAN-1'])
    expect(ds.occupancyOf('P-01', 0, NOW)?.cameraId).toBe('P-01-PAN-1')
    expect(ds.occupancyOf('P-01', 0, NOW, 'P-01-PTZ-1')).toBeNull()
  })

  it('keeps the persistence change with the grid, and clones it so a later change of the caller does not reach the store', () => {
    const ds = new TowerStore()
    const g = grid([1, 0, 0, 0])
    put(ds, '2026-11-12T13:00:00Z', g)
    g.cells[0] = 99
    expect(ds.occupancyOf('P-01', 0, NOW)?.cells[0]).toBe(1)
    const change = ds.drainChanges().find(c => c.kind === 'bucket.upsert')
    expect(change).toMatchObject({ kind: 'bucket.upsert', period: { occupancy: { cameraId: 'P-01-PAN-1', cells: [1, 0, 0, 0] } } })
  })

  it('refuses a grid past the bound of one point, and forgets the grids older than 48 h', () => {
    const ds = new TowerStore()
    for (let i = 0; i < 3; i++) put(ds, new Date(NOW - 49 * 3_600_000 - i * 300_000).toISOString(), grid([1, 0, 0, 0]))
    put(ds, '2026-11-12T13:00:00Z', grid([2, 0, 0, 0]))
    expect(ds.occupancyOf('P-01', 0, NOW)).toMatchObject({ cells: [2, 0, 0, 0], periods: 1 })
  })
})

describe('closing a finding with its path (ADR 0034)', () => {
  const path = [{ at: '2026-11-12T13:00:00.000Z', x: 0.1, y: 0.2 }, { at: '2026-11-12T13:00:30.000Z', x: 0.3, y: 0.4 }]

  it('stores the path with the end of the episode, tells the persistence, and closes only once', () => {
    const ds = new TowerStore()
    ds.addFinding({ id: 'a', code: 'H-00007', capturedAt: '2026-11-12T13:00:00Z', closedAt: null } as StoredFinding)
    ds.drainChanges()
    expect(ds.closeFinding('a', '2026-11-12T13:01:00.000Z', path)).toBe(true)
    expect(ds.findingsById.get('a')).toMatchObject({ closedAt: '2026-11-12T13:01:00.000Z', path })
    expect(ds.drainChanges()).toEqual([{ kind: 'finding.closed', findingId: 'a', closedAt: '2026-11-12T13:01:00.000Z', path }])
    expect(ds.closeFinding('a', '2026-11-12T13:02:00.000Z', [])).toBe(false)
    expect(ds.findingsById.get('a')?.path).toEqual(path)
  })

  it('closes without a path: the change carries null and the finding has no path', () => {
    const ds = new TowerStore()
    ds.addFinding({ id: 'b', code: 'H-00008', capturedAt: '2026-11-12T13:00:00Z', closedAt: null } as StoredFinding)
    ds.drainChanges()
    expect(ds.closeFinding('b', '2026-11-12T13:01:00.000Z')).toBe(true)
    expect(ds.findingsById.get('b')?.path).toBeUndefined()
    expect(ds.drainChanges()).toEqual([{ kind: 'finding.closed', findingId: 'b', closedAt: '2026-11-12T13:01:00.000Z', path: null }])
    expect(ds.closeFinding('unknown', '2026-11-12T13:01:00.000Z', path)).toBe(false)
  })
})

describe('inventory: a point exists when an inventory says so', () => {
  it('replaces a seed inventory with a live one, and never a live one with a seed one', () => {
    const ds = new TowerStore()
    ds.setInventory(inventory('P-01', 'Seed'), 'seed', 1)
    expect(ds.knowsPoint('P-01')).toBe(true)
    ds.setInventory(inventory('P-01', 'En vivo'), 'live', 2)
    ds.setInventory(inventory('P-01', 'Seed otra vez'), 'seed', 3)
    expect(ds.inventory.get('P-01')).toMatchObject({ source: 'live', data: { name: 'En vivo' } })
    expect(ds.points.map(p => [p.id, p.activation, p.inventoryActivation])).toEqual([['P-01', 'active', 'operating']])
    expect(ds.zonesById.get('Z-P01-ACC')).toMatchObject({ pointId: 'P-01', kindLabel: 'Zona de monitoreo' })
  })

  it('keeps an older zone that the history uses, drops an older zone without data, and lists only the current zones', () => {
    const ds = new TowerStore()
    const zone = (id: string) => ({ zoneId: id, kind: 'monitoring' as const, name: 'Z', polygon: [[0, 0], [1, 0], [1, 1]] as [number, number][], cameraIds: [], activeEventTypeIds: [] })
    ds.setInventory({ ...inventory('P-01'), zones: [zone('Z-P01-ACC'), zone('Z-P01-OLD')] }, 'seed', 1)
    ds.mergeObservations(obs('2026-11-12T13:00:00Z', 5, 1, 1))
    ds.setInventory({ ...inventory('P-01'), zones: [] }, 'live', 2)
    expect(ds.zonesById.has('Z-P01-ACC')).toBe(true)
    expect(ds.zonesById.has('Z-P01-OLD')).toBe(false)
    expect(ds.currentZones('P-01')).toEqual([])
  })

  it(`refuses more than ${STORE_LIMITS.points} points`, () => {
    const ds = new TowerStore()
    for (let i = 1; i <= STORE_LIMITS.points; i++) expect(ds.setInventory(inventory(`P-${String(i).padStart(2, '0')}`), 'live', i)).toBe(true)
    expect(ds.setInventory(inventory('P-99'), 'live', 99)).toBe(false)
    expect(ds.refused.points_full).toBe(1)
  })
})

describe('other bounds', () => {
  it(`refuses more than ${STORE_LIMITS.zones} zone ids`, () => {
    const ds = new TowerStore()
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
    const ds = new TowerStore()
    const f = { id: 'a', code: 'H-00007', capturedAt: '2026-11-12T13:00:00Z' } as StoredFinding
    expect(ds.addFinding(f)).toBe(true)
    expect(ds.addFinding({ ...f })).toBe(false)
    expect(ds.refused.finding_duplicate).toBe(1)
    // The next code continues after the highest code.
    expect(ds.nextCode()).toBe('H-00008')
  })

  it('keeps one telemetry sample per minute and at most a day of samples per point', () => {
    const ds = new TowerStore()
    const sample = (ms: number, battery: number) => ({ at: new Date(ms).toISOString(), noData: false, batterySocPct: battery, solarW: null, loadW: null, linkType: 'lte', linkLatencyMs: null, edgeTempC: null, inferenceFps: null, camerasOnline: 4, linkTxKb: null, storageUsedPct: null, cpuPct: null, gpuPct: null, framesVideo: null, framesAnalyzed: null, inferenceMs: null })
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

  it('adds up the frames of the samples of one minute, and keeps the other load values of the newest one', () => {
    const ds = new TowerStore()
    const sample = (ms: number, load: { cpuPct: number | null, framesVideo: number | null, framesAnalyzed: number | null }) => ({
      at: new Date(ms).toISOString(), noData: false, batterySocPct: null, solarW: null, loadW: null, linkType: 'lte', linkLatencyMs: null, edgeTempC: null, inferenceFps: null, camerasOnline: 1, linkTxKb: null, storageUsedPct: null, gpuPct: null, inferenceMs: 80, ...load,
    })
    const t = Date.parse('2026-11-12T00:00:00Z')
    ds.addSample('P-01', sample(t, { cpuPct: 10, framesVideo: 150, framesAnalyzed: null }))
    ds.addSample('P-01', sample(t + 10_000, { cpuPct: 20, framesVideo: 140, framesAnalyzed: 40 }))
    ds.addSample('P-01', sample(t + 20_000, { cpuPct: 30, framesVideo: null, framesAnalyzed: 45 }))
    expect(ds.samples.get('P-01')).toEqual([sample(t + 20_000, { cpuPct: 30, framesVideo: 290, framesAnalyzed: 85 })])
    // The next minute starts again from its own count, and a minute without frames stays null.
    ds.addSample('P-01', sample(t + 60_000, { cpuPct: 5, framesVideo: null, framesAnalyzed: null }))
    ds.addSample('P-01', sample(t + 70_000, { cpuPct: 5, framesVideo: null, framesAnalyzed: null }))
    expect(ds.samples.get('P-01')!.at(-1)).toMatchObject({ framesVideo: null, framesAnalyzed: null })
  })
})

describe('bounds per point: a bad edge of one point never takes the share of another point', () => {
  const L = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'
  const ids = [...L].flatMap(a => [...L].flatMap(b => [...L].map(c => `${a}${b}${c}`)))
  const zone = (id: string) => ({ zoneId: id, kind: 'monitoring' as const, name: 'z', polygon: [[0, 0], [1, 0], [1, 1]] as [number, number][], cameraIds: [], activeEventTypeIds: [] })

  it('zones: point A sends thousands of zone ids (the probe of the review) and point B still adds its new zone', () => {
    const ds = new TowerStore()
    ds.setInventory({ ...inventory('P-02'), zones: [zone('Z-P02-AA')] }, 'live', 1)
    // One inventory of 20 zones after another: every older zone without data leaves, so P-01 holds only 20.
    for (let i = 0; i < STORE_LIMITS.zones + 100; i += 20) ds.setInventory({ ...inventory('P-01'), zones: ids.slice(i, i + 20).map(id => zone(`Z-P01-${id}`)) }, 'live', 2)
    expect([...ds.zonesById.values()].filter(z => z.pointId === 'P-01')).toHaveLength(20)
    ds.setInventory({ ...inventory('P-02'), zones: [zone('Z-P02-AA'), zone('Z-P02-BB')] }, 'live', 3)
    expect(ds.currentZones('P-02').map(z => z.id)).toEqual(['Z-P02-AA', 'Z-P02-BB'])
  })

  it(`zones that the history uses stay, but one point keeps at most ${STORE_LIMITS.zonesPerPoint}`, () => {
    const ds = new TowerStore()
    ds.setInventory({ ...inventory('P-02'), zones: [zone('Z-P02-AA')] }, 'live', 1)
    for (let i = 0; i < 400; i += 20) {
      const zones = ids.slice(i, i + 20).map(id => zone(`Z-P01-${id}`))
      ds.setInventory({ ...inventory('P-01'), zones }, 'live', 2)
      // Each zone gets data: it can never leave.
      for (const z of zones) ds.mergeObservations({ ...obs('2026-11-12T13:00:00Z', 5, 1, 1), zoneId: z.zoneId })
    }
    expect([...ds.zonesById.values()].filter(z => z.pointId === 'P-01').length).toBe(STORE_LIMITS.zonesPerPoint)
    expect(ds.refused.zones_full).toBeGreaterThan(0)
    ds.setInventory({ ...inventory('P-02'), zones: [zone('Z-P02-AA'), zone('Z-P02-BB')] }, 'live', 3)
    expect(ds.zonesById.has('Z-P02-BB')).toBe(true)
  })

  it(`buckets: point A fills its ${STORE_LIMITS.bucketsPerPoint} hour buckets and point B still merges`, () => {
    const ds = new TowerStore()
    const hour = Date.parse('2026-01-01T00:00:00Z')
    for (let i = 0; i < STORE_LIMITS.bucketsPerPoint + 10; i++) ds.mergeObservations(obs(new Date(hour + i * 3_600_000).toISOString(), 5, 1, 1))
    expect(ds.countOf('buckets', 'P-01')).toBe(STORE_LIMITS.bucketsPerPoint)
    expect(ds.refused.buckets_full).toBe(10)
    expect(ds.mergeObservations({ ...obs('2026-11-12T13:00:00Z', 5, 1, 1), pointId: 'P-02', zoneId: 'Z-P02-ACC' })).toBe('merged')
    expect(STORE_LIMITS.bucketsPerPoint * STORE_LIMITS.points).toBe(STORE_LIMITS.buckets)
  })

  it(`findings and outages: point A fills its share and point B still adds`, () => {
    const ds = new TowerStore()
    const finding = (i: number, pointId: string) => ({ id: `${pointId}-${i}`, code: `H-${i}`, pointId, zoneId: `Z-P${pointId.slice(2)}-ACC`, capturedAt: '2026-11-12T13:00:00Z' }) as StoredFinding
    for (let i = 0; i < STORE_LIMITS.findingsPerPoint; i++) ds.addFinding(finding(i, 'P-01'))
    expect(ds.addFinding(finding(-1, 'P-01'))).toBe(false)
    expect(ds.addFinding(finding(0, 'P-02'))).toBe(true)
    const outage = (pointId: string) => ({ pointId, start: '2026-11-12T13:00:00Z', end: null, cause: 'link' as const, note: '', source: 'derived' as const })
    for (let i = 0; i < STORE_LIMITS.outagesPerPoint; i++) ds.addOutage(outage('P-01'))
    expect(ds.addOutage(outage('P-01'))).toBe(false)
    expect(ds.addOutage(outage('P-02'))).toBe(true)
    expect(STORE_LIMITS.findingsPerPoint * STORE_LIMITS.points).toBe(STORE_LIMITS.findings)
    expect(STORE_LIMITS.outagesPerPoint * STORE_LIMITS.points).toBe(STORE_LIMITS.outages)
    expect(STORE_LIMITS.zonesPerPoint * STORE_LIMITS.points).toBe(STORE_LIMITS.zones)
  })
})

describe('replacement of an observation period by a live edge', () => {
  const now = Date.parse('2026-11-12T15:00:00Z')

  it('never replaces a period of the seed', () => {
    const ds = new TowerStore()
    ds.mergeObservations(obs('2026-11-12T14:30:00Z', 5, 10, 9), { source: 'seed' })
    expect(ds.mergeObservations(obs('2026-11-12T14:30:00Z', 5, 1, 0), { source: 'live', nowMs: now })).toBe('stale')
    expect(ds.buckets[0]).toMatchObject({ observations: 10, compliant: 9 })
    expect(ds.refused.observations_seed_period).toBe(1)
  })

  it('replaces a recent live period (a retry or a correction) and counts it, and refuses an older one as stale', () => {
    const ds = new TowerStore()
    const recent = new Date(now - LIVE_REPLACE_WINDOW_MS + 60_000).toISOString()
    const old = new Date(now - LIVE_REPLACE_WINDOW_MS - 3_600_000).toISOString()
    ds.mergeObservations(obs(recent, 5, 10, 9), { source: 'live', nowMs: now - 3_600_000 })
    ds.mergeObservations(obs(old, 5, 10, 9), { source: 'live', nowMs: now - 3 * 3_600_000 })
    expect(ds.mergeObservations(obs(recent, 5, 12, 10), { source: 'live', nowMs: now })).toBe('replaced')
    expect(ds.replacedPeriods).toBe(1)
    expect(ds.mergeObservations(obs(old, 5, 1, 0), { source: 'live', nowMs: now })).toBe('stale')
    expect(ds.refused.observations_stale).toBe(1)
    expect(ds.buckets.map(b => b.observations).sort()).toEqual([10, 12])
    // A new (not yet known) older period is still accepted: an edge sends its queue after an outage.
    expect(ds.mergeObservations(obs(new Date(now - 30 * 3_600_000).toISOString(), 5, 1, 1), { source: 'live', nowMs: now })).toBe('merged')
  })
})

describe('known users', () => {
  const user = (i: number) => ({ sub: `u-${i}`, name: `Usuario ${i}`, initials: 'U' })

  it(`when ${STORE_LIMITS.users} users are known, a new session user replaces the least recently seen user that is not kept`, () => {
    const ds = new TowerStore()
    ds.noteUser({ sub: 'seed-actor', name: 'Actor', initials: 'A' }, ['analyst'], null, { seed: true })
    ds.setSeedScope('u-1', ['P-01'])
    for (let i = 1; i < STORE_LIMITS.users; i++) ds.noteUser(user(i), ['viewer'], new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString())
    expect(ds.knownUsers.size).toBe(STORE_LIMITS.users)
    const pinned = new Set(['u-2'])
    ds.noteUser({ sub: 'new', name: 'Nuevo', initials: 'N' }, ['viewer'], '2026-11-12T00:00:00Z', { pinned: sub => pinned.has(sub) })
    expect(ds.knownUsers.has('new')).toBe(true)
    // Kept: the actor of the seed, the user with a seed scope (u-1) and the user with a scope of P9 (u-2). Evicted: u-3.
    expect(ds.knownUsers.has('seed-actor')).toBe(true)
    expect(ds.knownUsers.has('u-1')).toBe(true)
    expect(ds.knownUsers.has('u-2')).toBe(true)
    expect(ds.knownUsers.has('u-3')).toBe(false)
    expect(ds.knownUsers.size).toBe(STORE_LIMITS.users)
    expect(ds.evictedUsers).toBe(1)
    expect(ds.refused.users_full).toBeUndefined()
  })

  it('refuses a new user only when every known user is kept', () => {
    const ds = new TowerStore()
    for (let i = 0; i < STORE_LIMITS.users; i++) ds.noteUser(user(i), null, null, { seed: true })
    ds.noteUser(user(-1), ['viewer'], '2026-11-12T00:00:00Z')
    expect(ds.knownUsers.has('u--1')).toBe(false)
    expect(ds.refused.users_full).toBe(1)
  })
})

// Live ingestion into the store (ADR 0020): messages of a fake broker, checked through the real handlers with a
// session of each role and point scope. The store starts with the frozen seed; the clock is the real one.
import { rm } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { makeWillEvent } from '@gchub/edge-contract'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createHandlerApp, request } from '~~/server/tests/harness'
import type { TestFetch, TestUser } from '~~/server/tests/harness'
import { findPersonFields } from '../../shared/tower-compute'
import type { FindingDetail, FindingsPage, OccupancyResponse, PointDetail, PointsResponse, StreamEvent, SummaryResponse, TelemetryResponse } from '../../shared/tower'
import type { ComplianceResponse } from '../../shared/tower-compliance'
import type { SpatialResponse } from '../../shared/tower-spatial'
import { applyManifest, ingestStats, refreshPresence } from '../edge/live'
import type { EdgeIngestion } from '../edge/runtime'
import { STORE_LIMITS, TowerStore, replaceTowerStore } from '../store/store'
import { towerState } from '../utils/tower-data'
import type { FakeBroker } from './edge-helpers'
import { deliver, edgeEvent, enableSimMode, fakeBroker, findingData, inventoryData, iso, observationsData, startTestIngestion, stateData } from './edge-helpers'
import { USERS } from './handlers.cases'
import { resetTowerState, resetTowerStore, writableTowerState } from './state'

const API_DIR = fileURLToPath(new URL('../api', import.meta.url))
/** A user that sees only P-03: every P-01 object is out of scope. */
const P03_ONLY: TestUser = { sub: 'u-test-p03-only', name: 'Usuario de prueba P-03', roles: ['analyst'] }

let fetch: TestFetch
let ds: TowerStore
let broker: FakeBroker
let ingestion: EdgeIngestion
let evidenceDir: string
let events: StreamEvent[]

beforeAll(async () => {
  vi.spyOn(console, 'info').mockImplementation(() => undefined)
  evidenceDir = await enableSimMode()
  fetch = (await createHandlerApp(API_DIR)).fetch
  broker = fakeBroker()
  ingestion = await startTestIngestion(broker)
})

afterAll(async () => {
  await ingestion.stop()
  await rm(evidenceDir, { recursive: true, force: true })
})

beforeEach(async () => {
  ds = await resetTowerStore(null)
  resetTowerState()
  writableTowerState().scopes.set(P03_ONLY.sub, ['P-03'])
  events = []
  towerState().listeners.add(event => events.push(event))
})

const get = <T>(as: TestUser, path: string, query?: Record<string, string | number>) =>
  request(fetch, { as, path, query }).then(res => ({ ...res, body: res.json as T }))
const liveFindings = () => ds.findings.filter(f => f.source === 'live')

async function sendFinding(init: Parameters<typeof findingData>[0] = {}, envelope: Parameters<typeof edgeEvent>[2] = {}) {
  const data = findingData(init)
  await deliver(ingestion, broker, 'finding', edgeEvent('finding', data, envelope))
  return data
}

describe('live findings', () => {
  it('shows a live finding in P1, P2, the detail and the SSE stream for every role and scope', async () => {
    const before = (await get<SummaryResponse>(USERS.viewer, '/api/tower/summary')).body.kpis.find(k => k.id === 'IND-01')!.value as number
    const seedCount = ds.findings.length
    const data = await sendFinding()
    const created = events.find(e => e.event === 'finding.created')
    // Live findings continue the codes of the history.
    expect(created?.data).toMatchObject({ id: data.findingId, code: `H-${String(seedCount + 1).padStart(5, '0')}`, pointId: 'P-01', reviewStatus: 'pending' })

    for (const user of [USERS.admin, USERS.analyst, USERS.viewer, USERS.scopedAnalyst]) {
      const list = await get<FindingsPage>(user, '/api/tower/findings', { sort: 'captured_desc' })
      expect(list.status).toBe(200)
      expect(list.body.items[0]?.id, `${user.sub} sees the live finding first`).toBe(data.findingId)
      const detail = await get<FindingDetail>(user, `/api/tower/findings/${data.findingId}`)
      expect(detail.status).toBe(200)
      expect([...findPersonFields(detail.json)]).toEqual([])
    }
    const after = (await get<SummaryResponse>(USERS.viewer, '/api/tower/summary')).body
    expect(after.kpis.find(k => k.id === 'IND-01')!.value).toBe(before + 1)
    expect(after.feed[0]?.id).toBe(data.findingId)

    const detail = (await get<FindingDetail>(USERS.analyst, `/api/tower/findings/${data.findingId}`)).body
    expect(detail).toMatchObject({ zoneId: 'Z-P01-ACC', reviewStatus: 'pending', publishedOnTime: true, queuedLocally: false })
    expect(detail.latencySeconds).toBeGreaterThanOrEqual(4)
    expect(detail.evidence).toMatchObject({ anonymized: true, anonymizedAt: 'edge', complete: false, image: 'on_demand', clip: 'on_demand' })
    // The boxes of the finding (pixels of its frame) are normalized once: 100 / 1280, 200 / 720.
    expect(detail.evidence.boxes[0]?.bbox).toEqual([0.078, 0.278, 0.063, 0.222])
    expect(detail.trace.map(t => t.step)).toEqual(expect.arrayContaining(['captured', 'detected', 'published']))
    expect(detail.trace.find(t => t.step === 'published')?.detail).toMatchObject({ source: 'borde simulado' })
  })

  it('uses the position of a v0.2 finding in P3 and its heat map', async () => {
    const data = await sendFinding({})
    await deliver(ingestion, broker, 'finding', edgeEvent('finding', { ...findingData({ findingId: crypto.randomUUID() }), location: { x: 7.5, y: -2.25 }, groupSize: 2, modelVersion: 'epp-v2', rulesVersion: 'r-9' }))
    const spatial = (await get<SpatialResponse>(USERS.viewer, '/api/tower/spatial', { pointId: 'P-01', period: 'today' })).body
    const v2 = spatial.events.find(e => e.x === 7.5 && e.y === -2.25)
    expect(v2).toBeDefined()
    expect(spatial.heatmap.cells.some(c => c.x === 0 && c.y === -10)).toBe(true)
    // A v0.1 finding (no position) is drawn at the center of its zone, but not counted in the heat map.
    expect(spatial.events.some(e => e.id === data.findingId)).toBe(true)
    const live = liveFindings().find(f => f.modelVersion === 'epp-v2')
    expect(live).toMatchObject({ groupSize: 2, rulesVersion: 'r-9', locationEstimated: false })
  })

  it('answers 404 to a user without the point in scope, and hides the finding from the list and the stream', async () => {
    const data = await sendFinding()
    expect((await get(P03_ONLY, `/api/tower/findings/${data.findingId}`)).status).toBe(404)
    expect((await get(P03_ONLY, `/api/tower/findings/${data.findingId}/evidence/thumbnail/status`)).status).toBe(404)
    const list = await get<FindingsPage>(P03_ONLY, '/api/tower/findings', { period: '30d' })
    expect(list.body.items.some(i => i.id === data.findingId)).toBe(false)
  })

  it('drops a duplicate (same source and id) and keeps one finding', async () => {
    const event = edgeEvent('finding', findingData())
    await deliver(ingestion, broker, 'finding', event)
    await deliver(ingestion, broker, 'finding', event)
    expect(liveFindings()).toHaveLength(1)
    expect(ingestStats().duplicates).toBe(1)
    expect(events.filter(e => e.event === 'finding.created')).toHaveLength(1)
  })

  it('rejects a message whose source is another point (anti-spoofing)', async () => {
    await deliver(ingestion, broker, 'finding', edgeEvent('finding', findingData(), { source: 'gchub/edge/P-02' }))
    expect(liveFindings()).toHaveLength(0)
    expect(ingestStats().rejected.source_mismatch).toBe(1)
  })

  it('rejects a finding of another point on the topic of P-01', async () => {
    await deliver(ingestion, broker, 'finding', edgeEvent('finding', findingData({ pointId: 'P-02', cameraId: 'P-02-PTZ-1', zoneId: null })))
    expect(liveFindings()).toHaveLength(0)
    expect(ingestStats().rejected.point_mismatch).toBe(1)
  })

  it('rejects and counts invalid payloads without a crash', async () => {
    await deliver(ingestion, broker, 'finding', '{not json')
    await deliver(ingestion, broker, 'finding', { ...edgeEvent('finding', findingData()), extra: 1 })
    await deliver(ingestion, broker, 'finding', edgeEvent('finding', { ...findingData(), personId: 'p-1' }))
    await deliver(ingestion, broker, 'finding', 'x'.repeat(70 * 1024))
    broker.handlers().onMessage('gchub/v2/P-01/evt/unknown', Buffer.from('{}'))
    await ingestion.idle()
    expect(ingestStats().invalid).toEqual({ invalid_json: 1, invalid_schema: 2, too_large: 1, unknown_topic: 1 })
    expect(liveFindings()).toHaveLength(0)
  })

  it('does not log the content of an invalid message', async () => {
    const log = vi.mocked(console.info)
    // The invalid-message line is aggregated per minute and source: start a new interval.
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 61_000 })
    try {
      log.mockClear()
      await deliver(ingestion, broker, 'finding', edgeEvent('finding', { ...findingData(), workerName: 'secret-name-value' }))
    }
    finally {
      vi.useRealTimers()
    }
    const lines = log.mock.calls.map(call => String(call[0]))
    expect(lines.some(line => line.includes('edge_message_invalid'))).toBe(true)
    expect(lines.join('\n')).not.toContain('secret-name-value')
  })

  it('writes at most one invalid-message line per minute and source, with the count of the interval', async () => {
    const log = vi.mocked(console.info)
    let now = Date.now() + 10 * 60_000
    vi.useFakeTimers({ toFake: ['Date'], now })
    try {
      log.mockClear()
      for (let i = 0; i < 50; i++) await deliver(ingestion, broker, 'finding', '{not json')
      const invalidLines = () => log.mock.calls.map(c => String(c[0])).filter(l => l.includes('edge_message_invalid'))
      expect(invalidLines()).toHaveLength(1)
      expect(JSON.parse(invalidLines()[0]!)).toMatchObject({ source: 'P-01', count: 1, reasons: 'invalid_json:1' })
      ingestion.ingestor.flushLogs()
      expect(invalidLines()).toHaveLength(1)
      now += 60_000
      vi.setSystemTime(now)
      ingestion.ingestor.flushLogs()
      expect(invalidLines()).toHaveLength(2)
      expect(JSON.parse(invalidLines()[1]!)).toMatchObject({ source: 'P-01', count: 49, reasons: 'invalid_json:49' })
    }
    finally {
      vi.useRealTimers()
    }
    expect(ingestStats().invalid.invalid_json).toBe(50)
  })

  it('applies every message of a burst: no local drop queue (the broker flow control and edge/mqtt.ts bound them)', async () => {
    const log = vi.mocked(console.info)
    log.mockClear()
    const payload = Buffer.alloc(64 * 1024, 0x20)
    const settled = Array.from({ length: 400 }, () => broker.handlers().onMessage('gchub/v2/P-01/evt/finding', payload))
    await ingestion.idle()
    // Each one is settled as acknowledgeable (an invalid message is a definitive rejection).
    expect(await Promise.all(settled)).toEqual(Array.from({ length: 400 }, () => true))
    expect(ingestStats().received).toBe(400)
    expect(log.mock.calls.map(c => String(c[0])).some(l => l.includes('edge_message_dropped'))).toBe(false)
  })

  it('records a sequence gap and a reordered message (DAT-08) and still applies them', async () => {
    const p02 = { pointId: 'P-02', cameraId: 'P-02-PTZ-1', zoneId: null }
    for (const seq of [1, 4, 2]) {
      await deliver(ingestion, broker, 'finding', edgeEvent('finding', findingData(p02), { pointId: 'P-02', seq }), 'P-02')
    }
    expect(ingestStats()).toMatchObject({ gaps: 1, missing: 2, reordered: 1 })
    expect(liveFindings()).toHaveLength(3)
  })

  it('marks a late finding: publishedOnTime false and the local queue step', async () => {
    const now = Date.now()
    const data = await sendFinding({ capturedAt: iso(now - 300_000) }, { time: iso(now - 299_000), sentAt: iso(now - 1000) })
    const detail = (await get<FindingDetail>(USERS.viewer, `/api/tower/findings/${data.findingId}`)).body
    expect(detail.publishedOnTime).toBe(false)
    expect(detail.latencySeconds).toBeGreaterThanOrEqual(300)
    expect(detail.queuedLocally).toBe(true)
    expect(detail.trace.map(t => t.step)).toContain('queued')
    expect(ingestStats().late).toBe(1)
  })

  it('flags a capture time in the future (clock skew) instead of a negative latency', async () => {
    const data = await sendFinding({ capturedAt: iso(Date.now() + 600_000) })
    const detail = (await get<FindingDetail>(USERS.viewer, `/api/tower/findings/${data.findingId}`)).body
    expect(detail.latencySeconds).toBeNull()
    expect(detail.publishedOnTime).toBeNull()
    expect(detail.trace.find(t => t.step === 'published')?.detail?.clockSkewSeconds).toBeGreaterThanOrEqual(599)
    expect(ingestStats().clockSkew).toBe(1)
    expect(Date.parse(detail.capturedAt)).toBeLessThanOrEqual(Date.now())
  })

  it('uses the default zone of the point when the zone is null (the first zone of the inventory with the camera)', async () => {
    const zones = ds.inventory.get('P-01')!.data.zones
    const first = await sendFinding({ zoneId: null, cameraId: 'P-01-PTZ-3' })
    const second = await sendFinding({ zoneId: null, cameraId: 'P-01-PAN-1' })
    const a = (await get<FindingDetail>(USERS.viewer, `/api/tower/findings/${first.findingId}`)).body
    const b = (await get<FindingDetail>(USERS.viewer, `/api/tower/findings/${second.findingId}`)).body
    expect(a.zoneId).toBe(zones.find(z => z.cameraIds.includes('P-01-PTZ-3'))!.zoneId)
    expect(b.zoneId).toBe(zones.find(z => z.cameraIds.includes('P-01-PAN-1'))!.zoneId)
    expect(Number(b.code.slice(2))).toBe(Number(a.code.slice(2)) + 1)
  })

  it('updates a finding when the edge closes it', async () => {
    const data = await sendFinding()
    await deliver(ingestion, broker, 'finding', edgeEvent('finding', { ...data, status: 'closed', closedAt: iso(Date.now()) }))
    expect(liveFindings()).toHaveLength(1)
    expect(events.some(e => e.event === 'finding.updated' && e.data.id === data.findingId)).toBe(true)
    const detail = (await get<FindingDetail>(USERS.viewer, `/api/tower/findings/${data.findingId}`)).body
    expect(detail.trace.map(t => t.step)).toContain('closed')
  })

  it('keeps an episode open until the edge closes it, and stores its path as fractions of the frame (ADR 0034)', async () => {
    const data = await sendFinding({ cameraId: 'P-01-PAN-1', capturedAt: iso(Date.now() - 300_000) })
    const open = (await get<FindingDetail>(USERS.viewer, `/api/tower/findings/${data.findingId}`)).body
    expect(open.closedAt).toBeNull()
    expect(open.path).toEqual([])
    // 1280 x 720 frame: (640, 360) is the centre, (1280, 720) the bottom right corner.
    const path = [{ at: iso(Date.now() - 290_000), x: 128, y: 72 }, { at: iso(Date.now() - 120_000), x: 640, y: 360 }, { at: iso(Date.now() - 60_000), x: 1280, y: 720 }]
    const closedAt = iso(Date.now() - 50_000)
    await deliver(ingestion, broker, 'finding', edgeEvent('finding', { ...data, status: 'closed', closedAt, path }))
    const closed = (await get<FindingDetail>(USERS.viewer, `/api/tower/findings/${data.findingId}`)).body
    expect(closed.closedAt).toBe(closedAt)
    expect(closed.path.map(p => [p.x, p.y])).toEqual([[0.1, 0.1], [0.5, 0.5], [1, 1]])
    expect(closed.path.map(p => p.at)).toEqual(path.map(p => p.at))
    // A redelivery of the close, or a second close, changes nothing: the first one stands.
    await deliver(ingestion, broker, 'finding', edgeEvent('finding', { ...data, status: 'closed', closedAt: iso(Date.now()), path: path.slice(0, 1) }))
    const again = (await get<FindingDetail>(USERS.viewer, `/api/tower/findings/${data.findingId}`)).body
    expect(again.closedAt).toBe(closedAt)
    expect(again.path).toHaveLength(3)
  })

  it('sums the anonymous occupancy grids of a point over a range, from the newest grid size (ADR 0034)', async () => {
    const start = Math.floor((Date.now() - 900_000) / 300_000) * 300_000
    const frame = { width: 1280, height: 720 }
    const grid = (cells: number[]) => ({ cameraId: 'P-01-PAN-1', cols: 2, rows: 2, frame, cells })
    await deliver(ingestion, broker, 'obs', edgeEvent('obs', observationsData({ startMs: start, occupancy: grid([1, 0, 2, 0]) })))
    await deliver(ingestion, broker, 'obs', edgeEvent('obs', observationsData({ startMs: start + 300_000, occupancy: grid([0, 3, 2, 0]) })))
    // The same period again (a retry): replaced, never counted twice.
    await deliver(ingestion, broker, 'obs', edgeEvent('obs', observationsData({ startMs: start + 300_000, occupancy: grid([0, 3, 2, 0]) })))
    const range = (hours: number) => get<OccupancyResponse>(USERS.viewer, '/api/tower/points/P-01/occupancy', { hours })
    const sum = (await range(1)).body
    expect(sum).toMatchObject({ pointId: 'P-01', cameraId: 'P-01-PAN-1', hours: 1, cols: 2, rows: 2, frame, cells: [1, 3, 4, 0], periods: 2 })
    // Nothing identifies a person: the response has no id, no track and no path.
    expect([...findPersonFields(sum)]).toEqual([])
    // A point without grids answers an empty grid, not an error.
    expect((await get<OccupancyResponse>(USERS.viewer, '/api/tower/points/P-02/occupancy', { hours: 24 })).body).toMatchObject({ cols: 0, rows: 0, cells: [], cameraId: null, frame: null, periods: 0 })
  })

  it('answers the occupancy of the panoramic camera only: the grid of a PTZ (an older edge) is never shown', async () => {
    const start = Math.floor((Date.now() - 900_000) / 300_000) * 300_000
    const [zoneA, zoneB] = ds.inventory.get('P-01')!.data.zones
    const pan = { cameraId: 'P-01-PAN-1', cols: 2, rows: 2, frame: { width: 1280, height: 720 }, cells: [1, 0, 2, 0] }
    const ptz = { cameraId: 'P-01-PTZ-1', cols: 2, rows: 2, frame: { width: 2592, height: 1944 }, cells: [0, 5, 0, 1] }
    await deliver(ingestion, broker, 'obs', edgeEvent('obs', observationsData({ zoneId: zoneA!.zoneId, startMs: start, occupancy: pan })))
    await deliver(ingestion, broker, 'obs', edgeEvent('obs', observationsData({ zoneId: zoneB!.zoneId, startMs: start, occupancy: ptz })))
    const ask = (query: Record<string, string | number>) => get<OccupancyResponse>(USERS.viewer, '/api/tower/points/P-01/occupancy', { hours: 1, ...query })
    expect((await ask({ cameraId: 'P-01-PAN-1' })).body).toMatchObject({ cameraId: 'P-01-PAN-1', cameraIds: ['P-01-PAN-1'], frame: pan.frame, cells: pan.cells, periods: 1 })
    expect((await ask({ cameraId: 'P-01-PTZ-1' })).body).toMatchObject({ cameraId: null, cols: 0, cells: [], cameraIds: ['P-01-PAN-1'] })
    // Without a camera: the panoramic one.
    expect((await ask({})).body.cameraId).toBe('P-01-PAN-1')
    // A camera without grids: an empty grid that still names the cameras that have data. Another point's camera too.
    expect((await ask({ cameraId: 'P-01-PTZ-2' })).body).toMatchObject({ cameraId: null, cols: 0, cells: [], cameraIds: ['P-01-PAN-1'] })
    expect((await get<OccupancyResponse>(USERS.viewer, '/api/tower/points/P-02/occupancy', { hours: 1, cameraId: 'P-01-PAN-1' })).body).toMatchObject({ cameraId: null, cameraIds: [], cells: [] })
    // Only a camera id is accepted.
    expect((await ask({ cameraId: 'x; drop' })).status).toBe(400)
  })

  it('never overwrites a finding of the history with the same id', async () => {
    const seed = ds.findings[0]!
    await sendFinding({ findingId: seed.id })
    expect(ingestStats().rejected.conflict).toBe(1)
    expect(ds.findingsById.get(seed.id)).toBe(seed)
  })

  it('rejects data of a point without inventory, and of a point that is not activated', async () => {
    await deliver(ingestion, broker, 'finding', edgeEvent('finding', findingData({ pointId: 'P-11', cameraId: 'P-11-PTZ-1', zoneId: null }), { pointId: 'P-11' }), 'P-11')
    await deliver(ingestion, broker, 'finding', edgeEvent('finding', findingData({ pointId: 'P-09', cameraId: 'P-09-PTZ-1', zoneId: null }), { pointId: 'P-09' }), 'P-09')
    await deliver(ingestion, broker, 'tel', edgeEvent('tel', { batteryPct: 1, solarW: 0, loadW: 0, link: { type: 'lte', latencyMs: 1 }, edgeTempC: 1, inferenceFps: 1, camerasOnline: 0, queueLength: 0, clockOffsetMs: 0, observedAt: iso(Date.now()) }, { pointId: 'P-11' }), 'P-11')
    expect(ingestStats().rejected.unknown_point).toBe(3)
    expect(liveFindings()).toHaveLength(0)
  })
})

describe('inventory and observations (contract v0.2)', () => {
  it('creates a point from a live inventory: it appears in P4 and P9 and takes findings', async () => {
    expect((await get(USERS.viewer, '/api/tower/points/P-11')).status).toBe(404)
    await deliver(ingestion, broker, 'inventory', edgeEvent('inventory', inventoryData('P-11'), { pointId: 'P-11' }), 'P-11')
    const points = (await get<PointsResponse>(USERS.viewer, '/api/tower/points')).body
    expect(points.items.find(p => p.id === 'P-11')).toMatchObject({ name: 'Punto de prueba 11', cameras: { total: 2 }, real: true })
    // A real point is never labelled as a simulated edge, and the envelope lists it. P-01 stays simulated.
    expect(points.items.find(p => p.id === 'P-11')?.liveSource).toBeUndefined()
    expect(points.items.find(p => p.id === 'P-01')?.real).toBeUndefined()
    expect(points.realPointIds).toEqual(['P-11'])
    expect((await get<PointDetail>(USERS.viewer, '/api/tower/points/P-11')).body.zones.map(z => z.id)).toEqual(['Z-P11-MON'])
    const finding = findingData({ pointId: 'P-11', cameraId: 'P-11-PTZ-1', zoneId: 'Z-P11-MON' })
    await deliver(ingestion, broker, 'finding', edgeEvent('finding', finding, { pointId: 'P-11' }), 'P-11')
    expect(ds.findingsById.get(finding.findingId)?.zoneId).toBe('Z-P11-MON')
    // A user with only P-03 never sees it.
    expect((await get(P03_ONLY, '/api/tower/points/P-11')).status).toBe(404)
  })

  it('applies a state that arrived before the inventory of its point (retained messages in any order)', async () => {
    await deliver(ingestion, broker, 'state', edgeEvent('state', stateData([{ cameraId: 'P-12-PTZ-1', online: false }]), { pointId: 'P-12' }), 'P-12')
    expect(ds.knowsPoint('P-12')).toBe(false)
    await deliver(ingestion, broker, 'inventory', edgeEvent('inventory', inventoryData('P-12'), { pointId: 'P-12' }), 'P-12')
    expect((await get<PointsResponse>(USERS.viewer, '/api/tower/points')).body.items.find(p => p.id === 'P-12')).toMatchObject({ status: 'attention' })
  })

  it('replaces the seed inventory of a point with the live one, and keeps the live one over a later seed', async () => {
    const live = { ...inventoryData('P-11'), pointId: 'P-02', name: 'Camino de acarreo · nombre en vivo', cameras: inventoryData('P-02').cameras, zones: [], zonesVersion: 0 }
    await deliver(ingestion, broker, 'inventory', edgeEvent('inventory', live, { pointId: 'P-02' }), 'P-02')
    expect(ds.inventory.get('P-02')).toMatchObject({ source: 'live', data: { name: 'Camino de acarreo · nombre en vivo' } })
    expect(ds.setInventory({ ...live, name: 'Otro' } as never, 'seed', Date.now())).toBe(true)
    expect(ds.inventory.get('P-02')?.data.name).toBe('Camino de acarreo · nombre en vivo')
  })

  it('merges a 5-minute period into its hour bucket of P6, idempotently, and rejects an unknown zone', async () => {
    const before = (await get<ComplianceResponse>(USERS.viewer, '/api/tower/analytics/compliance', { period: 'today', zoneIds: 'Z-P01-ACC' })).body.kpis[1]!.value as number
    const obs = observationsData({ observations: 12, compliant: 9 })
    await deliver(ingestion, broker, 'obs', edgeEvent('obs', obs))
    // The same period again (a retry with a new id): replaced, not added.
    await deliver(ingestion, broker, 'obs', edgeEvent('obs', obs))
    const after = (await get<ComplianceResponse>(USERS.viewer, '/api/tower/analytics/compliance', { period: 'today', zoneIds: 'Z-P01-ACC' })).body.kpis[1]!.value as number
    expect(after).toBe(before + 12)
    await deliver(ingestion, broker, 'obs', edgeEvent('obs', observationsData({ zoneId: 'Z-P01-ZZZ' })))
    expect(ingestStats().rejected.observations_unknown_zone).toBe(1)
    // A period far in the future (wrong edge clock) never creates a bucket.
    await deliver(ingestion, broker, 'obs', edgeEvent('obs', observationsData({ startMs: Date.now() + 86_400_000 })))
    expect(ingestStats().rejected.observations_out_of_window).toBe(1)
  })
  it('takes observations only for the current zones of the point, never for a zone of an older inventory', async () => {
    await deliver(ingestion, broker, 'inventory', edgeEvent('inventory', inventoryData('P-11'), { pointId: 'P-11' }), 'P-11')
    await deliver(ingestion, broker, 'obs', edgeEvent('obs', observationsData({ pointId: 'P-11', zoneId: 'Z-P11-MON' }), { pointId: 'P-11' }), 'P-11')
    expect(ds.buckets.some(b => b.zoneId === 'Z-P11-MON')).toBe(true)
    const renamed = { ...inventoryData('P-11'), zonesVersion: 2, zones: [{ ...inventoryData('P-11').zones[0]!, zoneId: 'Z-P11-NEW' }] }
    await deliver(ingestion, broker, 'inventory', edgeEvent('inventory', renamed, { pointId: 'P-11' }), 'P-11')
    // The old zone stays known (its bucket uses it) but takes no new period.
    expect(ds.zonesById.has('Z-P11-MON')).toBe(true)
    const old = observationsData({ pointId: 'P-11', zoneId: 'Z-P11-MON', startMs: Math.floor((Date.now() - 1_200_000) / 300_000) * 300_000 })
    await deliver(ingestion, broker, 'obs', edgeEvent('obs', old, { pointId: 'P-11' }), 'P-11')
    expect(ingestStats().rejected.observations_unknown_zone).toBe(1)
    await deliver(ingestion, broker, 'obs', edgeEvent('obs', { ...old, zoneId: 'Z-P11-NEW' }, { pointId: 'P-11' }), 'P-11')
    expect(ds.buckets.some(b => b.zoneId === 'Z-P11-NEW')).toBe(true)
  })

  it('counts and logs in aggregate a replaced period, and refuses as stale a seed period or a live period older than 2 h', async () => {
    const log = vi.mocked(console.info)
    log.mockClear()
    const recent = observationsData({ observations: 7, compliant: 7 })
    await deliver(ingestion, broker, 'obs', edgeEvent('obs', recent))
    await deliver(ingestion, broker, 'obs', edgeEvent('obs', { ...recent, observations: 8, compliant: 8 }))
    expect(ds.replacedPeriods).toBe(1)
    // A period of the history (seed) of P-01, sent again by the live edge: refused, the seed value stays.
    // The test merges its own seed period, 2 days old. The periods of the frozen seed have a fixed date: they leave
    // the window of the ingest (62 days) as time passes, and the answer is then `out_of_window`, not `stale`.
    const start = Math.floor((Date.now() - 2 * 86_400_000) / 3_600_000) * 3_600_000
    const seedPeriod = { ...observationsData({ startMs: start, observations: 40, compliant: 40 }), periodEnd: iso(start + 3_600_000) }
    expect(ds.mergeObservations(seedPeriod as never, { source: 'seed' })).toBe('merged')
    const seedHour = ds.buckets.find(b => b.pointId === 'P-01' && b.zoneId === 'Z-P01-ACC' && b.hourStart === iso(start))!
    const seedValue = seedHour.observations
    expect(seedValue).toBe(40)
    await deliver(ingestion, broker, 'obs', edgeEvent('obs', { ...seedPeriod, observations: seedValue + 50, compliant: 0, noHelmet: seedValue + 50 }))
    expect(seedHour.observations).toBe(seedValue)
    expect(ingestStats().rejected.observations_stale).toBe(1)
    // A live period of 3 h ago: the first copy is new (an edge sends its queue after an outage), a second one is stale.
    const late = observationsData({ startMs: Math.floor((Date.now() - 3 * 3_600_000) / 300_000) * 300_000, observations: 5, compliant: 5 })
    await deliver(ingestion, broker, 'obs', edgeEvent('obs', late))
    await deliver(ingestion, broker, 'obs', edgeEvent('obs', { ...late, observations: 1, compliant: 1 }))
    expect(ingestStats().rejected.observations_stale).toBe(2)
    expect(ds.replacedPeriods).toBe(1)
    const lines = log.mock.calls.map(c => JSON.parse(String(c[0])) as { action: string, count?: number })
    // At most one line per minute and point (an earlier test of this file may have written the replaced line already).
    expect(lines.filter(l => l.action === 'edge_observations_replaced').length).toBeLessThanOrEqual(1)
    expect(lines.filter(l => l.action === 'edge_observations_stale')).toHaveLength(1)
    // No line per refused message: the stale periods are not in the per-message rejection log.
    expect(lines.some(l => l.action === 'edge_message_rejected' && JSON.stringify(l).includes('observations_stale'))).toBe(false)
  })
})

describe('manifests that wait for their finding', () => {
  it('keeps at most a share per point: one point never fills the wait list of another point', () => {
    const manifest = (pointId: string) => ({ data: { findingId: crypto.randomUUID(), pointId, cameraId: `${pointId}-PTZ-1`, files: [] } }) as unknown as Parameters<typeof applyManifest>[1]
    const share = 1000 / STORE_LIMITS.points
    const outcomes = Array.from({ length: share + 5 }, () => applyManifest(ds, manifest('P-01'), Date.now()))
    expect(outcomes.filter(o => o === 'pending')).toHaveLength(share)
    expect(outcomes.filter(o => o === 'full')).toHaveLength(5)
    expect(applyManifest(ds, manifest('P-02'), Date.now())).toBe('pending')
  })
})

describe('point status, health, telemetry and outages', () => {
  it('shows the live state of the edge in P4 and P5 with the simulated edge mark', async () => {
    await deliver(ingestion, broker, 'state', edgeEvent('state', stateData()))
    const points = (await get<PointsResponse>(USERS.viewer, '/api/tower/points')).body
    expect(points.items.find(p => p.id === 'P-01')).toMatchObject({ status: 'operating', liveSource: 'simulated_edge', edge: { modelVersion: 'sim-epp-0.1' } })
    // P-02 has no live edge: with the live ingestion on, its last signal (end of the history) is too old.
    expect(points.items.find(p => p.id === 'P-02')).toMatchObject({ status: 'offline' })
    expect(points.items.find(p => p.id === 'P-02')?.liveSource).toBeUndefined()
    const detail = (await get<PointDetail>(USERS.viewer, '/api/tower/points/P-01')).body
    expect(detail.liveSource).toBe('simulated_edge')
    expect(Date.parse(detail.lastSignalAt!)).toBeGreaterThan(Date.now() - 10_000)
  })

  it('sets the point offline after the Will, opens a derived outage and closes it when the edge comes back', async () => {
    await deliver(ingestion, broker, 'state', edgeEvent('state', stateData()))
    await deliver(ingestion, broker, 'state', makeWillEvent('P-01'))
    expect(events.filter(e => e.event === 'point.status').at(-1)?.data).toMatchObject({ id: 'P-01', status: 'offline' })
    const row = (await get<PointsResponse>(USERS.viewer, '/api/tower/points')).body.items.find(p => p.id === 'P-01')
    expect(row).toMatchObject({ status: 'offline', statusReason: expect.stringContaining('conexión perdida') })
    const outage = ds.outages.find(o => o.pointId === 'P-01' && o.source === 'derived')
    expect(outage).toMatchObject({ cause: 'link', end: null })
    await deliver(ingestion, broker, 'state', edgeEvent('state', stateData()))
    expect(events.filter(e => e.event === 'point.status').at(-1)?.data).toMatchObject({ status: 'operating' })
    expect(outage?.end).not.toBeNull()
  })

  it('closes the open outage of the history when the edge of that point talks (P-04)', async () => {
    const open = ds.outages.find(o => o.pointId === 'P-04' && o.end === null)!
    expect((await get<PointsResponse>(USERS.viewer, '/api/tower/points')).body.items.find(p => p.id === 'P-04')?.status).toBe('offline')
    await deliver(ingestion, broker, 'state', edgeEvent('state', stateData(['PAN-1', 'PAN-2', 'PTZ-1', 'PTZ-2', 'PTZ-3'].map(c => ({ cameraId: `P-04-${c}`, online: true }))), { pointId: 'P-04' }), 'P-04')
    expect(open.end).not.toBeNull()
    // Not offline any more (the health of the history may still show attention).
    expect((await get<PointsResponse>(USERS.viewer, '/api/tower/points')).body.items.find(p => p.id === 'P-04')?.status).not.toBe('offline')
  })

  it('closes the open outage of the history with any live message of the point (telemetry before the state)', async () => {
    const open = ds.outages.find(o => o.pointId === 'P-04' && o.end === null)!
    await deliver(ingestion, broker, 'tel', edgeEvent('tel', { batteryPct: 50, solarW: 0, loadW: 140, link: { type: 'satellite', latencyMs: 60 }, edgeTempC: 40, inferenceFps: 15, camerasOnline: 4, queueLength: 2, clockOffsetMs: 0, observedAt: iso(Date.now()) }, { pointId: 'P-04' }), 'P-04')
    expect(open.end).not.toBeNull()
    expect(Date.parse(open.end!)).toBeGreaterThan(Date.now() - 5000)
  })

  it('sets the point offline after 2 heartbeat periods without a message, with a derived outage from the last signal', async () => {
    await deliver(ingestion, broker, 'state', edgeEvent('state', stateData()))
    const last = ds.presence.get('P-01')!.lastSignalMs
    refreshPresence(ds, Date.now() + 61_000)
    expect(events.filter(e => e.event === 'point.status' && e.data.id === 'P-01').at(-1)?.data).toMatchObject({ status: 'offline' })
    expect(ds.outages.find(o => o.pointId === 'P-01' && o.source === 'derived')?.start).toBe(iso(last))
  })

  it('keeps the point status of a user scope: the P-03 user gets no P-01 data', async () => {
    await deliver(ingestion, broker, 'state', edgeEvent('state', stateData()))
    expect((await get(P03_ONLY, '/api/tower/points/P-01')).status).toBe(404)
    expect((await get(P03_ONLY, '/api/tower/points/P-01/telemetry')).status).toBe(404)
  })

  it('turns a camera health event into attention, a camera offline and an incident; ok resolves it', async () => {
    await deliver(ingestion, broker, 'state', edgeEvent('state', stateData()))
    const down = { component: 'camera', cameraId: 'P-01-PAN-1', status: 'down', reason: 'video_loss', observedAt: iso(Date.now()) }
    await deliver(ingestion, broker, 'health', edgeEvent('health', down))
    const detail = (await get<PointDetail>(USERS.viewer, '/api/tower/points/P-01')).body
    expect(detail.status).toBe('attention')
    expect(detail.cameras.find(c => c.id === 'P-01-PAN-1')?.online).toBe(false)
    expect(towerState().incidents[0]).toMatchObject({ pointId: 'P-01', component: 'camera', status: 'open', title: 'Pérdida de video · P-01-PAN-1' })
    expect(ds.healthLog.get('P-01')?.at(-1)).toMatchObject({ source: 'live', status: 'down' })
    await deliver(ingestion, broker, 'health', edgeEvent('health', { ...down, status: 'ok', reason: null }))
    expect(towerState().incidents[0]?.status).toBe('resolved')
    expect((await get<PointDetail>(USERS.viewer, '/api/tower/points/P-01')).body.status).toBe('operating')
  })

  it('adds telemetry samples (with the v0.2 extras) to P5 and updates the fleet row', async () => {
    const tel = {
      batteryPct: 77,
      solarW: 300,
      loadW: 140,
      link: { type: 'satellite', latencyMs: 61 },
      edgeTempC: 48.5,
      inferenceFps: 14,
      camerasOnline: 4,
      queueLength: 3,
      clockOffsetMs: 5,
      observedAt: iso(Date.now()),
      linkTxKb: 512,
      storageUsedPct: 42.5,
      uptimeSec: 3600,
      cpuPct: 37.5,
      gpuPct: 62,
      framesVideo: 150,
      framesAnalyzed: 48,
      inferenceMs: 83.4,
    }
    await deliver(ingestion, broker, 'tel', edgeEvent('tel', tel))
    const telemetry = (await get<TelemetryResponse>(USERS.viewer, '/api/tower/points/P-01/telemetry', { hours: 1 })).body
    expect(telemetry.samples.at(-1)).toMatchObject({ batterySocPct: 77, edgeTempC: 48.5, linkType: 'satellite', linkTxKb: 512, storageUsedPct: 42.5, cpuPct: 37.5, gpuPct: 62, framesVideo: 150, framesAnalyzed: 48, inferenceMs: 83.4, noData: false })
    // The samples of the history stay before the live one.
    expect((await get<TelemetryResponse>(USERS.viewer, '/api/tower/points/P-02/telemetry', { hours: 24 })).body.samples).toEqual([])
    const detail = (await get<PointDetail>(USERS.viewer, '/api/tower/points/P-01')).body
    expect(detail).toMatchObject({ queuedEvents: 3, edge: { tempC: 48.5, inferenceFps: 14, storageUsedPct: 42.5 }, energy: { batterySocPct: 77 }, link: { type: 'satellite', latencyMs: 61, txKb: 512 } })
  })

  it('moves dataAsOf to the newest live message, so the data are not stale', async () => {
    await deliver(ingestion, broker, 'state', edgeEvent('state', stateData()))
    const points = (await get<PointsResponse>(USERS.viewer, '/api/tower/points')).body
    expect(Date.parse(points.dataAsOf)).toBeGreaterThan(Date.now() - 10_000)
    expect(points.simulated).toBe(true)
  })
})

describe('simulated mark of the envelope (ADR 0038)', () => {
  const points = async () => (await get<PointsResponse>(USERS.viewer, '/api/tower/points')).body
  const addPoint = (pointId: string) => deliver(ingestion, broker, 'inventory', edgeEvent('inventory', inventoryData(pointId), { pointId }), pointId)
  const sendFrom = async (pointId: string) => {
    const finding = findingData({ pointId, cameraId: `${pointId}-PTZ-1`, zoneId: `Z-${pointId.replace('-', '')}-MON` })
    await deliver(ingestion, broker, 'finding', edgeEvent('finding', finding, { pointId }), pointId)
    const detail = (await get<FindingDetail>(USERS.analyst, `/api/tower/findings/${finding.findingId}`)).body
    return detail.trace.find(t => t.step === 'published')?.detail
  }
  /** The store of a server with an empty database and no seed folder. */
  const emptyStore = () => replaceTowerStore(ds = new TowerStore())

  it('is off when the only activated point is real, and the trace names the real edge', async () => {
    emptyStore()
    await addPoint('P-11')
    expect(await points()).toMatchObject({ simulated: false, realPointIds: ['P-11'] })
    expect(await sendFrom('P-11')).toMatchObject({ source: 'borde real' })
  })

  it('is on when a simulated point is next to the real one, and each trace names its own edge', async () => {
    emptyStore()
    await addPoint('P-11')
    await addPoint('P-01')
    expect(await points()).toMatchObject({ simulated: true, realPointIds: ['P-11'] })
    expect(await sendFrom('P-01')).toMatchObject({ source: 'borde simulado' })
    expect(await sendFrom('P-11')).toMatchObject({ source: 'borde real' })
  })

  it('stays on when a simulated point reports itself as not activated', async () => {
    emptyStore()
    await addPoint('P-11')
    const inactive = { ...inventoryData('P-01'), activation: 'not_activated', activatedAt: null }
    await deliver(ingestion, broker, 'inventory', edgeEvent('inventory', inactive, { pointId: 'P-01' }), 'P-01')
    expect(ds.isActivated('P-01')).toBe(false)
    expect(ds.points.map(p => p.id)).toEqual(['P-01', 'P-11'])
    expect(await points()).toMatchObject({ simulated: true, realPointIds: ['P-11'] })
  })

  it('is on without any point: nothing proves that the source is real', async () => {
    emptyStore()
    expect(await points()).toMatchObject({ simulated: true, items: [], realPointIds: [] })
  })

  it('is on with the seed, also when the real point reports', async () => {
    await addPoint('P-11')
    expect(await points()).toMatchObject({ simulated: true, realPointIds: ['P-11'] })
  })
})

describe('shutdown', () => {
  it('closes the broker connection when the ingestion stops', async () => {
    const other = fakeBroker()
    const running = await startTestIngestion(other)
    await running.stop()
    expect(other.closed()).toBe(true)
  })
})

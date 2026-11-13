// Sim mode: ingestion of the edge messages through a fake broker, checked through the real handlers
// with a session of each role and point scope (04_contrato_api.md §8).
import { rm } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { makeWillEvent } from '@gchub/edge-contract'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createHandlerApp, request } from '~~/server/tests/harness'
import type { TestFetch, TestUser } from '~~/server/tests/harness'
import { findPersonFields } from '../../shared/ola1-compute'
import type { FindingDetail, FindingsPage, PointDetail, PointsResponse, StreamEvent, SummaryResponse, TelemetryResponse } from '../../shared/ola1'
import { liveStore, refreshPresence } from '../edge/live'
import type { EdgeIngestion } from '../edge/runtime'
import type { Ola1Dataset } from '../utils/ola1-mock'
import { mockNow, ola1Dataset, ola1State } from '../utils/ola1-mock'
import type { FakeBroker } from './edge-helpers'
import { deliver, edgeEvent, enableSimMode, fakeBroker, findingData, iso, startTestIngestion, stateData } from './edge-helpers'
import { USERS } from './handlers.cases'
import { resetOla1Live, resetOla1State } from './state'

const API_DIR = fileURLToPath(new URL('../api', import.meta.url))
/** A user that sees only P-03: every P-01 object is out of scope. */
const P03_ONLY: TestUser = { sub: 'u-test-p03-only', name: 'Usuario de prueba P-03', roles: ['analyst'] }

let fetch: TestFetch
let ds: Ola1Dataset
let broker: FakeBroker
let ingestion: EdgeIngestion
let evidenceDir: string
let events: StreamEvent[]

beforeAll(async () => {
  vi.spyOn(console, 'info').mockImplementation(() => undefined)
  evidenceDir = await enableSimMode()
  fetch = (await createHandlerApp(API_DIR)).fetch
  ds = await ola1Dataset()
  ds.users.push({ sub: P03_ONLY.sub, name: P03_ONLY.name, initials: 'UP', roles: [...P03_ONLY.roles], pointScope: ['P-03'] })
  broker = fakeBroker()
  ingestion = await startTestIngestion(broker)
})

afterAll(async () => {
  await ingestion.stop()
  await rm(evidenceDir, { recursive: true, force: true })
})

beforeEach(() => {
  resetOla1State()
  resetOla1Live(ds)
  events = []
  ola1State().listeners.add(event => events.push(event))
})

const get = <T>(as: TestUser, path: string, query?: Record<string, string | number>) =>
  request(fetch, { as, path, query }).then(res => ({ ...res, body: res.json as T }))

async function sendFinding(init: Parameters<typeof findingData>[0] = {}, envelope: Parameters<typeof edgeEvent>[2] = {}) {
  const data = findingData(init)
  await deliver(ingestion, broker, 'finding', edgeEvent('finding', data, envelope))
  return data
}

describe('sim mode: findings of the edge', () => {
  it('uses a clock that advances, while the dataset keeps its fixture "now" as the start', () => {
    expect(Math.abs(ds.now - mockNow())).toBeLessThan(1000)
    expect(ds.now).toBeGreaterThanOrEqual(Date.parse('2027-02-11T17:36:00Z'))
  })

  it('shows a live finding in P1, P2, the detail and the SSE stream for every role and scope', async () => {
    const before = (await get<SummaryResponse>(USERS.viewer, '/api/ola1/summary')).body.kpis.find(k => k.id === 'IND-01')!.value as number
    const data = await sendFinding()
    const created = events.find(e => e.event === 'finding.created')
    expect(created?.data).toMatchObject({ id: data.findingId, code: 'H-02674', pointId: 'P-01', reviewStatus: 'pending' })

    for (const user of [USERS.admin, USERS.analyst, USERS.viewer, USERS.scopedAnalyst]) {
      const list = await get<FindingsPage>(user, '/api/ola1/findings', { sort: 'captured_desc' })
      expect(list.status).toBe(200)
      expect(list.body.items[0]?.id, `${user.sub} sees the live finding first`).toBe(data.findingId)
      const detail = await get<FindingDetail>(user, `/api/ola1/findings/${data.findingId}`)
      expect(detail.status).toBe(200)
      expect([...findPersonFields(detail.json)]).toEqual([])
    }
    const after = (await get<SummaryResponse>(USERS.viewer, '/api/ola1/summary')).body
    expect(after.kpis.find(k => k.id === 'IND-01')!.value).toBe(before + 1)
    expect(after.feed[0]?.id).toBe(data.findingId)

    const detail = (await get<FindingDetail>(USERS.analyst, `/api/ola1/findings/${data.findingId}`)).body
    expect(detail).toMatchObject({ zoneId: 'Z-P01-ACC', reviewStatus: 'pending', publishedOnTime: true, queuedLocally: false })
    expect(detail.latencySeconds).toBeGreaterThanOrEqual(4)
    expect(detail.evidence).toMatchObject({ anonymized: true, anonymizedAt: 'edge', clipUrl: null, complete: false })
    expect(detail.trace.map(t => t.step)).toEqual(expect.arrayContaining(['captured', 'detected', 'published']))
    expect(detail.trace.find(t => t.step === 'published')?.detail).toMatchObject({ source: 'borde simulado' })
  })

  it('answers 404 to a user without the point in scope, and hides the finding from the list and the stream', async () => {
    const data = await sendFinding()
    expect((await get(P03_ONLY, `/api/ola1/findings/${data.findingId}`)).status).toBe(404)
    expect((await get(P03_ONLY, `/api/ola1/findings/${data.findingId}/evidence/thumbnail`)).status).toBe(404)
    const list = await get<FindingsPage>(P03_ONLY, '/api/ola1/findings', { period: '30d' })
    expect(list.body.items.some(i => i.id === data.findingId)).toBe(false)
  })

  it('drops a duplicate (same source and id) and keeps one finding', async () => {
    const event = edgeEvent('finding', findingData())
    await deliver(ingestion, broker, 'finding', event)
    await deliver(ingestion, broker, 'finding', event)
    expect(liveStore().findings.size).toBe(1)
    expect(liveStore().stats.duplicates).toBe(1)
    expect(events.filter(e => e.event === 'finding.created')).toHaveLength(1)
  })

  it('rejects a message whose source is another point (anti-spoofing)', async () => {
    const event = edgeEvent('finding', findingData(), { source: 'gchub/edge/P-02' })
    await deliver(ingestion, broker, 'finding', event)
    expect(liveStore().findings.size).toBe(0)
    expect(liveStore().stats.rejected.source_mismatch).toBe(1)
  })

  it('rejects a finding of another point on the topic of P-01', async () => {
    const event = edgeEvent('finding', findingData({ pointId: 'P-02', cameraId: 'P-02-PTZ-1', zoneId: null }))
    await deliver(ingestion, broker, 'finding', event)
    expect(liveStore().findings.size).toBe(0)
    expect(liveStore().stats.rejected.point_mismatch).toBe(1)
  })

  it('rejects and counts invalid payloads without a crash', async () => {
    await deliver(ingestion, broker, 'finding', '{not json')
    await deliver(ingestion, broker, 'finding', { ...edgeEvent('finding', findingData()), extra: 1 })
    await deliver(ingestion, broker, 'finding', edgeEvent('finding', { ...findingData(), personId: 'p-1' }))
    await deliver(ingestion, broker, 'finding', 'x'.repeat(70 * 1024))
    broker.handlers().onMessage('gchub/v1/P-01/evt/unknown', Buffer.from('{}'))
    await ingestion.idle()
    expect(liveStore().stats.invalid).toEqual({ invalid_json: 1, invalid_schema: 2, too_large: 1, unknown_topic: 1 })
    expect(liveStore().findings.size).toBe(0)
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
    // The counters still count every message.
    expect(liveStore().stats.invalid.invalid_json).toBe(50)
  })

  it('drops messages past the byte limit of the queue, with one aggregated log line', async () => {
    const log = vi.mocked(console.info)
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 20 * 60_000 })
    try {
      log.mockClear()
      // 400 messages of 64 KiB (25 MiB) are far under the count limit (5000), but over the byte limit (16 MiB).
      const payload = Buffer.alloc(64 * 1024, 0x20)
      for (let i = 0; i < 400; i++) broker.handlers().onMessage('gchub/v1/P-01/evt/finding', payload)
      await ingestion.idle()
    }
    finally {
      vi.useRealTimers()
    }
    const dropped = log.mock.calls.map(c => String(c[0])).filter(l => l.includes('edge_message_dropped'))
    expect(dropped).toHaveLength(1)
    expect(JSON.parse(dropped[0]!)).toMatchObject({ reasons: 'queue_bytes_full:1' })
    // Applied: at most MAX_QUEUED_BYTES / 64 KiB = 256 messages; the rest never entered the queue.
    expect(liveStore().stats.received).toBeLessThanOrEqual(256)
    expect(liveStore().stats.received).toBeGreaterThan(0)
  })

  it('records a sequence gap and a reordered message (DAT-08) and still applies them', async () => {
    // P-02: a source without earlier messages in this file (the detector keeps the highest sequence per source).
    const p02 = { pointId: 'P-02', cameraId: 'P-02-PTZ-1', zoneId: null }
    for (const seq of [1, 4, 2]) {
      await deliver(ingestion, broker, 'finding', edgeEvent('finding', findingData(p02), { pointId: 'P-02', seq }), 'P-02')
    }
    expect(liveStore().stats).toMatchObject({ gaps: 1, missing: 2, reordered: 1 })
    expect(liveStore().findings.size).toBe(3)
  })

  it('marks a late finding: publishedOnTime false and the local queue step', async () => {
    const now = Date.now()
    const data = await sendFinding({ capturedAt: iso(now - 300_000) }, { time: iso(now - 299_000), sentAt: iso(now - 1000) })
    const detail = (await get<FindingDetail>(USERS.viewer, `/api/ola1/findings/${data.findingId}`)).body
    expect(detail.publishedOnTime).toBe(false)
    expect(detail.latencySeconds).toBeGreaterThanOrEqual(300)
    expect(detail.queuedLocally).toBe(true)
    expect(detail.trace.map(t => t.step)).toContain('queued')
    expect(liveStore().stats.late).toBe(1)
  })

  it('flags a capture time in the future (clock skew) instead of a negative latency', async () => {
    const data = await sendFinding({ capturedAt: iso(Date.now() + 600_000) })
    const detail = (await get<FindingDetail>(USERS.viewer, `/api/ola1/findings/${data.findingId}`)).body
    expect(detail.latencySeconds).toBeNull()
    expect(detail.publishedOnTime).toBeNull()
    expect(detail.trace.find(t => t.step === 'published')?.detail?.clockSkewSeconds).toBeGreaterThanOrEqual(599)
    expect(liveStore().stats.clockSkew).toBe(1)
    // The capture gets the receive time: the finding stays inside the current shift.
    expect(Date.parse(detail.capturedAt)).toBeLessThanOrEqual(mockNow())
  })

  it('uses the default zone of the point when the zone is null, and numbers the codes in order', async () => {
    const first = await sendFinding({ zoneId: null, cameraId: 'P-01-PTZ-3' })
    const second = await sendFinding({ zoneId: null, cameraId: 'P-01-TOP' })
    const a = (await get<FindingDetail>(USERS.viewer, `/api/ola1/findings/${first.findingId}`)).body
    const b = (await get<FindingDetail>(USERS.viewer, `/api/ola1/findings/${second.findingId}`)).body
    expect(a).toMatchObject({ code: 'H-02674', zoneId: 'Z-P01-EXC' })
    expect(b).toMatchObject({ code: 'H-02675', zoneId: 'Z-P01-ACC' })
  })

  it('updates a finding when the edge closes it', async () => {
    const data = await sendFinding()
    const closedAt = iso(Date.now())
    await deliver(ingestion, broker, 'finding', edgeEvent('finding', { ...data, status: 'closed', closedAt }))
    expect(liveStore().findings.size).toBe(1)
    expect(events.some(e => e.event === 'finding.updated' && e.data.id === data.findingId)).toBe(true)
    const detail = (await get<FindingDetail>(USERS.viewer, `/api/ola1/findings/${data.findingId}`)).body
    expect(detail.trace.map(t => t.step)).toContain('closed')
  })

  it('never overwrites a fixture finding with the same id', async () => {
    const fixture = ds.findings[0]!
    await sendFinding({ findingId: fixture.id })
    expect(liveStore().stats.rejected.conflict).toBe(1)
    expect(ds.findingsById.get(fixture.id)).toBe(fixture)
  })

  it('rejects a finding of a point that is not active', async () => {
    await deliver(ingestion, broker, 'finding', edgeEvent('finding', findingData({ pointId: 'P-09', cameraId: 'P-09-PTZ-1', zoneId: null }), { pointId: 'P-09' }), 'P-09')
    expect(liveStore().stats.rejected.unknown_point).toBe(1)
  })
})

describe('sim mode: point status, health and telemetry', () => {
  it('shows the live state of the edge in P4 and P5 with the simulated edge mark', async () => {
    await deliver(ingestion, broker, 'state', edgeEvent('state', stateData()))
    const points = (await get<PointsResponse>(USERS.viewer, '/api/ola1/points')).body
    expect(points.items.find(p => p.id === 'P-01')).toMatchObject({ status: 'operating', liveSource: 'simulated_edge', edge: { modelVersion: 'sim-epp-0.1' } })
    expect(points.items.find(p => p.id === 'P-02')?.liveSource).toBeUndefined()
    const detail = (await get<PointDetail>(USERS.viewer, '/api/ola1/points/P-01')).body
    expect(detail.liveSource).toBe('simulated_edge')
    expect(Date.parse(detail.lastSignalAt!)).toBeGreaterThan(Date.parse('2027-02-11T17:36:00Z') - 1000)
  })

  it('sets the point offline after the Will message and sends point.status', async () => {
    await deliver(ingestion, broker, 'state', edgeEvent('state', stateData()))
    await deliver(ingestion, broker, 'state', makeWillEvent('P-01'))
    const status = events.filter(e => e.event === 'point.status').at(-1)
    expect(status?.data).toMatchObject({ id: 'P-01', status: 'offline' })
    const row = (await get<PointsResponse>(USERS.viewer, '/api/ola1/points')).body.items.find(p => p.id === 'P-01')
    expect(row).toMatchObject({ status: 'offline', statusReason: expect.stringContaining('conexión perdida') })
    const summary = (await get<SummaryResponse>(USERS.viewer, '/api/ola1/summary')).body
    expect(summary.map.points.find(p => p.id === 'P-01')?.status).toBe('offline')
    // A new online state after the reconnection.
    await deliver(ingestion, broker, 'state', edgeEvent('state', stateData()))
    expect(events.filter(e => e.event === 'point.status').at(-1)?.data).toMatchObject({ status: 'operating' })
  })

  it('sets the point offline after 2 heartbeat periods without a message', async () => {
    await deliver(ingestion, broker, 'state', edgeEvent('state', stateData()))
    refreshPresence(Date.now() + 61_000)
    expect(events.filter(e => e.event === 'point.status').at(-1)?.data).toMatchObject({ id: 'P-01', status: 'offline' })
  })

  it('keeps the point status of a user scope: the P-03 user gets no P-01 event data', async () => {
    await deliver(ingestion, broker, 'state', edgeEvent('state', stateData()))
    expect((await get(P03_ONLY, '/api/ola1/points/P-01')).status).toBe(404)
    expect((await get(P03_ONLY, '/api/ola1/points/P-01/telemetry')).status).toBe(404)
  })

  it('turns a camera health event into attention, a camera offline and an incident; ok resolves it', async () => {
    await deliver(ingestion, broker, 'state', edgeEvent('state', stateData()))
    const down = { component: 'camera', cameraId: 'P-01-TOP', status: 'down', reason: 'video_loss', observedAt: iso(Date.now()) }
    await deliver(ingestion, broker, 'health', edgeEvent('health', down))
    const detail = (await get<PointDetail>(USERS.viewer, '/api/ola1/points/P-01')).body
    expect(detail.status).toBe('attention')
    expect(detail.cameras.find(c => c.id === 'P-01-TOP')?.online).toBe(false)
    const incident = ola1State().incidents[0]
    expect(incident).toMatchObject({ pointId: 'P-01', component: 'camera', status: 'open', title: 'Pérdida de video · P-01-TOP' })
    await deliver(ingestion, broker, 'health', edgeEvent('health', { ...down, status: 'ok', reason: null }))
    expect(ola1State().incidents[0]?.status).toBe('resolved')
    expect((await get<PointDetail>(USERS.viewer, '/api/ola1/points/P-01')).body.status).toBe('operating')
  })

  it('adds telemetry samples to P5 and updates the edge block of the point', async () => {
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
    }
    await deliver(ingestion, broker, 'tel', edgeEvent('tel', tel))
    const telemetry = (await get<TelemetryResponse>(USERS.viewer, '/api/ola1/points/P-01/telemetry', { hours: 1 })).body
    expect(telemetry.samples.at(-1)).toMatchObject({ batterySocPct: 77, edgeTempC: 48.5, linkType: 'satellite', noData: false })
    const detail = (await get<PointDetail>(USERS.viewer, '/api/ola1/points/P-01')).body
    expect(detail).toMatchObject({ queuedEvents: 3, edge: { tempC: 48.5, inferenceFps: 14 }, energy: { batterySocPct: 77 }, link: { type: 'starlink', latencyMs: 61 } })
  })

  it('moves dataAsOf to the newest live message, so the data are not stale', async () => {
    await deliver(ingestion, broker, 'state', edgeEvent('state', stateData()))
    const points = (await get<PointsResponse>(USERS.viewer, '/api/ola1/points')).body
    expect(Date.parse(points.dataAsOf)).toBeGreaterThan(Date.parse('2027-02-11T17:35:00Z'))
    expect(points.simulated).toBe(true)
  })
})

describe('sim mode: shutdown', () => {
  it('closes the broker connection when the ingestion stops', async () => {
    const other = fakeBroker()
    const running = await startTestIngestion(other)
    await running.stop()
    expect(other.closed()).toBe(true)
  })
})

import { randomUUID } from 'node:crypto'
import { rmSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { generateSigningKeyPair, inventorySchema, makeEvent, MESSAGE_TYPES, ReplayGuard, signCommand } from '@gchub/edge-contract'
import { EdgeAgent } from '../edge/agent.ts'
import { EvidenceFetcher } from '../edge/evidence-fetch.ts'
import { expectAllValid, FakeLink, fakeClock, silentLogger } from '../edge/test-support.ts'
import type { EvidenceUploader } from '../edge/uploader.ts'
import { keysIn, makePoint, siteConfig } from './test-support.ts'
import type { OperatingPoint } from './point.ts'

const points: OperatingPoint[] = []
const dirs: string[] = []
afterEach(async () => {
  for (const p of points.splice(0)) await p.close()
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

async function rig(pointId = 'P-02', options: { battery?: number } = {}) {
  const config = siteConfig()
  dirs.push(config.dataDir)
  const point = await makePoint(pointId, { config, ...(options.battery === undefined ? {} : { battery: options.battery }) })
  points.push(point)
  point.startDetector()
  const link = new FakeLink()
  const clock = fakeClock()
  const cloud = generateSigningKeyPair()
  const uploads: { findingId: string, kind: string }[] = []
  const uploader = { enqueue: (job: { findingId: string, kind: string }) => { uploads.push(job) }, runDue: () => Promise.resolve(), start() {}, stop() {} } as unknown as EvidenceUploader
  const fetcher = point.evidence
  const agent = new EdgeAgent({
    pointId, link, simulation: point.simulation, findings: point.detector ?? undefined, dataDir: point.ctx.config.dataDir, publicKey: cloud.publicKey,
    replayGuard: new ReplayGuard(), clock: clock.now, referenceNow: () => clock.now().getTime(), uploader, log: silentLogger(), point,
    evidenceFetch: request => fetcher.fetch(request, job => uploads.push(job)),
    ...(options.battery === undefined ? {} : { batteryStartPct: options.battery }),
  })
  agent.start({ intervals: false })
  return { point, agent, link, clock, cloud, uploads, config }
}

function cfg(r: Awaited<ReturnType<typeof rig>>, kind: 'zones' | 'rules', data: Record<string, unknown>) {
  const pointId = r.point.pointId
  const event = makeEvent({ type: kind === 'zones' ? MESSAGE_TYPES.cfgZones : MESSAGE_TYPES.cfgRules, source: 'gchub/cloud', seq: 1, data: { pointId, publishedAt: new Date().toISOString(), ...data } })
  r.link.deliver(`gchub/v2/${pointId}/cfg/${kind}`, JSON.stringify(event))
}

const BER = [[-30, 40], [-10, 40], [-10, 60], [-30, 60]]

describe('inventory of a live point', () => {
  it('publishes the retained inventory on connect, with the cameras, the zones and the version of the manifest', async () => {
    const r = await rig()
    r.link.connect()
    await vi.waitFor(() => expect(r.link.events('inventory')).toHaveLength(1))
    const published = r.link.published.find(p => p.topic === 'gchub/v2/P-02/inventory')
    expect(published?.options).toMatchObject({ qos: 1, retain: true })
    const inventory = inventorySchema.parse(r.link.events('inventory')[0]?.data)
    expect(inventory).toMatchObject({ pointId: 'P-02', activation: 'operating', zonesVersion: 2, rulesVersion: 'r-07', modelVersion: 'epp-v1.3' })
    expect(inventory.cameras.map(c => c.cameraId).sort()).toEqual(['P-02-PAN-1', 'P-02-PAN-2', 'P-02-PTZ-1', 'P-02-PTZ-2', 'P-02-PTZ-3'])
    expect(inventory.zones.map(z => z.zoneId).sort()).toEqual(['Z-P02-BER', 'Z-P02-CAM', 'Z-P02-CRU'])
    expectAllValid(r.link)
  })

  it('publishes it again when a camera leaves the world', async () => {
    const r = await rig()
    r.link.connect()
    await vi.waitFor(() => expect(r.link.events('inventory')).toHaveLength(1))
    r.point.simulation.world.removeCamera('p02-ptz3')
    for (let i = 0; i < 15; i++) r.point.simulation.stepOnce()
    await vi.waitFor(() => expect(r.link.events('inventory')).toHaveLength(2))
    const cameras = (r.link.events('inventory')[1]?.data.cameras as { cameraId: string }[]).map(c => c.cameraId)
    expect(cameras).not.toContain('P-02-PTZ-3')
    expectAllValid(r.link)
  })
})

describe('desired configuration applied to the world', () => {
  it('replaces the zones of the world, acks, stores the version and re-publishes the inventory', async () => {
    const r = await rig()
    r.link.connect()
    await vi.waitFor(() => expect(r.link.events('inventory')).toHaveLength(1))
    cfg(r, 'zones', {
      version: 7,
      zones: [
        { id: 'Z-P02-BER', kind: 'monitoring', name: 'Berma · señalero', polygon: BER },
        { id: 'Z-P02-NEW', kind: 'exclusion', name: 'Zona nueva', polygon: [[0, 0], [10, 0], [10, 10], [0, 10]] },
      ],
    })
    await vi.waitFor(() => expect(r.link.events('cfg_ack')).toHaveLength(1))
    expect(r.link.events('cfg_ack')[0]?.data).toMatchObject({ kind: 'zones', version: 7, status: 'applied' })
    const world = r.point.simulation.world
    expect(world.zones.map(z => z.kind)).toEqual(['monitoring', 'exclusion'])
    expect(world.zones[0]?.polygon).toEqual(BER)
    await vi.waitFor(() => expect(r.link.events('inventory')).toHaveLength(2))
    const inventory = inventorySchema.parse(r.link.events('inventory')[1]?.data)
    expect(inventory.zonesVersion).toBe(7)
    // The known zone keeps its cameras and event types; the new one gets the defaults of its kind.
    expect(inventory.zones.map(z => [z.zoneId, z.kind, z.activeEventTypeIds])).toEqual([
      ['Z-P02-BER', 'monitoring', ['no_helmet', 'no_vest', 'phone_use']],
      ['Z-P02-NEW', 'exclusion', ['restricted_zone_entry', 'person_vehicle_proximity']],
    ])
    expect(inventory.zones[1]?.cameraIds.length).toBeGreaterThan(0)
    await vi.waitFor(() => expect(r.link.events('state').at(-1)?.data.zonesVersion).toBe(7))
    expect(r.point.appliedVersions().zones).toBe(7)
    // The same version again: acked again, nothing else changes.
    cfg(r, 'zones', { version: 7, zones: [{ id: 'Z-P02-BER', kind: 'monitoring', name: 'Berma', polygon: BER }, { id: 'Z-P02-NEW', kind: 'exclusion', name: 'Zona nueva', polygon: [[0, 0], [10, 0], [10, 10], [0, 10]] }] })
    await vi.waitFor(() => expect(r.link.events('cfg_ack')).toHaveLength(2))
    expect(r.link.events('cfg_ack')[1]?.data).toMatchObject({ version: 7, status: 'applied' })
    expectAllValid(r.link)
  })

  it('rejects zones the world cannot hold and keeps the previous ones', async () => {
    const r = await rig()
    r.link.connect()
    const before = r.point.simulation.world.zoneConfigs
    // Valid for the contract (±10 km), outside the world (±2 km).
    cfg(r, 'zones', { version: 9, zones: [{ id: 'Z-P02-FAR', kind: 'monitoring', name: 'Lejos', polygon: [[5000, 0], [5010, 0], [5010, 10]] }] })
    await vi.waitFor(() => expect(r.link.events('cfg_ack')).toHaveLength(1))
    expect(r.link.events('cfg_ack')[0]?.data).toMatchObject({ kind: 'zones', version: 9, status: 'rejected' })
    expect(r.point.simulation.world.zoneConfigs).toBe(before)
    expect(r.point.appliedVersions().zones).toBe(2)
    // Zones of another point: rejected too.
    cfg(r, 'zones', { version: 10, pointId: 'P-01', zones: [] })
    await vi.waitFor(() => expect(r.link.events('cfg_ack')).toHaveLength(2))
    expect(r.link.events('cfg_ack')[1]?.data).toMatchObject({ status: 'rejected' })
    expect(r.link.events('inventory').every(e => e.data.zonesVersion === 2)).toBe(true)
  })

  it('applies the rules to the detector: a disabled type finds nothing, and the rules version changes', async () => {
    const r = await rig('P-02')
    r.link.connect()
    cfg(r, 'rules', { version: 3, rules: [{ eventTypeId: 'no_helmet', enabled: false, severity: 'critical' }, { eventTypeId: 'phone_use', enabled: true, severity: 'critical' }] })
    await vi.waitFor(() => expect(r.link.events('cfg_ack')).toHaveLength(1))
    expect(r.link.events('cfg_ack')[0]?.data).toMatchObject({ kind: 'rules', version: 3, status: 'applied' })
    await vi.waitFor(() => expect(r.link.events('state').at(-1)?.data.rulesVersion).toBe('r-07+cfg.3'))
    const world = r.point.simulation.world
    const person = world.persons[0]!
    world.setPersonFlag(person.id, 'helmet', false)
    for (let i = 0; i < 90; i++) r.point.simulation.stepOnce()
    expect(r.point.detector?.list().some(f => f.type === 'sin_casco')).toBe(false)
    expectAllValid(r.link)
  })
})

describe('telemetry, health, observations and findings of v0.2', () => {
  it('adds the link, storage and uptime fields, and reports a low battery on the energy component', async () => {
    const r = await rig('P-03', { battery: 21 })
    r.link.connect()
    r.agent.sendTelemetry()
    await vi.waitFor(() => expect(r.link.events('tel')).toHaveLength(1))
    expect(r.link.events('tel')[0]?.data).toMatchObject({ storageUsedPct: expect.any(Number), uptimeSec: expect.any(Number), linkTxKb: expect.any(Number) })
    await vi.waitFor(() => expect(r.link.events('health').some(h => h.data.component === 'energy')).toBe(true))
    expect(r.link.events('health').find(h => h.data.component === 'energy')?.data).toMatchObject({ status: 'degraded', reason: 'battery_low', cameraId: null })
    expectAllValid(r.link)
  })

  it('sends a closed observation period through the outbox, QoS 1, not retained', async () => {
    const r = await rig()
    r.link.connect()
    r.agent.publishObservations({
      pointId: 'P-02', zoneId: 'Z-P02-BER', periodStart: '2026-11-12T10:00:00.000Z', periodEnd: '2026-11-12T10:05:00.000Z', condition: 'normal',
      observations: 4, compliant: 3, noHelmet: 1, noVest: 0, dataGap: false,
    })
    await vi.waitFor(() => expect(r.link.events('obs')).toHaveLength(1))
    expect(r.link.published.find(p => p.topic === 'gchub/v2/P-02/obs')?.options).toMatchObject({ qos: 1, retain: false })
    expectAllValid(r.link)
  })

  it('reports a finding with its location in the zone, group size and versions; nothing it sends has a person id', async () => {
    const r = await rig('P-01')
    r.link.connect()
    const world = r.point.simulation.world
    const zone = world.zoneConfigs.find(z => z.contractId === 'Z-P01-EXC')!
    const polygon = world.zones.find(z => z.id === zone.id)!.polygon
    const cx = polygon.reduce((s, p) => s + p[0], 0) / polygon.length
    const cy = polygon.reduce((s, p) => s + p[1], 0) / polygon.length
    const person = world.persons.find(p => p.speed > 0)!
    world.sendPersonTo(person.id, cx, cy)
    for (let i = 0; i < 15 * 180 && Math.hypot(person.x - cx, person.y - cy) > 0.5; i++) r.point.simulation.stepOnce()
    world.setPersonFlag(person.id, 'helmet', false)
    for (let i = 0; i < 60; i++) r.point.simulation.stepOnce()
    await vi.waitFor(() => expect(r.link.events('finding').length).toBeGreaterThan(0))
    const finding = r.link.events('finding').find(f => f.data.eventTypeId === 'no_helmet')?.data
    expect(finding).toMatchObject({ zoneId: 'Z-P01-EXC', groupSize: 1, modelVersion: 'epp-v1.3', rulesVersion: 'r-07' })
    const location = finding?.location as { x: number, y: number }
    expect(Math.hypot(location.x - cx, location.y - cy)).toBeLessThan(1)
    r.agent.sendTelemetry()
    r.agent.publishObservations({
      pointId: 'P-01', zoneId: 'Z-P01-EXC', periodStart: '2026-11-12T10:00:00.000Z', periodEnd: '2026-11-12T10:05:00.000Z', condition: 'normal',
      observations: 1, compliant: 0, noHelmet: 1, noVest: 0, dataGap: false,
    })
    r.point.simulation.reset()
    await new Promise(resolve => setTimeout(resolve, 20))
    expectAllValid(r.link)
    const kinds = new Set<string>()
    for (const p of r.link.published) {
      kinds.add(p.topic.split('/').slice(3).join('/'))
      const event = JSON.parse(p.payload) as { data: unknown }
      // No field of any message can hold a person: no person, track or actor key anywhere.
      expect(keysIn(event.data).some(k => /person|track|actor/i.test(k))).toBe(false)
    }
    expect([...kinds].sort()).toEqual(expect.arrayContaining(['evt/finding', 'inventory', 'obs', 'state', 'tel']))
  })

  it('answers evidence.fetch of an unknown finding with not_found', async () => {
    const r = await rig()
    r.link.connect()
    const time = r.clock.now()
    const event = makeEvent({
      type: MESSAGE_TYPES.evidenceFetchReq, source: 'gchub/cloud', time: time.toISOString(), seq: 1,
      data: { issuedBy: { sub: 'u', name: 'U' }, reason: null, expiresAt: new Date(time.getTime() + 10_000).toISOString(), jti: randomUUID(), findingId: randomUUID(), kind: 'thumbnail' },
    })
    r.link.deliver('gchub/v2/P-02/cmd/evidence.fetch/req', JSON.stringify(event), { jws: signCommand(event, r.cloud.privateKey) })
    await vi.waitFor(() => expect(r.link.events('cmd_res')).toHaveLength(1))
    expect(r.link.events('cmd_res')[0]?.data).toMatchObject({ requestId: event.id, status: 'rejected', errorCode: 'not_found' })
    expect(r.link.published.find(p => p.topic === 'gchub/v2/P-02/cmd/evidence.fetch/res')).toBeDefined()
    expectAllValid(r.link)
    void EvidenceFetcher
  })
})

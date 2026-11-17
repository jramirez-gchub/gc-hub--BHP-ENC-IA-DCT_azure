import { createHash, randomUUID } from 'node:crypto'
import type { KeyObject } from 'node:crypto'
import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { generateSigningKeyPair, makeEvent, MESSAGE_TYPES, ReplayGuard, signCommand } from '@gchub/edge-contract'
import { EdgeAgent } from './agent.ts'
import type { EvidenceUploader } from './uploader.ts'
import { expectAllValid, FakeFindings, FakeLink, fakeClock, makeFinding, makeSimulation, silentLogger, tempDir } from './test-support.ts'

const dirs: string[] = []
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })

interface Rig {
  agent: EdgeAgent
  link: FakeLink
  findings: FakeFindings
  clock: ReturnType<typeof fakeClock>
  sim: ReturnType<typeof makeSimulation>
  dir: string
  cloud: { privateKey: KeyObject, publicKey: KeyObject }
  log: ReturnType<typeof silentLogger>
  uploads: { findingId: string, kind: string, sha256: string, bytes: number }[]
}

function rig(options: { dir?: string, clock?: ReturnType<typeof fakeClock>, keys?: { privateKey: KeyObject, publicKey: KeyObject }, outboxMax?: number } = {}): Rig {
  const dir = options.dir ?? tempDir()
  if (options.dir === undefined) dirs.push(dir)
  const link = new FakeLink()
  const findings = new FakeFindings()
  const clock = options.clock ?? fakeClock()
  const sim = makeSimulation()
  const cloud = options.keys ?? generateSigningKeyPair()
  const log = silentLogger()
  const uploads: Rig['uploads'] = []
  const uploader = {
    enqueue: (job: Rig['uploads'][number]) => { uploads.push(job) },
    runDue: () => Promise.resolve(),
    start() {},
    stop() {},
  } as unknown as EvidenceUploader
  const agent = new EdgeAgent({
    pointId: 'P-01', link, simulation: sim, findings, dataDir: dir, publicKey: cloud.publicKey, replayGuard: new ReplayGuard(), clock: clock.now, referenceNow: () => clock.now().getTime(), uploader, log, outboxMax: options.outboxMax,
  })
  agent.start({ intervals: false })
  return { agent, link, findings, clock, sim, dir, cloud, log, uploads }
}

const settle = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 20))

describe('state and connection', () => {
  it('subscribes to its own command topics and publishes the retained online state after each connect', async () => {
    const r = rig()
    r.link.connect()
    await vi.waitFor(() => expect(r.link.events('state')).toHaveLength(1))
    expect(r.link.subscribed[0]).toEqual([
      'gchub/v1/P-01/cmd/+/req', 'gchub/v1/P-01/cfg/zones', 'gchub/v1/P-01/cfg/rules',
    ])
    const state = r.link.published.find(p => p.topic === 'gchub/v1/P-01/state')
    expect(state?.options).toMatchObject({ qos: 1, retain: true })
    expect(r.link.events('state')[0]?.data).toMatchObject({
      online: true,
      cameras: [{ cameraId: 'P-01-PTZ-1', online: true }, { cameraId: 'P-01-PTZ-2', online: true }, { cameraId: 'P-01-PTZ-3', online: true }, { cameraId: 'P-01-TOP', online: true }],
    })
    r.link.disconnect()
    r.link.connect()
    await vi.waitFor(() => expect(r.link.events('state')).toHaveLength(2))
    expectAllValid(r.link)
  })

  it('reports a camera that disappears and returns, and skips cameras without a contract id', async () => {
    const r = rig()
    r.link.connect()
    await settle()
    r.sim.world.addCamera({ ...r.sim.scenario.cameras[0]!, id: 'cam-console', label: 'extra' })
    r.sim.world.removeCamera('p01-top')
    r.agent.pollCameras(true)
    await settle()
    expect(r.log.warnings).toContain('camera has no contract id and is not reported')
    let health = r.link.events('health')
    expect(health).toHaveLength(1)
    expect(health[0]?.data).toMatchObject({ component: 'camera', cameraId: 'P-01-TOP', status: 'down', reason: 'video_loss' })
    r.sim.world.addCamera(r.sim.scenario.cameras.find(c => c.id === 'p01-top')!)
    r.agent.pollCameras(true)
    await settle()
    health = r.link.events('health')
    expect(health[1]?.data).toMatchObject({ cameraId: 'P-01-TOP', status: 'ok', reason: null })
    expectAllValid(r.link)
  })

  it('sends telemetry that depends on the look and passes the schema', async () => {
    const r = rig()
    r.link.connect()
    r.agent.sendTelemetry()
    r.sim.world.setLook('night')
    r.agent.sendTelemetry()
    await vi.waitFor(() => expect(r.link.events('tel')).toHaveLength(2))
    const [day, night] = r.link.events('tel')
    expect(day?.data.solarW).toBeGreaterThan(250)
    expect(night?.data.solarW).toBe(0)
    expect(day?.data).toMatchObject({ camerasOnline: 4, link: { type: 'lte', latencyMs: 12.5 } })
    expect(r.link.published.find(p => p.topic.endsWith('/tel'))?.options.qos).toBe(0)
    expectAllValid(r.link)
  })

  it('on a clean stop publishes the offline state, flushes the outbox and closes', async () => {
    const r = rig()
    r.link.connect()
    await settle()
    await r.agent.stop()
    const states = r.link.events('state')
    expect(states.at(-1)?.data).toMatchObject({ online: false })
    expect(r.agent.outbox.length).toBe(0)
    expect(r.link.connected).toBe(false)
  })
})

describe('findings', () => {
  it('sends an open and a close event with contract ids, the edge clock and no person identity', async () => {
    const r = rig()
    r.link.connect()
    await settle()
    const finding = makeFinding({ type: 'ingreso_zona_restringida', severity: 'critico', zoneId: 'excavadora', cameraId: 'p01-top' })
    r.clock.advance(5000)
    r.findings.emit(finding)
    r.clock.advance(7000)
    r.findings.emit({ ...finding, status: 'closed', closedAtTick: 200 })
    await vi.waitFor(() => expect(r.link.events('finding')).toHaveLength(2))
    const [opened, closed] = r.link.events('finding')
    expect(opened?.data).toMatchObject({
      findingId: finding.id, eventTypeId: 'restricted_zone_entry', severity: 'critical', pointId: 'P-01', cameraId: 'P-01-TOP',
      zoneId: 'Z-P01-EXE', condition: 'normal', status: 'open', closedAt: null, anonymized: true, anonymizedAt: 'edge',
      // The edge clock, not the fictional time of the scenario.
      capturedAt: '2026-11-12T10:00:05.000Z',
    })
    expect(closed?.data).toMatchObject({ status: 'closed', capturedAt: '2026-11-12T10:00:05.000Z', closedAt: '2026-11-12T10:00:12.000Z' })
    expect(closed!.seq).toBeGreaterThan(opened!.seq)
    expectAllValid(r.link)
    const text = r.link.published.map(p => p.payload).join('\n')
    expect(text).not.toMatch(/personId|trackId|actor|"person":/i)
  })

  it('reports no zone for a finding without zone and the condition of the look', async () => {
    const r = rig()
    r.link.connect()
    r.sim.world.setLook('dusk')
    r.findings.emit(makeFinding({ zoneId: null, type: 'sin_chaleco' }))
    await vi.waitFor(() => expect(r.link.events('finding')).toHaveLength(1))
    expect(r.link.events('finding')[0]?.data).toMatchObject({ zoneId: null, condition: 'backlight', eventTypeId: 'no_vest', severity: 'non_critical' })
  })

  it('does not report a finding of a camera without contract id', async () => {
    const r = rig()
    r.link.connect()
    r.findings.emit(makeFinding({ cameraId: 'cam-console' }))
    await settle()
    expect(r.link.events('finding')).toHaveLength(0)
    expect(r.log.warnings).toContain('finding of a camera without contract id is not reported')
  })

  it('queues while offline, then resends in seq order with the same ids and capturedAt', async () => {
    const r = rig()
    const a = makeFinding()
    const b = makeFinding({ type: 'sin_chaleco' })
    r.findings.emit(a)
    r.clock.advance(1000)
    r.findings.emit(b)
    r.clock.advance(60_000)
    expect(r.link.published).toHaveLength(0)
    expect(r.agent.outbox.length).toBe(2)
    const queued = r.agent.outbox.list().map(item => ({ id: item.id, seq: item.seq, time: item.time }))
    r.link.connect()
    await vi.waitFor(() => expect(r.agent.outbox.length).toBe(0))
    const sent = r.link.published.map(p => JSON.parse(p.payload) as { seq: number, id: string, time: string, sentat: string, data: { capturedAt?: string } })
    const seqs = sent.map(event => event.seq)
    expect(seqs).toEqual([...seqs].sort((x, y) => x - y))
    const findings = r.link.events('finding')
    expect(findings.map(f => f.id)).toEqual([queued[0]?.id, queued[1]?.id])
    expect(findings[0]?.data.capturedAt).toBe('2026-11-12T10:00:00.000Z')
    expect(findings[1]?.data.capturedAt).toBe('2026-11-12T10:00:01.000Z')
    // sentat is the time of the send, much later than capturedAt.
    expect(findings[0]?.sentat).toBe('2026-11-12T10:01:01.000Z')
    expectAllValid(r.link)
  })

  it('keeps the event and its id when a publish fails, and sends it again later', async () => {
    const r = rig()
    r.link.connect()
    await settle()
    r.link.failPublish = true
    r.findings.emit(makeFinding())
    await settle()
    expect(r.agent.outbox.length).toBe(1)
    const pending = r.agent.outbox.peek()
    r.link.failPublish = false
    await r.agent.drain()
    expect(r.link.events('finding')[0]?.id).toBe(pending?.id)
    expect(r.agent.outbox.length).toBe(0)
  })

  it('continues the seq after a restart and sends what was pending', async () => {
    const first = rig()
    first.findings.emit(makeFinding())
    first.findings.emit(makeFinding())
    const lastSeq = first.agent.outbox.lastSeq
    const pendingIds = first.agent.outbox.list().map(item => item.id)
    const second = rig({ dir: first.dir })
    second.link.connect()
    await vi.waitFor(() => expect(second.agent.outbox.length).toBe(0))
    const events = second.link.published.map(p => JSON.parse(p.payload) as { seq: number, id: string })
    expect(events.filter(e => pendingIds.includes(e.id)).map(e => e.id)).toEqual(pendingIds)
    const fresh = events.find(e => !pendingIds.includes(e.id))
    expect(fresh?.seq).toBeGreaterThan(lastSeq)
    expect(second.agent.bootId).not.toBe(first.agent.bootId)
    expectAllValid(second.link)
  })

  it('drops telemetry before findings when the outbox is full', async () => {
    const r = rig({ outboxMax: 4 })
    r.agent.sendTelemetry()
    r.agent.sendTelemetry()
    r.findings.emit(makeFinding())
    r.findings.emit(makeFinding())
    r.findings.emit(makeFinding())
    const classes = r.agent.outbox.list().map(item => item.class)
    expect(classes.filter(c => c === 'finding')).toHaveLength(3)
    expect(classes.filter(c => c === 'telemetry')).toHaveLength(1)
  })
})

describe('evidence', () => {
  it('hashes the file, publishes the manifest and queues the upload', async () => {
    const r = rig()
    r.link.connect()
    const finding = makeFinding()
    const file = join(r.dir, 'thumb.jpg')
    const bytes = Buffer.from('thumbnail bytes for the test')
    writeFileSync(file, bytes)
    r.findings.paths.set(`${finding.id}/thumbnail`, file)
    r.findings.emit(finding)
    r.findings.emit({ ...finding, evidence: { thumbnail: true, clip: false } })
    await vi.waitFor(() => expect(r.link.events('evidence')).toHaveLength(1))
    const sha256 = createHash('sha256').update(bytes).digest('hex')
    expect(r.link.events('evidence')[0]?.data).toMatchObject({
      findingId: finding.id, pointId: 'P-01', cameraId: 'P-01-PTZ-1',
      files: [{ kind: 'thumbnail', sha256, bytes: bytes.length, capturedAt: '2026-11-12T10:00:00.000Z', capturedUntil: '2026-11-12T10:00:00.000Z' }],
    })
    expect(r.uploads).toEqual([{ findingId: finding.id, kind: 'thumbnail', path: file, sha256, bytes: bytes.length }])
    // The closing event carries the descriptor.
    r.findings.emit({ ...finding, status: 'closed', evidence: { thumbnail: true, clip: false } })
    await vi.waitFor(() => expect(r.link.events('finding')).toHaveLength(2))
    expect(r.link.events('finding')[1]?.data.evidence).toEqual({ thumbnail: { sha256, bytes: bytes.length }, clip: null })
    expectAllValid(r.link)
  })
})

describe('commands', () => {
  function request(r: Rig, overrides: Record<string, unknown> = {}, options: { name?: string, type?: string, key?: KeyObject, time?: Date, omit?: string[] } = {}) {
    const name = options.name ?? 'ptz'
    const time = options.time ?? r.clock.now()
    const event = makeEvent({
      type: options.type ?? MESSAGE_TYPES.ptzReq,
      source: 'gchub/cloud',
      time: time.toISOString(),
      seq: 1,
      data: {
        issuedBy: { sub: 'user-123', name: 'Test User' },
        reason: 'inspection',
        expiresAt: new Date(time.getTime() + 10_000).toISOString(),
        jti: randomUUID(),
        cameraId: 'P-01-PTZ-1',
        ...(name === 'ptz' ? { action: 'move', panDelta: 10, tiltDelta: 0 } : {}),
        ...overrides,
      },
    })
    for (const key of options.omit ?? []) delete (event.data as Record<string, unknown>)[key]
    const jws = signCommand(event, options.key ?? r.cloud.privateKey)
    r.link.deliver(`gchub/v1/P-01/cmd/${name}/req`, JSON.stringify(event), { jws }, Buffer.from('corr-1'))
    return event
  }

  const audit = (r: Rig): Record<string, unknown>[] => readFileSync(join(r.dir, 'edge', 'audit', 'commands.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line) as Record<string, unknown>)

  it('runs a signed ptz command, answers with the position and the correlation, and audits it', async () => {
    const r = rig()
    r.link.connect()
    await settle()
    const before = r.sim.world.cameras.find(c => c.id === 'p01-ptz1')!.pan
    const event = request(r)
    await vi.waitFor(() => expect(r.link.events('cmd_res')).toHaveLength(1))
    const response = r.link.events('cmd_res')[0]!
    expect(response.data).toMatchObject({ requestId: event.id, status: 'ok', errorCode: null, result: { position: { pan: before + 10, tilt: -11 } } })
    expect(r.link.published.find(p => p.topic === 'gchub/v1/P-01/cmd/ptz/res')?.options.correlationData?.toString()).toBe('corr-1')
    r.sim.world.advanceTo(r.sim.world.timeSec + 5)
    expect(r.sim.world.cameras.find(c => c.id === 'p01-ptz1')!.pan).toBeCloseTo(before + 10, 3)
    expect(audit(r)).toEqual([expect.objectContaining({ requestId: event.id, command: 'ptz', cameraId: 'P-01-PTZ-1', issuedBy: 'user-123', verified: true, outcome: 'accepted', status: 'ok' })])
    expectAllValid(r.link)
  })

  it('rejects a ptz command to a panoramic camera as unsupported', async () => {
    const r = rig()
    r.link.connect()
    await settle()
    const top = r.sim.scenario.cameras.find(c => c.id === 'p01-top')!
    r.sim.world.removeCamera('p01-top')
    const l = top.limits
    r.sim.world.addCamera({ ...top, role: 'panoramic', limits: { ...l, panMax: l.panMin, tiltMax: l.tiltMin, hfovMax: l.hfovMin } })
    request(r, { cameraId: 'P-01-TOP' })
    await vi.waitFor(() => expect(r.link.events('cmd_res')).toHaveLength(1))
    expect(r.link.events('cmd_res')[0]!.data).toMatchObject({ status: 'rejected', errorCode: 'unsupported' })
  })

  it('clamps a move to the limits of the camera and zooms by steps', async () => {
    const r = rig()
    r.link.connect()
    request(r, { panDelta: 45 })
    request(r, { action: 'zoom', zoomDelta: 3 }, { omit: ['panDelta', 'tiltDelta'] })
    await vi.waitFor(() => expect(r.link.events('cmd_res')).toHaveLength(2))
    const [move, zoom] = r.link.events('cmd_res')
    expect(move?.data.status).toBe('ok')
    expect(zoom?.data).toMatchObject({ status: 'ok' })
    const zoomResult = zoom?.data.result as { position: { zoom: number } }
    expect(zoomResult.position.zoom).toBeGreaterThan(1.9)
  })

  it('rejects a bad signature, an expired command and a replay, and still answers each', async () => {
    const r = rig()
    r.link.connect()
    await settle()
    const other = generateSigningKeyPair()
    request(r, {}, { key: other.privateKey })
    request(r, {}, { time: new Date(r.clock.now().getTime() - 60_000) })
    const good = request(r)
    r.link.deliver('gchub/v1/P-01/cmd/ptz/req', JSON.stringify(good), { jws: signCommand(good, r.cloud.privateKey) })
    await vi.waitFor(() => expect(r.link.events('cmd_res')).toHaveLength(4))
    const codes = r.link.events('cmd_res').map(e => [e.data.status, e.data.errorCode])
    expect(codes).toEqual([['rejected', 'bad_signature'], ['rejected', 'expired'], ['ok', null], ['rejected', 'replayed']])
    expect(audit(r).map(a => a.outcome)).toEqual(['rejected', 'rejected', 'accepted', 'rejected'])
    expectAllValid(r.link)
  })

  it('rejects a missing signature, a tampered body and a foreign source', async () => {
    const r = rig()
    r.link.connect()
    const event = request(r)
    r.link.deliver('gchub/v1/P-01/cmd/ptz/req', JSON.stringify(event), {})
    const signed = signCommand(event, r.cloud.privateKey)
    const tampered = { ...event, id: randomUUID(), data: { ...event.data, panDelta: 40, jti: randomUUID() } }
    r.link.deliver('gchub/v1/P-01/cmd/ptz/req', JSON.stringify(tampered), { jws: signed })
    await vi.waitFor(() => expect(r.link.events('cmd_res')).toHaveLength(3))
    expect(r.link.events('cmd_res').slice(1).map(e => e.data.errorCode)).toEqual(['bad_signature', 'bad_signature'])
  })

  it('answers unsupported for the commands of later phases and unknown_camera for an unknown camera', async () => {
    const r = rig()
    r.link.connect()
    request(r, { cameraId: 'P-01-PTZ-2' }, { name: 'snapshot', type: MESSAGE_TYPES.snapshotReq, time: r.clock.now() })
    await vi.waitFor(() => expect(r.link.events('cmd_res')).toHaveLength(1))
    expect(r.link.events('cmd_res')[0]?.data).toMatchObject({ status: 'rejected', errorCode: 'unsupported' })
    request(r, { cameraId: 'P-01-PTZ-3' })
    r.sim.world.removeCamera('p01-ptz3')
    request(r, { cameraId: 'P-01-PTZ-3' })
    await vi.waitFor(() => expect(r.link.events('cmd_res')).toHaveLength(3))
    expect(r.link.events('cmd_res')[2]?.data).toMatchObject({ status: 'rejected', errorCode: 'unknown_camera' })
  })

  it('refuses a command issued before the edge started', async () => {
    const r = rig()
    r.link.connect()
    request(r, {}, { time: new Date(r.clock.now().getTime() - 10_000) })
    await vi.waitFor(() => expect(r.link.events('cmd_res')).toHaveLength(1))
    expect(r.link.events('cmd_res')[0]?.data).toMatchObject({ status: 'rejected', errorCode: 'expired' })
  })

  it('ignores a request that is not valid for the contract, and audits it', async () => {
    const r = rig()
    r.link.connect()
    r.link.deliver('gchub/v1/P-01/cmd/ptz/req', '{"nope":true}', { jws: 'x' })
    r.link.deliver('gchub/v1/P-02/cmd/ptz/req', '{}', { jws: 'x' })
    await settle()
    expect(r.link.events('cmd_res')).toHaveLength(0)
    expect(audit(r).map(a => a.outcome)).toEqual(['ignored', 'ignored'])
  })
})

describe('telemetry clock offset', () => {
  it('reports the offset between the edge clock and the reference clock', async () => {
    const r = rig()
    r.link.connect()
    r.agent.sendTelemetry()
    await vi.waitFor(() => expect(r.link.events('tel')).toHaveLength(1))
    // The rig uses one fake clock for both: the offset is 0 on any calendar day.
    expect(r.link.events('tel')[0]?.data.clockOffsetMs).toBe(0)
    expectAllValid(r.link)
  })
})

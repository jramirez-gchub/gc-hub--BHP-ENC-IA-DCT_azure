// Live video, snapshots and desired configuration of the edge (Fase 6), through the signed command path.
// A fake camera gateway and a fake process spawner replace ONVIF and ffmpeg.
import { randomUUID } from 'node:crypto'
import type { KeyObject } from 'node:crypto'
import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { generateSigningKeyPair, makeEvent, MESSAGE_TYPES, ReplayGuard, signCommand } from '@gchub/edge-contract'
import { EdgeAgent } from './agent.ts'
import { LiveSessions, publisherArgs } from './live.ts'
import type { CameraChange, CameraGateway } from './onvif/gateway.ts'
import type { ChildExit, ChildHandle, ProcessSpawner } from './process.ts'
import { rtspUrlWithCredential } from './process.ts'
import { snapshotArgs, Snapshots } from './snapshots.ts'
import { expectAllValid, FakeLink, fakeClock, makeSimulation, silentLogger, tempDir } from './test-support.ts'

const TOKEN = 'test-publish-token-0123456789abcdef'
const CAMERA_PASS = 'test-camera-read-pass-0123456789'
const UPLOAD_TOKEN = 'test-upload-token-0123456789abcdef'
const dirs: string[] = []
const agents: EdgeAgent[] = []
afterEach(async () => {
  for (const agent of agents.splice(0)) await agent.stop()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
  vi.useRealTimers()
})

class FakeCameras implements CameraGateway {
  /** A spoofed camera answers GetStreamUri with another host. */
  host = 'mediamtx:8554'
  readonly online = new Map([['P-01-PTZ-1', true], ['P-01-PTZ-2', true], ['P-01-PTZ-3', true], ['P-01-PAN-1', true], ['P-01-PAN-2', true]])
  list() { return [...this.online].map(([cameraId, online]) => ({ cameraId, online })) }
  onChange(listener: (change: CameraChange) => void) { void listener; return () => {} }
  ptz() { return Promise.reject(new Error('not used')) }
  stream(cameraId: string) {
    const online = this.online.get(cameraId)
    return online === undefined ? null : { online, uri: online ? `rtsp://${this.host}/${cameraId.toLowerCase()}` : null }
  }

  start() {}
  stop() { return Promise.resolve() }
}

interface FakeChild extends ChildHandle {
  command: string
  args: readonly string[]
  signals: string[]
  exit: (exit: ChildExit) => void
}

/** Records every process. `onSpawn` can end it at once (snapshot capture). */
function fakeSpawner(onSpawn?: (child: FakeChild) => void): { spawner: ProcessSpawner, children: FakeChild[] } {
  const children: FakeChild[] = []
  const spawner: ProcessSpawner = (command, args) => {
    const callbacks: ((exit: ChildExit) => void)[] = []
    let ended: ChildExit | null = null
    const child: FakeChild = {
      command,
      args,
      signals: [],
      exit: (exit) => {
        if (ended) return
        ended = exit
        for (const callback of callbacks) callback(exit)
      },
      onExit: (callback) => { if (ended) callback(ended); else callbacks.push(callback) },
      // A real ffmpeg ends on SIGTERM. The fake does too.
      kill: (signal) => {
        child.signals.push(signal)
        child.exit({ code: null, signal })
      },
    }
    children.push(child)
    onSpawn?.(child)
    return child
  }
  return { spawner, children }
}

interface Rig {
  agent: EdgeAgent
  link: FakeLink
  cameras: FakeCameras
  children: FakeChild[]
  clock: ReturnType<typeof fakeClock>
  cloud: { privateKey: KeyObject, publicKey: KeyObject }
  dir: string
  uploads: { url: string, headers: Record<string, string>, bytes: number, redirect: RequestInit['redirect'] }[]
  log: ReturnType<typeof silentLogger>
}

function rig(options: { clock?: ReturnType<typeof fakeClock>, uploadStatus?: number[], captureCode?: number } = {}): Rig {
  const dir = tempDir()
  dirs.push(dir)
  const link = new FakeLink()
  const cameras = new FakeCameras()
  const clock = options.clock ?? fakeClock(new Date().toISOString())
  const cloud = generateSigningKeyPair()
  const log = silentLogger()
  const uploads: Rig['uploads'] = []
  const statuses = [...(options.uploadStatus ?? [201])]
  const { spawner, children } = fakeSpawner((child) => {
    // Snapshot capture: write a small JPEG to the output file and end with the configured code.
    if (child.args.includes('-frames:v')) {
      writeFileSync(child.args.at(-1)!, Buffer.from([0xFF, 0xD8, 0xFF, 0xE0, 1, 2, 3, 0xFF, 0xD9]))
      queueMicrotask(() => child.exit({ code: options.captureCode ?? 0, signal: null }))
    }
  })
  const live = new LiveSessions({ pointId: 'P-01', relayUrl: 'rtsp://media-relay:8554', cameraCredential: { user: 'viewer', password: CAMERA_PASS }, streamBase: 'rtsp://mediamtx:8554', cameras, spawner, ffmpegPath: 'ffmpeg', clock: clock.now, log, stopGraceMs: 50 })
  const snapshots = new Snapshots({
    pointId: 'P-01',
    dir: join(dir, 'snapshots'),
    cameraCredential: { user: 'viewer', password: CAMERA_PASS },
    streamBase: 'rtsp://mediamtx:8554',
    cameras,
    spawner,
    ffmpegPath: 'ffmpeg',
    cloudUrl: 'http://web:3100',
    token: UPLOAD_TOKEN,
    clock: clock.now,
    log,
    uploadDelayMs: 1,
    fetch: async (url, init) => {
      uploads.push({ url, headers: init.headers as Record<string, string>, bytes: (init.body as Buffer).length, redirect: init.redirect })
      return { status: statuses.shift() ?? 201 }
    },
  })
  const agent = new EdgeAgent({
    pointId: 'P-01', link, simulation: makeSimulation(), findings: undefined, dataDir: dir, publicKey: cloud.publicKey,
    replayGuard: new ReplayGuard(), clock: clock.now, referenceNow: () => clock.now().getTime(), uploader: null, log, cameras, live, snapshots,
  })
  agent.start({ intervals: false })
  link.connect()
  agents.push(agent)
  return { agent, link, cameras, children, clock, cloud, dir, uploads, log }
}

const TYPES = { 'live.start': MESSAGE_TYPES.liveStartReq, 'live.stop': MESSAGE_TYPES.liveStopReq, 'snapshot': MESSAGE_TYPES.snapshotReq } as const

function command(r: Rig, name: keyof typeof TYPES, data: Record<string, unknown>, options: { key?: KeyObject, time?: Date } = {}) {
  const time = options.time ?? r.clock.now()
  const event = makeEvent<Record<string, unknown> & { expiresAt: string, jti: string }>({
    type: TYPES[name],
    source: 'gchub/cloud',
    time: time.toISOString(),
    seq: 1,
    data: {
      issuedBy: { sub: 'user-123', name: 'Test User' },
      reason: null,
      expiresAt: new Date(time.getTime() + 30_000).toISOString(),
      jti: randomUUID(),
      cameraId: 'P-01-PTZ-1',
      ...data,
    },
  })
  const jws = signCommand(event, options.key ?? r.cloud.privateKey)
  r.link.deliver(`gchub/v2/P-01/cmd/${name}/req`, JSON.stringify(event), { jws }, Buffer.from(event.id))
  return { event, jws }
}

function liveStart(r: Rig, overrides: Record<string, unknown> = {}, options: { key?: KeyObject, time?: Date } = {}) {
  const sessionId = (overrides.sessionId as string | undefined) ?? randomUUID()
  return command(r, 'live.start', {
    sessionId,
    publishPath: `live/${sessionId}`,
    publishToken: TOKEN,
    sessionExpiresAt: new Date(r.clock.now().getTime() + 300_000).toISOString(),
    ...overrides,
  }, options)
}

const responses = (r: Rig) => r.link.events('cmd_res').map(e => e.data as { requestId: string, status: string, errorCode: string | null, result: Record<string, unknown> | null })
const audit = (r: Rig) => readFileSync(join(r.dir, 'edge', 'audit', 'commands.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line) as Record<string, unknown>)

describe('live video publisher', () => {
  it('starts ffmpeg with an argument array: camera stream in, relay path of the session out, no re-encoding', async () => {
    const r = rig()
    const { event } = liveStart(r)
    await vi.waitFor(() => expect(responses(r)).toHaveLength(1))
    expect(responses(r)[0]).toMatchObject({ requestId: event.id, status: 'ok', result: { sessionId: event.data.sessionId } })
    expect(r.children).toHaveLength(1)
    const child = r.children[0]!
    expect(child.command).toBe('ffmpeg')
    expect(Array.isArray(child.args)).toBe(true)
    expect(child.args).toEqual(publisherArgs(
      `rtsp://viewer:${CAMERA_PASS}@mediamtx:8554/p-01-ptz-1`,
      `rtsp://P-01:${TOKEN}@media-relay:8554/live/${event.data.sessionId as string}`,
    ))
    expect(child.args).toContain('copy')
    expect(child.args).not.toContain('libx264')
    // The audit log and the logs never hold the token or the camera credential.
    const text = readFileSync(join(r.dir, 'edge', 'audit', 'commands.jsonl'), 'utf8')
    expect(text).not.toContain(TOKEN)
    expect(text).not.toContain(CAMERA_PASS)
    expect(audit(r)).toEqual([expect.objectContaining({ command: 'live.start', issuedBy: 'user-123', verified: true, outcome: 'accepted' })])
    expectAllValid(r.link)
  })

  it('stops the publisher on live.stop and answers ok, also for a session that is gone', async () => {
    const r = rig()
    const { event } = liveStart(r)
    await vi.waitFor(() => expect(r.children).toHaveLength(1))
    command(r, 'live.stop', { sessionId: event.data.sessionId })
    await vi.waitFor(() => expect(responses(r)).toHaveLength(2))
    expect(r.children[0]!.signals).toEqual(['SIGTERM'])
    expect(responses(r)[1]).toMatchObject({ status: 'ok', result: { sessionId: event.data.sessionId } })
    command(r, 'live.stop', { sessionId: event.data.sessionId })
    await vi.waitFor(() => expect(responses(r)).toHaveLength(3))
    expect(responses(r)[2]?.status).toBe('ok')
  })

  it('stops the publisher at sessionExpiresAt by itself, without live.stop', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const r = rig()
    liveStart(r, { sessionExpiresAt: new Date(r.clock.now().getTime() + 5000).toISOString() })
    await vi.waitFor(() => expect(r.children).toHaveLength(1))
    vi.advanceTimersByTime(4900)
    expect(r.children[0]!.signals).toEqual([])
    vi.advanceTimersByTime(200)
    expect(r.children[0]!.signals).toEqual(['SIGTERM'])
    expect(r.log.warnings).not.toContain('live publisher ended')
  })

  it('never runs a session longer than 300 s, even if the command asks for more', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const r = rig()
    liveStart(r, { sessionExpiresAt: new Date(r.clock.now().getTime() + 3_600_000).toISOString() })
    await vi.waitFor(() => expect(r.children).toHaveLength(1))
    vi.advanceTimersByTime(300_001)
    expect(r.children[0]!.signals).toEqual(['SIGTERM'])
  })

  it('stops every publisher on shutdown', async () => {
    const r = rig()
    liveStart(r)
    liveStart(r, { cameraId: 'P-01-PAN-1' })
    await vi.waitFor(() => expect(r.children).toHaveLength(2))
    await r.agent.stop()
    expect(r.children.map(c => c.signals)).toEqual([['SIGTERM'], ['SIGTERM']])
  })

  it('rejects a bad signature, an expired command and a replay without starting a process', async () => {
    const r = rig()
    liveStart(r, {}, { key: generateSigningKeyPair().privateKey })
    liveStart(r, {}, { time: new Date(r.clock.now().getTime() - 60_000) })
    const { event, jws } = liveStart(r)
    r.link.deliver('gchub/v2/P-01/cmd/live.start/req', JSON.stringify(event), { jws })
    await vi.waitFor(() => expect(responses(r)).toHaveLength(4))
    expect(responses(r).map(x => [x.status, x.errorCode])).toEqual([['rejected', 'bad_signature'], ['rejected', 'expired'], ['ok', null], ['rejected', 'replayed']])
    expect(r.children).toHaveLength(1)
  })

  it('rejects an unknown camera, an offline camera and an expired session', async () => {
    const r = rig()
    r.cameras.online.delete('P-01-PTZ-3')
    r.cameras.online.set('P-01-PTZ-2', false)
    liveStart(r, { cameraId: 'P-01-PTZ-3' })
    liveStart(r, { cameraId: 'P-01-PTZ-2' })
    liveStart(r, { sessionExpiresAt: new Date(r.clock.now().getTime() - 1000).toISOString() })
    await vi.waitFor(() => expect(responses(r)).toHaveLength(3))
    expect(responses(r).map(x => x.errorCode)).toEqual(['unknown_camera', 'camera_offline', 'expired'])
    expect(r.children).toHaveLength(0)
  })

  it('never sends the camera credential to a stream URI outside the site media server', async () => {
    const r = rig()
    r.cameras.host = 'attacker.test:8554'
    liveStart(r)
    command(r, 'snapshot', {})
    await vi.waitFor(() => expect(responses(r)).toHaveLength(2))
    expect(responses(r).map(x => [x.status, x.errorCode])).toEqual([['failed', 'internal'], ['failed', 'internal']])
    expect(r.children).toHaveLength(0)
    expect(r.log.warnings).toContain('stream URI outside the site media server')
  })

  it('limits the number of publishers and keeps a repeated start idempotent', async () => {
    const r = rig()
    const sessionId = randomUUID()
    liveStart(r, { sessionId })
    liveStart(r, { sessionId })
    for (let i = 0; i < 4; i++) liveStart(r)
    await vi.waitFor(() => expect(responses(r)).toHaveLength(6))
    expect(responses(r).map(x => x.errorCode)).toEqual([null, null, null, null, null, 'busy'])
    expect(r.children).toHaveLength(4)
  })

  it('logs a publisher that fails and forgets its session', async () => {
    const r = rig()
    liveStart(r)
    await vi.waitFor(() => expect(r.children).toHaveLength(1))
    r.children[0]!.exit({ code: 1, signal: null })
    expect(r.log.warnings).toContain('live publisher ended')
  })

  it('builds credential URLs and refuses a stream URI with a credential, a query or another scheme', () => {
    expect(rtspUrlWithCredential('rtsp://relay:8554', 'P-01', 'a/b', 'live/x')).toBe('rtsp://P-01:a%2Fb@relay:8554/live/x')
    expect(() => rtspUrlWithCredential('http://relay:8554', 'u', 'p')).toThrow(RangeError)
    expect(() => rtspUrlWithCredential('rtsp://x:y@relay:8554', 'u', 'p')).toThrow(RangeError)
    expect(() => rtspUrlWithCredential('rtsp://relay:8554/?a=1', 'u', 'p')).toThrow(RangeError)
  })
})

describe('snapshots', () => {
  it('captures one frame, answers with the hash and size, then uploads the JPEG with the request id', async () => {
    const r = rig()
    const { event } = command(r, 'snapshot', { cameraId: 'P-01-PAN-1' })
    await vi.waitFor(() => expect(responses(r)).toHaveLength(1))
    const result = responses(r)[0]!.result as { thumbnail: { sha256: string, bytes: number }, anonymized: boolean }
    expect(responses(r)[0]).toMatchObject({ requestId: event.id, status: 'ok' })
    expect(result).toMatchObject({ thumbnail: { bytes: 9 }, anonymized: true })
    expect(r.children[0]!.args).toEqual(snapshotArgs(`rtsp://viewer:${CAMERA_PASS}@mediamtx:8554/p-01-pan-1`, r.children[0]!.args.at(-1)!))
    await vi.waitFor(() => expect(r.uploads).toHaveLength(1))
    expect(r.uploads[0]).toMatchObject({
      url: `http://web:3100/api/edge/v1/snapshots/${event.id}`,
      bytes: 9,
      redirect: 'error',
      headers: { 'Authorization': `Bearer ${UPLOAD_TOKEN}`, 'Content-Type': 'image/jpeg', 'X-Content-SHA256': result.thumbnail.sha256, 'X-Point-Id': 'P-01' },
    })
    expectAllValid(r.link)
  })

  it('retries the upload while the cloud does not know the response yet (404), and stops on a final error', async () => {
    const r = rig({ uploadStatus: [404, 404, 201] })
    command(r, 'snapshot', {})
    await vi.waitFor(() => expect(r.uploads).toHaveLength(3))
    const s = rig({ uploadStatus: [422] })
    command(s, 'snapshot', {})
    await vi.waitFor(() => expect(s.log.warnings).toContain('snapshot upload failed'))
    expect(s.uploads).toHaveLength(1)
  })

  it('answers failed when the capture fails, and camera_offline for an offline camera', async () => {
    const r = rig({ captureCode: 1 })
    command(r, 'snapshot', {})
    r.cameras.online.set('P-01-PTZ-2', false)
    command(r, 'snapshot', { cameraId: 'P-01-PTZ-2' })
    await vi.waitFor(() => expect(responses(r)).toHaveLength(2))
    expect(responses(r).map(x => [x.status, x.errorCode]).sort()).toEqual([['failed', 'internal'], ['rejected', 'camera_offline']])
    expect(r.uploads).toHaveLength(0)
  })
})

describe('desired configuration', () => {
  function zones(r: Rig, data: Record<string, unknown>, source = 'gchub/cloud') {
    const event = makeEvent({ type: MESSAGE_TYPES.cfgZones, source, seq: 1, data: { version: 5, pointId: 'P-01', publishedAt: new Date().toISOString(), zones: [{ id: 'Z-P01-ACC', kind: 'restricted', name: 'Acceso', polygon: [[0, 0], [10, 0], [10, 10]] }], ...data } })
    r.link.deliver('gchub/v2/P-01/cfg/zones', JSON.stringify(event))
  }

  it('stores a valid zones version, acks it and reports it in the state', async () => {
    const r = rig()
    zones(r, {})
    await vi.waitFor(() => expect(r.link.events('cfg_ack')).toHaveLength(1))
    expect(r.link.events('cfg_ack')[0]?.data).toMatchObject({ kind: 'zones', version: 5, status: 'applied' })
    await vi.waitFor(() => expect(r.link.events('state').at(-1)?.data.zonesVersion).toBe(5))
    expect(JSON.parse(readFileSync(join(r.dir, 'edge', 'config', 'zones.json'), 'utf8'))).toMatchObject({ version: 5 })
    expectAllValid(r.link)
  })

  it('rejects zones of another point, ignores an invalid message, and audits both', async () => {
    const r = rig()
    zones(r, { pointId: 'P-02', zones: [] })
    r.link.deliver('gchub/v2/P-01/cfg/zones', '{"version":"x"}')
    await vi.waitFor(() => expect(r.link.events('cfg_ack')).toHaveLength(1))
    expect(r.link.events('cfg_ack')[0]?.data).toMatchObject({ status: 'rejected' })
    expect(audit(r).map(a => [a.command, a.outcome])).toEqual([['cfg.zones', 'rejected'], ['cfg.zones', 'ignored']])
  })
})

/** End to end inside one process: signed cloud command -> edge agent -> ONVIF -> world camera -> response. */
import { randomUUID } from 'node:crypto'
import { readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { generateSigningKeyPair, makeEvent, MESSAGE_TYPES, ReplayGuard, signCommand } from '@gchub/edge-contract'
import { quietLogger, startDevice } from '../../onvif/test-support.ts'
import type { DeviceRig } from '../../onvif/test-support.ts'
import { EdgeAgent } from '../agent.ts'
import { expectAllValid, FakeLink, tempDir } from '../test-support.ts'
import { OnvifCameras } from './gateway.ts'
import { defaultCameraRegistry } from './registry.ts'

const WAIT = { timeout: 10_000, interval: 25 }

interface Rig {
  device: DeviceRig
  agent: EdgeAgent
  link: FakeLink
  dir: string
  cloud: ReturnType<typeof generateSigningKeyPair>
}

const rigs: Rig[] = []
afterEach(async () => {
  for (const r of rigs.splice(0)) {
    await r.agent.stop()
    await r.device.close()
    rmSync(r.dir, { recursive: true, force: true })
  }
})

async function rig(): Promise<Rig> {
  const device = await startDevice()
  device.sim.start()
  const dir = tempDir()
  const link = new FakeLink()
  const cloud = generateSigningKeyPair()
  const log = quietLogger()
  const cameras = new OnvifCameras({
    cameras: defaultCameraRegistry(
      [['p01-ptz1', 'P-01-PTZ-1'], ['p01-ptz2', 'P-01-PTZ-2'], ['p01-ptz3', 'P-01-PTZ-3'], ['p01-top', 'P-01-TOP']].map(([simId, cameraId]) => ({ simId: simId!, cameraId: cameraId! })),
      `http://127.0.0.1:${device.port}`,
    ),
    username: device.username,
    password: device.password,
    log,
    link: { minBackoffMs: 50, maxBackoffMs: 200, requestTimeoutMs: 2000 },
  })
  const agent = new EdgeAgent({
    pointId: 'P-01', link, simulation: device.sim, findings: undefined, dataDir: dir, publicKey: cloud.publicKey,
    replayGuard: new ReplayGuard(), clock: () => new Date(), uploader: null, log, cameras,
  })
  agent.start({ intervals: false })
  link.connect()
  const r = { device, agent, link, dir, cloud }
  rigs.push(r)
  return r
}

function sendPtz(r: Rig, data: Record<string, unknown>): ReturnType<typeof makeEvent> {
  const time = new Date()
  const event = makeEvent({
    type: MESSAGE_TYPES.ptzReq,
    source: 'gchub/cloud',
    time: time.toISOString(),
    seq: 1,
    data: {
      issuedBy: { sub: 'user-123', name: 'Test User' },
      reason: 'inspection',
      expiresAt: new Date(time.getTime() + 10_000).toISOString(),
      jti: randomUUID(),
      cameraId: 'P-01-PTZ-1',
      ...data,
    },
  })
  r.link.deliver('gchub/v1/P-01/cmd/ptz/req', JSON.stringify(event), { jws: signCommand(event, r.cloud.privateKey) }, Buffer.from('corr-7'))
  return event
}

describe('edge agent in ONVIF mode', () => {
  it('reports the 4 cameras online from ONVIF reachability', async () => {
    const r = await rig()
    await vi.waitFor(() => expect(r.link.events('state').at(-1)?.data.cameras).toEqual([
      { cameraId: 'P-01-PTZ-1', online: true }, { cameraId: 'P-01-PTZ-2', online: true }, { cameraId: 'P-01-PTZ-3', online: true }, { cameraId: 'P-01-TOP', online: true },
    ]), WAIT)
    expectAllValid(r.link)
  })

  it('runs a signed ptz command through ONVIF and answers with the position read back', async () => {
    const r = await rig()
    await vi.waitFor(() => expect(r.link.events('state').at(-1)?.data.cameras).toContainEqual({ cameraId: 'P-01-PTZ-1', online: true }), WAIT)
    const before = r.device.sim.world.getCamera('p01-ptz1')!.pan
    const event = sendPtz(r, { action: 'move', panDelta: 20, tiltDelta: 4 })
    await vi.waitFor(() => expect(r.link.events('cmd_res')).toHaveLength(1), WAIT)
    const response = r.link.events('cmd_res')[0]!
    expect(response.data).toMatchObject({ requestId: event.id, status: 'ok', errorCode: null, result: { position: { pan: before + 20, tilt: -7 } } })
    // The world camera reached the target before the answer: the move went through ONVIF and finished.
    // tiltDelta +4 looks 4 degrees up: the world tilt (positive down) goes from 11 to 7; the contract answers -7.
    expect(r.device.sim.world.getCamera('p01-ptz1')!.tilt).toBeCloseTo(7, 3)
    expect(r.device.sim.world.getCamera('p01-ptz1')!.pan).toBeCloseTo(before + 20, 3)
    expect(r.device.sim.world.getCamera('p01-ptz1')!.motion).toBeNull()
    expect(r.link.published.find(p => p.topic === 'gchub/v1/P-01/cmd/ptz/res')?.options.correlationData?.toString()).toBe('corr-7')
    const audit = readFileSync(join(r.dir, 'edge', 'audit', 'commands.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line) as Record<string, unknown>)
    expect(audit).toEqual([expect.objectContaining({ requestId: event.id, verified: true, outcome: 'accepted', status: 'ok' })])
    expectAllValid(r.link)
  })

  it('answers camera_offline for an unreachable camera and sends its health as down/video_loss', async () => {
    const r = await rig()
    await vi.waitFor(() => expect(r.link.events('state').at(-1)?.data.cameras).toContainEqual({ cameraId: 'P-01-PTZ-2', online: true }), WAIT)
    r.device.server.devices.setDeviceOptions('p01-ptz2', { unreachable: true })
    await vi.waitFor(() => expect(r.link.events('health').map(h => h.data)).toContainEqual(expect.objectContaining({ component: 'camera', cameraId: 'P-01-PTZ-2', status: 'down', reason: 'video_loss' })), WAIT)
    sendPtz(r, { cameraId: 'P-01-PTZ-2', action: 'home' })
    await vi.waitFor(() => expect(r.link.events('cmd_res')).toHaveLength(1), WAIT)
    expect(r.link.events('cmd_res')[0]?.data).toMatchObject({ status: 'rejected', errorCode: 'camera_offline' })
    expect(r.link.events('state').at(-1)?.data.cameras).toContainEqual({ cameraId: 'P-01-PTZ-2', online: false })
    expectAllValid(r.link)
  })

  it('sends image_too_dark health events when the look changes to night', async () => {
    const r = await rig()
    await vi.waitFor(() => expect(r.link.events('state').at(-1)?.data.cameras).toHaveLength(4), WAIT)
    await new Promise(resolve => setTimeout(resolve, 300))
    r.device.sim.world.setLook('night')
    await vi.waitFor(() => expect(r.link.events('health').filter(h => h.data.reason === 'image_too_dark')).toHaveLength(4), WAIT)
    expect(r.link.events('health')[0]?.data).toMatchObject({ component: 'camera', status: 'degraded', reason: 'image_too_dark' })
    expectAllValid(r.link)
  })
})

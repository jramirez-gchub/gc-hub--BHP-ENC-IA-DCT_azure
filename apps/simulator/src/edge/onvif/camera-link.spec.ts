import { afterEach, describe, expect, it, vi } from 'vitest'
import { quietLogger, startDevice } from '../../onvif/test-support.ts'
import type { DeviceRig } from '../../onvif/test-support.ts'
import { calibrationFromSpaces, contractToGeneric, DEFAULT_CALIBRATION, genericToContract } from './calibration.ts'
import { healthOf, withoutCredentials } from './camera-link.ts'
import { OnvifCameras } from './gateway.ts'
import type { CameraChange } from './gateway.ts'
import { defaultCameraRegistry } from './registry.ts'

const WAIT = { timeout: 8000, interval: 20 }

interface Rig {
  device: DeviceRig
  cameras: OnvifCameras
  changes: CameraChange[]
}

const rigs: Rig[] = []
afterEach(async () => {
  for (const r of rigs.splice(0)) {
    await r.cameras.stop()
    await r.device.close()
  }
})

async function rig(options: { password?: string } = {}): Promise<Rig> {
  const device = await startDevice()
  device.sim.start()
  const cameras = new OnvifCameras({
    cameras: defaultCameraRegistry([
      { simId: 'p01-ptz1', cameraId: 'P-01-PTZ-1' },
      { simId: 'p01-ptz2', cameraId: 'P-01-PTZ-2' },
      { simId: 'p01-ptz3', cameraId: 'P-01-PTZ-3' },
      { simId: 'p01-pan1', cameraId: 'P-01-PAN-1' },
      { simId: 'p01-pan2', cameraId: 'P-01-PAN-2' },
    ], `http://127.0.0.1:${device.port}`),
    username: device.username,
    password: options.password ?? device.password,
    log: quietLogger(),
    link: { minBackoffMs: 50, maxBackoffMs: 200, requestTimeoutMs: 2000 },
  })
  const changes: CameraChange[] = []
  cameras.onChange(change => changes.push(change))
  cameras.start()
  const r = { device, cameras, changes }
  rigs.push(r)
  return r
}

const request = (action: Record<string, unknown>) => ({
  issuedBy: { sub: 'user-1', name: 'Test' },
  reason: 'inspection',
  expiresAt: new Date(Date.now() + 10_000).toISOString(),
  jti: '00000000-0000-4000-8000-000000000001',
  cameraId: 'P-01-PTZ-1',
  ...action,
}) as Parameters<OnvifCameras['ptz']>[0]

describe('calibration', () => {
  it('reads the degree and field-of-view spaces, and converts both ways', () => {
    const c = calibrationFromSpaces([
      { name: 'absolutePanTiltPositionSpace', uri: 'http://www.onvif.org/ver10/tptz/PanTiltSpaces/SphericalPositionSpaceDegrees', x: { min: -170, max: 170 }, y: { min: -70, max: 10 } },
      { name: 'absoluteZoomPositionSpace', uri: 'urn:gchub:sim:tptz:ZoomSpaces:FieldOfViewDegrees', x: { min: 4, max: 64 }, y: null },
    ])
    expect(c).toEqual({ pan: [-170, 170], elevation: [-70, 10], fov: [4, 64], fromDevice: true })
    // Contract tilt is the elevation, positive up: -11 looks 11 degrees down.
    const pose = genericToContract(contractToGeneric({ pan: 25, tilt: -11, hfov: 30 }, c), c)
    expect(pose.pan).toBeCloseTo(25, 9)
    expect(pose.tilt).toBeCloseTo(-11, 9)
    expect(contractToGeneric({ pan: 0, tilt: 10, hfov: 30 }, c).y).toBeCloseTo(1, 9) // highest elevation = +1 (ONVIF: up)
    expect(pose.hfov).toBeCloseTo(30, 9)
    expect(calibrationFromSpaces([])).toBe(DEFAULT_CALIBRATION)
  })

  it('summarizes the health with the worst condition first', () => {
    const none = { signalLoss: false, tamper: false, tooDark: false, tooBlurry: false }
    expect(healthOf(false, none)).toEqual({ status: 'down', reason: 'video_loss' })
    expect(healthOf(true, { ...none, tooDark: true, tamper: true })).toEqual({ status: 'degraded', reason: 'tamper' })
    expect(healthOf(true, { ...none, tooBlurry: true })).toEqual({ status: 'degraded', reason: 'image_too_blurry' })
    expect(healthOf(true, none)).toEqual({ status: 'ok', reason: null })
  })

  it('removes credentials from a stream URI before it is logged', () => {
    expect(withoutCredentials('rtsp://admin:secret-pass@10.0.0.5:554/stream1')).toBe('rtsp://10.0.0.5:554/stream1')
    expect(withoutCredentials('not a uri')).toBe('invalid URI')
  })
})

describe('CameraLink and OnvifCameras against the simulated devices', () => {
  it('connects to the 5 cameras: device information, Media2 profile, stream URI and calibration', async () => {
    const r = await rig()
    await vi.waitFor(() => expect(r.cameras.list().every(c => c.online)).toBe(true), WAIT)
    const link = r.cameras.link('P-01-PTZ-1')!
    expect(link.deviceInfo).toMatchObject({ manufacturer: 'GC-HUB Simulador', serialNumber: 'SIM-P01-PTZ1' })
    expect(link.media2).toBe(true)
    expect(link.streamUri).toBe('rtsp://mediamtx:8554/p01-ptz1')
    expect(link.calibration).toEqual({ pan: [-170, 170], elevation: [-70, 10], fov: [4, 64], fromDevice: true })
    // A panoramic camera is fixed: it has a stream and no PTZ.
    const pan = r.cameras.link('P-01-PAN-1')!
    expect(pan.hasPtz).toBe(false)
    expect(pan.streamUri).toBe('rtsp://mediamtx:8554/p01-pan1')
    // A healthy start sends no health event.
    await vi.waitFor(() => expect(r.cameras.link('P-01-PTZ-1')!.synced).toBe(true), WAIT)
    expect(r.changes.filter(c => c.health !== null)).toEqual([])
  })

  it('turns ONVIF image events into health changes (night -> image_too_dark, then ok)', async () => {
    const r = await rig()
    await vi.waitFor(() => expect(r.cameras.list().every(c => c.online) && r.cameras.link('P-01-PTZ-1')!.synced).toBe(true), WAIT)
    r.device.sim.world.setLook('night')
    await vi.waitFor(() => expect(r.changes.filter(c => c.health?.reason === 'image_too_dark').map(c => c.cameraId).sort()).toEqual(['P-01-PAN-1', 'P-01-PAN-2', 'P-01-PTZ-1', 'P-01-PTZ-2', 'P-01-PTZ-3']), WAIT)
    r.device.sim.world.setLook('day')
    await vi.waitFor(() => expect(r.changes.filter(c => c.cameraId === 'P-01-PAN-1' && c.health?.status === 'ok')).toHaveLength(1), WAIT)
    r.device.server.devices.setCameraCondition('p01-ptz2', { tamper: true })
    await vi.waitFor(() => expect(r.changes.at(-1)).toEqual({ cameraId: 'P-01-PTZ-2', online: true, health: { status: 'degraded', reason: 'tamper' } }), WAIT)
  })

  it('reports an unreachable or removed camera as down and reconnects when it returns', async () => {
    const r = await rig()
    await vi.waitFor(() => expect(r.cameras.list().every(c => c.online)).toBe(true), WAIT)
    await vi.waitFor(() => expect(r.cameras.link('P-01-PTZ-3')!.synced).toBe(true), WAIT)
    r.device.server.devices.setDeviceOptions('p01-ptz3', { unreachable: true })
    await vi.waitFor(() => expect(r.changes).toContainEqual({ cameraId: 'P-01-PTZ-3', online: false, health: { status: 'down', reason: 'video_loss' } }), WAIT)
    r.device.server.devices.setDeviceOptions('p01-ptz3', { unreachable: false })
    await vi.waitFor(() => expect(r.changes.at(-1)).toEqual({ cameraId: 'P-01-PTZ-3', online: true, health: { status: 'ok', reason: null } }), WAIT)

    const pan = r.device.sim.scenario.cameras.find(c => c.id === 'p01-pan1')!
    r.device.sim.world.removeCamera('p01-pan1')
    await vi.waitFor(() => expect(r.cameras.list().find(c => c.cameraId === 'P-01-PAN-1')?.online).toBe(false), WAIT)
    r.device.sim.world.addCamera(pan)
    await vi.waitFor(() => expect(r.cameras.list().find(c => c.cameraId === 'P-01-PAN-1')?.online).toBe(true), WAIT)
  })

  it('stays offline with wrong credentials and never connects', async () => {
    const r = await rig({ password: 'not-the-device-password' })
    await vi.waitFor(() => expect(r.changes.filter(c => c.cameraId === 'P-01-PTZ-1' && c.health?.status === 'down')).toHaveLength(1), WAIT)
    expect(r.cameras.list().some(c => c.online)).toBe(false)
    // 5 cameras fail on the same client address: the 5th failure starts the lockout, which answers with a NotAuthorized fault.
    expect(r.cameras.link('P-01-PTZ-1')!.lastError).toMatch(/Digest authentication failed|Sender not authorized/)
  })
})

describe('PTZ through ONVIF', () => {
  it('moves, zooms and goes home; the answer is the position read back with GetStatus', async () => {
    const r = await rig()
    await vi.waitFor(() => expect(r.cameras.link('P-01-PTZ-1')!.online).toBe(true), WAIT)
    const cam = () => r.device.sim.world.getCamera('p01-ptz1')!
    const before = { pan: cam().pan, tilt: cam().tilt }
    const move = await r.cameras.ptz(request({ action: 'move', panDelta: 10, tiltDelta: -5 }))
    expect(move).toMatchObject({ status: 'ok', errorCode: null, reason: 'inspection' })
    expect(cam().pan).toBeCloseTo(before.pan + 10, 3)
    // tiltDelta -5 looks 5 degrees further down: the world tilt (positive down) grows.
    expect(cam().tilt).toBeCloseTo(before.tilt + 5, 3)
    expect(cam().motion).toBeNull()
    expect(move.result).toEqual({ position: { pan: Math.round((before.pan + 10) * 100) / 100, tilt: -Math.round((before.tilt + 5) * 100) / 100, zoom: expect.any(Number) as number } })

    const zoom = await r.cameras.ptz(request({ action: 'zoom', zoomDelta: 3 }))
    expect(cam().hfov).toBeCloseTo(62 / 1.25 ** 3, 3)
    expect((zoom.result as { position: { zoom: number } }).position.zoom).toBeCloseTo(64 / (62 / 1.25 ** 3), 1)

    const clamp = await r.cameras.ptz(request({ action: 'move', panDelta: 45, tiltDelta: 0 }))
    expect(clamp.status).toBe('ok')
    await r.cameras.ptz(request({ action: 'move', panDelta: 45, tiltDelta: 0 }))
    await r.cameras.ptz(request({ action: 'move', panDelta: 45, tiltDelta: 0 }))
    const edge = await r.cameras.ptz(request({ action: 'move', panDelta: 45, tiltDelta: 0 }))
    expect((edge.result as { position: { pan: number } }).position.pan).toBe(170)

    const home = await r.cameras.ptz(request({ action: 'home' }))
    expect(home.status).toBe('ok')
    expect([cam().pan, cam().tilt, cam().hfov]).toEqual([0, 11, 62])
  }, 30_000)

  it('runs presets with ONVIF presets: unknown preset is unsupported, a stored one moves the camera', async () => {
    const r = await rig()
    await vi.waitFor(() => expect(r.cameras.link('P-01-PTZ-1')!.online).toBe(true), WAIT)
    expect(await r.cameras.ptz(request({ action: 'preset', presetId: 1 }))).toMatchObject({ status: 'rejected', errorCode: 'unsupported' })
    const client = r.cameras.link('P-01-PTZ-1')!.client()
    await client.absoluteMove({ x: -0.25, y: 0.5 })
    await vi.waitFor(async () => expect((await client.status()).moving).toBe(false), WAIT)
    expect(await client.setPreset('Acceso norte')).toBe('1')
    expect(await client.presets()).toEqual([{ token: '1', name: 'Acceso norte' }])
    await r.cameras.ptz(request({ action: 'home' }))
    const result = await r.cameras.ptz(request({ action: 'preset', presetId: 1 }))
    expect(result.status).toBe('ok')
    expect(r.device.sim.world.getCamera('p01-ptz1')!.pan).toBeCloseTo(-42.5, 3)
    await expect(client.setPreset('bad<name>')).rejects.toThrow(/invalid preset name/)
  }, 20_000)

  it('answers busy, camera_offline and unknown_camera', async () => {
    const r = await rig()
    await vi.waitFor(() => expect(r.cameras.list().every(c => c.online)).toBe(true), WAIT)
    const first = r.cameras.ptz(request({ action: 'move', panDelta: 45, tiltDelta: 0 }))
    const second = await r.cameras.ptz(request({ action: 'move', panDelta: 1, tiltDelta: 0 }))
    expect(second).toMatchObject({ status: 'rejected', errorCode: 'busy' })
    expect((await first).status).toBe('ok')
    r.device.server.devices.setDeviceOptions('p01-ptz2', { unreachable: true })
    await vi.waitFor(() => expect(r.cameras.link('P-01-PTZ-2')!.online).toBe(false), WAIT)
    expect(await r.cameras.ptz(request({ action: 'home', cameraId: 'P-01-PTZ-2' }))).toMatchObject({ status: 'rejected', errorCode: 'camera_offline' })
    expect(await r.cameras.ptz(request({ action: 'home', cameraId: 'P-02-PAN-1' }))).toMatchObject({ status: 'rejected', errorCode: 'unknown_camera' })
  }, 20_000)
})

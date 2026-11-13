/**
 * Conformance check with an independent ONVIF client: the `onvif` npm package (agsh), used directly here,
 * not through the edge wrapper. It drives the simulated device like a VMS would.
 */
import { Cam } from 'onvif'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { startDevice } from './test-support.ts'
import type { DeviceRig } from './test-support.ts'

const rigs: DeviceRig[] = []
const cams: Cam[] = []
afterEach(async () => {
  for (const cam of cams.splice(0)) cam.removeAllListeners('event')
  for (const r of rigs.splice(0)) await r.close()
})

async function rig(options: Parameters<typeof startDevice>[0] = {}): Promise<DeviceRig> {
  const r = await startDevice(options)
  r.sim.start()
  rigs.push(r)
  return r
}

function cam(r: DeviceRig, options: { useWSSecurity?: boolean, camera?: string } = {}): Cam {
  const c = new Cam({
    hostname: '127.0.0.1',
    port: r.port,
    path: `/onvif/${options.camera ?? 'p01-ptz1'}/device_service`,
    username: r.username,
    password: r.password,
    useWSSecurity: options.useWSSecurity ?? false,
    autoconnect: false,
    timeout: 5000,
  })
  cams.push(c)
  return c
}

/** Calls a callback-style method of the client. */
function call<T = unknown>(run: (cb: (err: Error | null, data?: T) => void) => void): Promise<T | undefined> {
  return new Promise((resolve, reject) => run((err, data) => (err instanceof Error ? reject(err) : resolve(data))))
}

const WAIT = { timeout: 8000, interval: 50 }

describe('conformance with the onvif npm client', () => {
  it('connects with HTTP Digest, detects Media2 and reads the device, the profile and the stream URI', async () => {
    const r = await rig()
    const c = cam(r)
    await call(cb => c.connect(cb))
    expect(c.media2Support).toBe(true)
    expect(c.activeSource).toMatchObject({ sourceToken: 'vs_1', profileToken: 'profile_1', encoding: 'H264', width: 1280, height: 720, fps: 15 })
    expect(c.activeSource?.ptz?.token).toBe('ptzc_1')
    expect(await call(cb => c.getDeviceInformation(cb))).toMatchObject({ manufacturer: 'GC-HUB Simulador', serialNumber: 'SIM-P01-PTZ1' })
    expect(await call<{ uri: string }>(cb => c.getStreamUri({ protocol: 'RTSP' }, cb))).toMatchObject({ uri: 'rtsp://mediamtx:8554/p01-ptz1' })
    const scopes = await call<{ scopeItem: string }[]>(cb => c.getScopes(cb))
    expect(scopes?.map(s => s.scopeItem)).toContain('onvif://www.onvif.org/Profile/T')
    const nodes = await call<Record<string, { maximumNumberOfPresets: number }>>(cb => c.getNodes(cb))
    expect(nodes?.ptz_node_1?.maximumNumberOfPresets).toBe(32)
  })

  it('absolute move, continuous move, stop and status', async () => {
    const r = await rig()
    const c = cam(r)
    await call(cb => c.connect(cb))
    await call(cb => c.absoluteMove({ x: 0.5, y: 0, zoom: 0.5 }, cb))
    await vi.waitFor(async () => {
      const s = await call<{ position: { x: number, y: number, zoom: number }, moveStatus: { panTilt: string } }>(cb => c.getStatus({}, cb))
      expect(s?.moveStatus.panTilt).toBe('IDLE')
      expect(s?.position.x).toBeCloseTo(0.5, 5)
      expect(s?.position.zoom).toBeCloseTo(0.5, 5)
    }, WAIT)
    expect(r.sim.world.getCamera('p01-ptz1')!.pan).toBeCloseTo(85, 5)
    await call(cb => c.continuousMove({ x: -0.5, y: 0.2, zoom: 0, timeout: 5000 }, cb))
    const moving = await call<{ moveStatus: { panTilt: string } }>(cb => c.getStatus({}, cb))
    expect(moving?.moveStatus.panTilt).toBe('MOVING')
    await new Promise(resolve => setTimeout(resolve, 300))
    await call(cb => c.stop({ panTilt: true, zoom: true }, cb))
    const stopped = await call<{ moveStatus: { panTilt: string, zoom: string } }>(cb => c.getStatus({}, cb))
    expect(stopped?.moveStatus).toEqual({ panTilt: 'IDLE', zoom: 'IDLE' })
    expect(r.sim.world.getCamera('p01-ptz1')!.pan).toBeLessThan(85)
  })

  it('presets: set, list, go to, remove; home position', async () => {
    const r = await rig()
    const c = cam(r)
    await call(cb => c.connect(cb))
    await call(cb => c.setPreset({ presetName: 'gate' }, cb))
    const presets = await call<Record<string, { $: { token: number } }>>(cb => c.getPresets({}, cb))
    expect(Object.keys(presets ?? {})).toEqual(['gate'])
    await call(cb => c.absoluteMove({ x: -0.5, y: -0.5, zoom: 1 }, cb))
    await vi.waitFor(() => expect(r.sim.world.getCamera('p01-ptz1')!.motion).toBeNull(), WAIT)
    await call(cb => c.gotoPreset({ preset: '1' }, cb))
    await vi.waitFor(() => expect(r.sim.world.getCamera('p01-ptz1')!.pan).toBeCloseTo(0, 5), WAIT)
    await call(cb => c.removePreset({ presetToken: '1' }, cb))
    await expect(call(cb => c.gotoPreset({ preset: '1' }, cb))).rejects.toThrow(/preset token does not exist/)
    await call(cb => c.gotoHomePosition({}, cb))
  })

  it('receives a pull-point event when the look changes to night (library event loop with renew)', async () => {
    const r = await rig()
    const c = cam(r)
    await call(cb => c.connect(cb))
    const events: { topic: string, state: unknown }[] = []
    c.on('event', (message: { topic: { _: string }, message: { message: { data: { simpleItem: { $: { Value: unknown } } } } } }) => {
      events.push({ topic: message.topic._, state: message.message.message.data.simpleItem.$.Value })
    })
    await vi.waitFor(() => expect(events.length).toBeGreaterThanOrEqual(4), WAIT)
    r.sim.world.setLook('night')
    await vi.waitFor(() => expect(events).toContainEqual({ topic: 'tns1:VideoSource/ImageTooDark/ImagingService', state: true }), WAIT)
  })

  it('negotiates MD5 when the device offers only MD5, and works with WS-Security on or off', async () => {
    const md5 = await rig({ digestAlgorithms: ['MD5'] })
    await call(cb => cam(md5).connect(cb))
    const wsseOn = await rig({ allowWsse: true })
    const w = cam(wsseOn, { useWSSecurity: true })
    await call(cb => w.connect(cb))
    expect(await call(cb => w.getDeviceInformation(cb))).toMatchObject({ manufacturer: 'GC-HUB Simulador' })
    // WS-Security off on the device: the header is ignored and the client falls back to Digest.
    const wsseOff = await rig()
    await call(cb => cam(wsseOff, { useWSSecurity: true }).connect(cb))
  })
})

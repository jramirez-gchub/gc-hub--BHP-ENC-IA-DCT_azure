import { afterEach, describe, expect, it, vi } from 'vitest'
import { OnvifCameras } from '../edge/onvif/gateway.ts'
import { defaultCameraRegistry } from '../edge/onvif/registry.ts'
import { Simulation } from '../runtime/simulation.ts'
import { p01Demo } from '../testing/fixtures.ts'
import { NS } from './soap.ts'
import { faultCodes, find, findAll, path, quietLogger, responseBody, soap, startDevice } from './test-support.ts'
import type { DeviceRig } from './test-support.ts'

/** The p01 demo with its top camera turned into a fixed panoramic camera. */
function fixedScenario() {
  const scenario = p01Demo()
  return {
    ...scenario,
    cameras: scenario.cameras.map(c => c.id === 'p01-top'
      ? { ...c, role: 'panoramic' as const, hfov: c.limits.hfovMin, limits: { ...c.limits, panMax: c.limits.panMin, tiltMax: c.limits.tiltMin, hfovMax: c.limits.hfovMin } }
      : c),
  }
}

const rigs: DeviceRig[] = []
const stops: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const stop of stops.splice(0)) await stop()
  for (const r of rigs.splice(0)) await r.close()
})
async function rig(): Promise<DeviceRig> {
  const sim = new Simulation({ scenario: fixedScenario(), seed: 1, onError: (error) => { throw error } })
  const r = await startDevice({ sim })
  rigs.push(r)
  return r
}

const TOP = (service: 'device' | 'media' | 'ptz') => path('p01-top', service)

describe('fixed (panoramic) ONVIF device', () => {
  it('lists no PTZ service and no PTZ capability', async () => {
    const r = await rig()
    const services = responseBody(await soap(r, TOP('device'), `<GetServices xmlns="${NS.tds}"><IncludeCapability>true</IncludeCapability></GetServices>`))
    expect(findAll(services, 'Service').map(s => find(s, 'Namespace')?.text)).not.toContain(NS.tptz)
    const caps = responseBody(await soap(r, TOP('device'), `<GetCapabilities xmlns="${NS.tds}"><Category>All</Category></GetCapabilities>`))
    expect(find(caps, 'PTZ')).toBeUndefined()
    expect(find(caps, 'Media')).toBeDefined()
    const ptz = responseBody(await soap(r, path('p01-ptz1', 'device'), `<GetCapabilities xmlns="${NS.tds}"><Category>All</Category></GetCapabilities>`))
    expect(find(ptz, 'PTZ')).toBeDefined()
  })

  it('has no PTZConfiguration in the profiles (Media1 and Media2)', async () => {
    const r = await rig()
    const m2 = responseBody(await soap(r, TOP('media'), `<GetProfiles xmlns="${NS.tr2}"><Type>All</Type></GetProfiles>`))
    expect(find(m2, 'VideoEncoder')).toBeDefined()
    expect(find(m2, 'PTZ')).toBeUndefined()
    const m1 = responseBody(await soap(r, TOP('media'), `<GetProfiles xmlns="${NS.trt}"/>`))
    expect(find(m1, 'PTZConfiguration')).toBeUndefined()
    const ptz = responseBody(await soap(r, path('p01-ptz1', 'media'), `<GetProfiles xmlns="${NS.trt}"/>`))
    expect(find(ptz, 'PTZConfiguration')).toBeDefined()
  })

  it('answers every PTZ request with the standard ActionNotSupported fault', async () => {
    const r = await rig()
    const res = await soap(r, TOP('ptz'), `<GetNodes xmlns="${NS.tptz}"/>`)
    expect(faultCodes(res)).toContain('ter:ActionNotSupported')
    const move = await soap(r, TOP('ptz'), `<ContinuousMove xmlns="${NS.tptz}"><ProfileToken>main</ProfileToken></ContinuousMove>`)
    expect(faultCodes(move)).toContain('ter:ActionNotSupported')
  })

  it('lets the edge connect to the fixed camera and reach online without a reconnect loop', async () => {
    const r = await rig()
    r.sim.start()
    const cameras = new OnvifCameras({
      cameras: defaultCameraRegistry([
        { simId: 'p01-ptz1', cameraId: 'P-01-PTZ-1' },
        { simId: 'p01-top', cameraId: 'P-01-TOP' },
      ], `http://127.0.0.1:${r.port}`),
      username: r.username,
      password: r.password,
      log: quietLogger(),
      link: { minBackoffMs: 50, maxBackoffMs: 200, requestTimeoutMs: 2000 },
    })
    stops.push(() => cameras.stop())
    cameras.start()
    await vi.waitFor(() => expect(cameras.list().every(c => c.online)).toBe(true), { timeout: 8000, interval: 20 })
    const top = cameras.link('P-01-TOP')!
    expect(top.hasPtz).toBe(false)
    expect(top.streamUri).toBe('rtsp://mediamtx:8554/p01-top')
    expect(cameras.link('P-01-PTZ-1')!.hasPtz).toBe(true)
    const outcome = await cameras.ptz({
      issuedBy: { sub: 'user-1', name: 'Test' },
      reason: 'inspection',
      expiresAt: new Date(Date.now() + 10_000).toISOString(),
      jti: '00000000-0000-4000-8000-000000000001',
      cameraId: 'P-01-TOP',
      action: 'move',
      panDelta: 5,
      tiltDelta: 0,
    } as unknown as Parameters<OnvifCameras['ptz']>[0])
    expect(outcome).toMatchObject({ status: 'rejected', errorCode: 'unsupported' })
    expect(cameras.link('P-01-TOP')!.online).toBe(true)
  })
})

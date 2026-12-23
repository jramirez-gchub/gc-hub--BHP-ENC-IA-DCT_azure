import { request } from 'node:http'
import { afterEach, describe, expect, it } from 'vitest'
import { NS } from './soap.ts'
import { challenges, envelope, faultCodes, find, findAll, path, post, responseBody, soap, startDevice } from './test-support.ts'
import type { DeviceRig } from './test-support.ts'
import { attribute } from './xml.ts'

const rigs: DeviceRig[] = []
afterEach(async () => { for (const rig of rigs.splice(0)) await rig.close() })
async function rig(options: Parameters<typeof startDevice>[0] = {}): Promise<DeviceRig> {
  const r = await startDevice(options)
  rigs.push(r)
  return r
}

const DEVICE = path('p01-ptz1', 'device')
const MEDIA = path('p01-ptz1', 'media')

describe('device service', () => {
  it('answers GetSystemDateAndTime without authentication (pre-auth operation)', async () => {
    const r = await rig()
    const res = await post(r.port, DEVICE, envelope(`<GetSystemDateAndTime xmlns="${NS.tds}"/>`))
    expect(res.status).toBe(200)
    expect(res.headers['content-type']).toBe('application/soap+xml; charset=utf-8')
    const utc = find(responseBody(res), 'UTCDateTime')!
    const year = Number(find(utc, 'Year')?.text)
    expect(year).toBe(new Date().getUTCFullYear())
  })

  it('asks for Digest on every other operation and answers after a valid one', async () => {
    const r = await rig()
    const body = `<GetDeviceInformation xmlns="${NS.tds}"/>`
    const first = await post(r.port, DEVICE, envelope(body))
    expect(first.status).toBe(401)
    expect(faultCodes(first)).toEqual(['env:Sender', 'ter:NotAuthorized'])
    expect([...challenges(first).keys()]).toEqual(['SHA-256'])
    const res = await soap(r, DEVICE, body)
    expect(res.status).toBe(200)
    const info = responseBody(res)
    expect(find(info, 'Manufacturer')?.text).toBe('GC-HUB Simulador')
    expect(find(info, 'Model')?.text).toContain('sintetico')
    expect(find(info, 'SerialNumber')?.text).toBe('SIM-P01-PTZ1')
  })

  it('refuses a wrong password with 401 and logs the failure without the credentials', async () => {
    const r = await rig()
    const res = await soap(r, DEVICE, `<GetDeviceInformation xmlns="${NS.tds}"/>`, { password: 'wrong-password-123' })
    expect(res.status).toBe(401)
    expect(r.log.warnings).toContain('onvif authentication failed')
    expect(JSON.stringify(r.log.warnings)).not.toContain(r.password)
  })

  it('lists the services with Media2 and the XAddr of this camera, and the capabilities', async () => {
    const r = await rig()
    const services = responseBody(await soap(r, DEVICE, `<GetServices xmlns="${NS.tds}"><IncludeCapability>true</IncludeCapability></GetServices>`))
    const entries = findAll(services, 'Service').map(s => [find(s, 'Namespace')?.text, find(s, 'XAddr')?.text])
    expect(entries).toEqual([
      [NS.tds, `http://127.0.0.1:${r.port}/onvif/p01-ptz1/device_service`],
      [NS.trt, `http://127.0.0.1:${r.port}/onvif/p01-ptz1/media_service`],
      [NS.tr2, `http://127.0.0.1:${r.port}/onvif/p01-ptz1/media_service`],
      [NS.tptz, `http://127.0.0.1:${r.port}/onvif/p01-ptz1/ptz_service`],
      [NS.tev, `http://127.0.0.1:${r.port}/onvif/p01-ptz1/events_service`],
    ])
    const security = find(services, 'Security')!
    expect(attribute(security, 'HttpDigest')).toBe('true')
    expect(attribute(security, 'UsernameToken')).toBe('false')
    const events = findAll(services, 'Capabilities').find(c => c.ns === NS.tev)
    expect(attribute(events, 'MaxPullPoints')).toBe('4')

    const caps = responseBody(await soap(r, DEVICE, `<GetCapabilities xmlns="${NS.tds}"><Category>All</Category></GetCapabilities>`))
    expect(find(find(caps, 'PTZ')!, 'XAddr')?.text).toMatch(/ptz_service$/)
    expect(find(caps, 'WSPullPointSupport')?.text).toBe('true')
    const only = responseBody(await soap(r, DEVICE, `<GetCapabilities xmlns="${NS.tds}"><Category>Media</Category></GetCapabilities>`))
    expect(find(only, 'PTZ')).toBeUndefined()
    expect(faultCodes(await soap(r, DEVICE, `<GetCapabilities xmlns="${NS.tds}"><Category>Imaging</Category></GetCapabilities>`))).toEqual(['env:Receiver', 'ter:ActionNotSupported', 'ter:NoSuchService'])
  })

  it('answers GetServiceCapabilities, GetScopes and GetNetworkInterfaces', async () => {
    const r = await rig()
    const caps = responseBody(await soap(r, DEVICE, `<GetServiceCapabilities xmlns="${NS.tds}"/>`))
    expect(find(caps, 'Network')).toBeDefined()
    const scopes = findAll(responseBody(await soap(r, DEVICE, `<GetScopes xmlns="${NS.tds}"/>`)), 'ScopeItem').map(s => s.text)
    expect(scopes).toContain('onvif://www.onvif.org/Profile/T')
    expect(scopes).toContain('onvif://www.onvif.org/location/P-01')
    const nics = responseBody(await soap(r, DEVICE, `<GetNetworkInterfaces xmlns="${NS.tds}"/>`))
    expect(find(nics, 'HwAddress')?.text).toMatch(/^02:00(:[0-9a-f]{2}){4}$/)
  })
})

describe('media services', () => {
  it('Media2: one H.264 1280x720@15 profile with video source, encoder and PTZ configuration', async () => {
    const r = await rig()
    const res = responseBody(await soap(r, MEDIA, `<GetProfiles xmlns="${NS.tr2}"><Type>All</Type></GetProfiles>`))
    const profile = find(res, 'Profiles')!
    expect(attribute(profile, 'token')).toBe('profile_1')
    expect(find(profile, 'Encoding')?.text).toBe('H264')
    expect(find(find(profile, 'Resolution')!, 'Width')?.text).toBe('1280')
    expect(find(profile, 'FrameRateLimit')?.text).toBe('15')
    expect(find(profile, 'SourceToken')?.text).toBe('vs_1')
    expect(find(profile, 'NodeToken')?.text).toBe('ptz_node_1')
    const encoderOnly = responseBody(await soap(r, MEDIA, `<GetProfiles xmlns="${NS.tr2}"><Type>VideoEncoder</Type></GetProfiles>`))
    expect(find(encoderOnly, 'NodeToken')).toBeUndefined()
  })

  it('Media2 GetStreamUri gives the media server URI without credentials; only RTSP over TCP', async () => {
    const r = await rig()
    const res = responseBody(await soap(r, MEDIA, `<GetStreamUri xmlns="${NS.tr2}"><Protocol>RTSP</Protocol><ProfileToken>profile_1</ProfileToken></GetStreamUri>`))
    expect(find(res, 'Uri')?.text).toBe('rtsp://mediamtx:8554/p01-ptz1')
    expect(faultCodes(await soap(r, MEDIA, `<GetStreamUri xmlns="${NS.tr2}"><Protocol>RtspMulticast</Protocol><ProfileToken>profile_1</ProfileToken></GetStreamUri>`)))
      .toEqual(['env:Sender', 'ter:InvalidArgVal', 'ter:InvalidStreamSetup'])
    expect(faultCodes(await soap(r, MEDIA, `<GetStreamUri xmlns="${NS.tr2}"><Protocol>RTSP</Protocol><ProfileToken>other</ProfileToken></GetStreamUri>`)))
      .toEqual(['env:Sender', 'ter:InvalidArgVal', 'ter:NoProfile'])
  })

  it('Media1: GetProfiles, GetStreamUri and GetVideoSources for clients that start with Media1', async () => {
    const r = await rig()
    const profiles = responseBody(await soap(r, MEDIA, `<GetProfiles xmlns="${NS.trt}"/>`))
    expect(find(profiles, 'H264Profile')?.text).toBe('Baseline')
    const uri = responseBody(await soap(r, MEDIA, `<GetStreamUri xmlns="${NS.trt}"><StreamSetup><tt:Stream>RTP-Unicast</tt:Stream><tt:Transport><tt:Protocol>RTSP</tt:Protocol></tt:Transport></StreamSetup><ProfileToken>profile_1</ProfileToken></GetStreamUri>`))
    expect(find(uri, 'Uri')?.text).toBe('rtsp://mediamtx:8554/p01-ptz1')
    const udp = await soap(r, MEDIA, `<GetStreamUri xmlns="${NS.trt}"><StreamSetup><tt:Stream>RTP-Unicast</tt:Stream><tt:Transport><tt:Protocol>UDP</tt:Protocol></tt:Transport></StreamSetup><ProfileToken>profile_1</ProfileToken></GetStreamUri>`)
    expect(faultCodes(udp)).toContain('ter:InvalidStreamSetup')
    const sources = responseBody(await soap(r, MEDIA, `<GetVideoSources xmlns="${NS.trt}"/>`))
    expect(attribute(find(sources, 'VideoSources')!, 'token')).toBe('vs_1')
  })

  it('has no snapshot: GetSnapshotUri answers ActionNotSupported', async () => {
    const r = await rig()
    const res = await soap(r, MEDIA, `<GetSnapshotUri xmlns="${NS.tr2}"><ProfileToken>profile_1</ProfileToken></GetSnapshotUri>`)
    expect(res.status).toBe(500)
    expect(faultCodes(res)).toEqual(['env:Receiver', 'ter:ActionNotSupported'])
  })
})

describe('SOAP faults and HTTP limits', () => {
  it('answers ActionNotSupported for unknown operations and for an operation on the wrong service', async () => {
    const r = await rig()
    expect(faultCodes(await soap(r, DEVICE, `<SystemReboot xmlns="${NS.tds}"/>`))).toEqual(['env:Receiver', 'ter:ActionNotSupported'])
    expect(faultCodes(await soap(r, DEVICE, `<GetProfiles xmlns="${NS.tr2}"/>`))).toEqual(['env:Receiver', 'ter:ActionNotSupported'])
  })

  it('refuses a DOCTYPE (XXE) before authentication with a WellFormed fault', async () => {
    const r = await rig()
    const xxe = `<?xml version="1.0"?><!DOCTYPE s:Envelope [<!ENTITY x SYSTEM "file:///etc/passwd">]><s:Envelope xmlns:s="${NS.env}"><s:Body><GetDeviceInformation xmlns="${NS.tds}">&x;</GetDeviceInformation></s:Body></s:Envelope>`
    const res = await post(r.port, DEVICE, xxe)
    expect(res.status).toBe(400)
    expect(faultCodes(res)).toEqual(['env:Sender', 'ter:WellFormed'])
    expect(res.body).not.toContain('root:')
  })

  it('answers VersionMismatch to SOAP 1.1 and MustUnderstand to an unknown mandatory header', async () => {
    const r = await rig()
    const soap11 = `<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Body><GetSystemDateAndTime xmlns="${NS.tds}"/></s:Body></s:Envelope>`
    expect(faultCodes(await post(r.port, DEVICE, soap11))).toEqual(['env:VersionMismatch'])
    const header = `<x:Thing xmlns:x="urn:x" s:mustUnderstand="true"/>`
    expect(faultCodes(await post(r.port, DEVICE, envelope(`<GetSystemDateAndTime xmlns="${NS.tds}"/>`, header)))).toEqual(['env:MustUnderstand'])
  })

  it('limits the body size, the method and the content type, and hides unknown paths and cameras', async () => {
    const r = await rig()
    const big = envelope(`<GetSystemDateAndTime xmlns="${NS.tds}">${'x'.repeat(70_000)}</GetSystemDateAndTime>`)
    expect((await post(r.port, DEVICE, big)).status).toBe(413)
    expect((await post(r.port, DEVICE, envelope(`<GetSystemDateAndTime xmlns="${NS.tds}"/>`), { 'Content-Type': 'text/xml' })).status).toBe(415)
    expect((await post(r.port, path('p09-ptz1', 'device'), envelope(`<GetSystemDateAndTime xmlns="${NS.tds}"/>`))).status).toBe(404)
    expect((await post(r.port, '/onvif/device_service', envelope(''))).status).toBe(404)
    const get = await new Promise<number>((resolve, reject) => {
      request({ host: '127.0.0.1', port: r.port, path: DEVICE, method: 'GET', agent: false }, res => { res.resume(); resolve(res.statusCode ?? 0) }).on('error', reject).end()
    })
    expect(get).toBe(405)
  })
})

describe('cameras at run time and device options', () => {
  it('serves a camera added at run time and stops serving a removed one', async () => {
    const r = await rig()
    const body = envelope(`<GetSystemDateAndTime xmlns="${NS.tds}"/>`)
    expect((await post(r.port, path('p01-ptz9', 'device'), body)).status).toBe(404)
    r.sim.world.addCamera({ ...r.sim.scenario.cameras[0]!, id: 'p01-ptz9' })
    expect((await post(r.port, path('p01-ptz9', 'device'), body)).status).toBe(200)
    r.sim.world.removeCamera('p01-ptz9')
    expect((await post(r.port, path('p01-ptz9', 'device'), body)).status).toBe(404)
  })

  it('simulates an unreachable device, a slow device and a wrong clock', async () => {
    const r = await rig()
    const body = envelope(`<GetSystemDateAndTime xmlns="${NS.tds}"/>`)
    r.server.devices.setDeviceOptions('p01-ptz1', { unreachable: true })
    await expect(post(r.port, DEVICE, body)).rejects.toThrow(/socket hang up|ECONNRESET/)
    r.server.devices.setDeviceOptions('p01-ptz1', { unreachable: false, delayMs: 300 })
    const start = performance.now()
    expect((await post(r.port, DEVICE, body)).status).toBe(200)
    expect(performance.now() - start).toBeGreaterThanOrEqual(290)
    r.server.devices.setDeviceOptions('p01-ptz1', { delayMs: 0, clockOffsetMs: -3_600_000 })
    const hour = Number(find(responseBody(await post(r.port, DEVICE, body)), 'Hour')?.text)
    expect(hour).toBe(new Date(Date.now() - 3_600_000).getUTCHours())
    expect(() => r.server.devices.setDeviceOptions('p01-ptz1', { delayMs: 1e9 })).toThrow(/delayMs/)
    expect(() => r.server.devices.setDeviceOptions('nope', {})).toThrow(/camera not found/)
  })
})

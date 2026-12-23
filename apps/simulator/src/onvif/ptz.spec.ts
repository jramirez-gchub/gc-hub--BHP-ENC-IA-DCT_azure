import { afterEach, describe, expect, it } from 'vitest'
import type { CameraLimits } from '../scenario/schema.ts'
import { TICK_HZ } from '../world/types.ts'
import { degreeRanges, genericToPose, poseToGeneric, SPACES, translate, velocityToWorld } from './ptz-map.ts'
import { NS } from './soap.ts'
import { faultCodes, find, findAll, path, responseBody, soap, startDevice } from './test-support.ts'
import type { DeviceRig } from './test-support.ts'
import { attribute } from './xml.ts'

const LIMITS: CameraLimits = { panMin: -170, panMax: 170, tiltMin: -10, tiltMax: 70, hfovMin: 4, hfovMax: 64 }

describe('PTZ space mapping', () => {
  it('maps the generic space to the camera limits and back', () => {
    for (const pose of [{ pan: -170, tilt: 70, hfov: 64 }, { pan: 0, tilt: 30, hfov: 34 }, { pan: 170, tilt: -10, hfov: 4 }, { pan: 12.5, tilt: 11, hfov: 62 }]) {
      const back = genericToPose(poseToGeneric(pose, LIMITS), LIMITS)
      expect(back.pan).toBeCloseTo(pose.pan, 9)
      expect(back.tilt).toBeCloseTo(pose.tilt, 9)
      expect(back.hfov).toBeCloseTo(pose.hfov, 9)
    }
    expect(poseToGeneric({ pan: -170, tilt: -10, hfov: 64 }, LIMITS)).toEqual({ x: -1, y: 1, zoom: 0 })
    expect(poseToGeneric({ pan: 170, tilt: 70, hfov: 4 }, LIMITS)).toEqual({ x: 1, y: -1, zoom: 1 })
  })

  it('clamps out-of-range values and handles a zero-width range', () => {
    expect(genericToPose({ x: 3, y: -3, zoom: 2 }, LIMITS)).toEqual({ pan: 170, tilt: 70, hfov: 4 })
    const fixed = { ...LIMITS, panMin: 10, panMax: 10, hfovMin: 30, hfovMax: 30 }
    expect(poseToGeneric({ pan: 10, tilt: 30, hfov: 30 }, fixed)).toMatchObject({ x: 0, zoom: 0 })
  })

  it('translates in generic units, advertises degree ranges and maps velocities (+y up, +zoom narrows)', () => {
    expect(translate({ pan: 0, tilt: 30, hfov: 34 }, { x: 0.5 }, LIMITS).pan).toBeCloseTo(85, 9)
    expect(translate({ pan: 160, tilt: 30, hfov: 34 }, { x: 0.5 }, LIMITS).pan).toBe(170)
    expect(degreeRanges(LIMITS)).toEqual({ pan: [-170, 170], elevation: [-70, 10], fov: [4, 64] })
    expect(velocityToWorld({ x: 0.5, y: 1, zoom: -1 })).toEqual({ panVel: 0.5, tiltVel: -1, zoomVel: -1 })
  })
})

const rigs: DeviceRig[] = []
afterEach(async () => { for (const rig of rigs.splice(0)) await rig.close() })
async function rig(): Promise<DeviceRig> {
  const r = await startDevice()
  rigs.push(r)
  return r
}

const PTZ = path('p01-ptz1', 'ptz')
const camera = (r: DeviceRig) => r.sim.world.getCamera('p01-ptz1')!
const steps = (r: DeviceRig, n: number): void => { for (let i = 0; i < n; i++) r.sim.stepOnce() }
const op = (name: string, inner = ''): string => `<${name} xmlns="${NS.tptz}"><ProfileToken>profile_1</ProfileToken>${inner}</${name}>`
const vector = (x: number, y: number, z: number, xy = '', zs = ''): string =>
  `<tt:PanTilt x="${x}" y="${y}"${xy === '' ? '' : ` space="${xy}"`}/><tt:Zoom x="${z}"${zs === '' ? '' : ` space="${zs}"`}/>`

async function status(r: DeviceRig): Promise<{ x: number, y: number, zoom: number, panTilt: string, zoomStatus: string }> {
  const s = responseBody(await soap(r, PTZ, op('GetStatus')))
  const pt = find(find(s, 'Position')!, 'PanTilt')!
  const z = find(find(s, 'Position')!, 'Zoom')!
  const ms = find(s, 'MoveStatus')!
  return { x: Number(attribute(pt, 'x')), y: Number(attribute(pt, 'y')), zoom: Number(attribute(z, 'x')), panTilt: find(ms, 'PanTilt')!.text, zoomStatus: find(ms, 'Zoom')!.text }
}

describe('PTZ service', () => {
  it('describes the node, the configuration and its options with generic and degree spaces', async () => {
    const r = await rig()
    const nodes = responseBody(await soap(r, PTZ, `<GetNodes xmlns="${NS.tptz}"/>`))
    expect(attribute(find(nodes, 'PTZNode')!, 'token')).toBe('ptz_node_1')
    expect(find(nodes, 'MaximumNumberOfPresets')?.text).toBe('32')
    const uris = findAll(nodes, 'URI').map(u => u.text)
    expect(uris).toContain(SPACES.absPanTiltDegrees)
    expect(uris).toContain(SPACES.velPanTiltGeneric)
    expect(faultCodes(await soap(r, PTZ, `<GetNode xmlns="${NS.tptz}"><NodeToken>x</NodeToken></GetNode>`))).toContain('ter:NoEntity')
    const configs = responseBody(await soap(r, PTZ, `<GetConfigurations xmlns="${NS.tptz}"/>`))
    expect(find(configs, 'DefaultPTZTimeout')?.text).toBe('PT10S')
    const options = responseBody(await soap(r, PTZ, `<GetConfigurationOptions xmlns="${NS.tptz}"><ConfigurationToken>ptzc_1</ConfigurationToken></GetConfigurationOptions>`))
    const degrees = findAll(options, 'AbsolutePanTiltPositionSpace').find(s => find(s, 'URI')?.text === SPACES.absPanTiltDegrees)!
    expect(find(find(degrees, 'XRange')!, 'Max')?.text).toBe('170')
    expect(find(find(degrees, 'YRange')!, 'Min')?.text).toBe('-70')
    expect(find(find(options, 'PTZTimeout')!, 'Max')?.text).toBe('PT600S')
  })

  it('AbsoluteMove in the generic space moves the world camera; GetStatus reports MOVING then IDLE', async () => {
    const r = await rig()
    expect((await soap(r, PTZ, op('AbsoluteMove', `<Position>${vector(0.5, 0, 0.5)}</Position>`))).status).toBe(200)
    expect(await status(r)).toMatchObject({ panTilt: 'MOVING', zoomStatus: 'MOVING' })
    r.sim.world.advanceTo(r.sim.world.timeSec + 5)
    const s = await status(r)
    expect(s).toMatchObject({ panTilt: 'IDLE', zoomStatus: 'IDLE' })
    expect(s.x).toBeCloseTo(0.5, 5)
    expect(s.y).toBeCloseTo(0, 5)
    expect(s.zoom).toBeCloseTo(0.5, 5)
    expect(camera(r).pan).toBeCloseTo(85, 5)
    expect(camera(r).tilt).toBeCloseTo(30, 5)
    expect(camera(r).hfov).toBeCloseTo(34, 5)
  })

  it('AbsoluteMove in degrees and field of view; out-of-range and unknown spaces give faults', async () => {
    const r = await rig()
    await soap(r, PTZ, op('AbsoluteMove', `<Position>${vector(-40, -20, 10, SPACES.absPanTiltDegrees, SPACES.absZoomFovDegrees)}</Position>`))
    r.sim.world.advanceTo(r.sim.world.timeSec + 5)
    expect([camera(r).pan, camera(r).tilt, camera(r).hfov]).toEqual([-40, 20, 10])
    expect(faultCodes(await soap(r, PTZ, op('AbsoluteMove', `<Position>${vector(1.5, 0, 0)}</Position>`)))).toEqual(['env:Sender', 'ter:InvalidArgVal', 'ter:InvalidPosition'])
    expect(faultCodes(await soap(r, PTZ, op('AbsoluteMove', `<Position>${vector(0, 0, 0, 'urn:x')}</Position>`)))).toContain('ter:SpaceNotSupported')
    expect(faultCodes(await soap(r, PTZ, op('AbsoluteMove', `<Position><tt:PanTilt x="abc" y="0"/></Position>`)))).toContain('ter:InvalidPosition')
    expect(faultCodes(await soap(r, PTZ, `<AbsoluteMove xmlns="${NS.tptz}"><ProfileToken>nope</ProfileToken><Position>${vector(0, 0, 0)}</Position></AbsoluteMove>`))).toContain('ter:NoProfile')
  })

  it('RelativeMove adds a generic translation and clamps at the limits', async () => {
    const r = await rig()
    const before = camera(r).pan
    await soap(r, PTZ, op('RelativeMove', `<Translation><tt:PanTilt x="0.1" y="0"/></Translation>`))
    r.sim.world.advanceTo(r.sim.world.timeSec + 5)
    expect(camera(r).pan).toBeCloseTo(before + 17, 5)
    await soap(r, PTZ, op('RelativeMove', `<Translation><tt:PanTilt x="1" y="0"/></Translation>`))
    r.sim.world.advanceTo(r.sim.world.timeSec + 10)
    expect(camera(r).pan).toBe(170)
    expect(faultCodes(await soap(r, PTZ, op('RelativeMove', `<Translation><tt:PanTilt x="2" y="0"/></Translation>`)))).toContain('ter:InvalidTranslation')
  })

  it('ContinuousMove runs until its Timeout; Stop ends it at once', async () => {
    const r = await rig()
    const pan0 = camera(r).pan
    await soap(r, PTZ, op('ContinuousMove', `<Velocity><tt:PanTilt x="0.5" y="0"/></Velocity><Timeout>PT1S</Timeout>`))
    expect((await status(r)).panTilt).toBe('MOVING')
    r.sim.world.advanceTo(r.sim.world.timeSec + 3)
    // 0.5 x 60 deg/s during 1 s.
    expect(camera(r).pan).toBeCloseTo(pan0 + 30, 0)
    expect((await status(r)).panTilt).toBe('IDLE')
    await soap(r, PTZ, op('ContinuousMove', `<Velocity><tt:PanTilt x="-1" y="1"/><tt:Zoom x="1"/></Velocity><Timeout>PT30S</Timeout>`))
    r.sim.world.advanceTo(r.sim.world.timeSec + 1 / TICK_HZ * 3)
    await soap(r, PTZ, op('Stop', '<PanTilt>true</PanTilt><Zoom>false</Zoom>'))
    expect(await status(r)).toMatchObject({ panTilt: 'IDLE', zoomStatus: 'MOVING' })
    await soap(r, PTZ, op('Stop'))
    expect(await status(r)).toMatchObject({ panTilt: 'IDLE', zoomStatus: 'IDLE' })
    expect(faultCodes(await soap(r, PTZ, op('ContinuousMove', `<Velocity><tt:PanTilt x="0.5" y="0"/></Velocity><Timeout>PT900S</Timeout>`)))).toContain('ter:TimeoutNotSupported')
    expect(faultCodes(await soap(r, PTZ, op('ContinuousMove', `<Velocity><tt:PanTilt x="1.5" y="0"/></Velocity>`)))).toContain('ter:InvalidVelocity')
  })

  it('stores, lists, recalls and removes presets in memory, with limits', async () => {
    const r = await rig()
    const set = responseBody(await soap(r, PTZ, op('SetPreset', '<PresetName>Acceso norte</PresetName>')))
    expect(find(set, 'PresetToken')?.text).toBe('1')
    expect(faultCodes(await soap(r, PTZ, op('SetPreset', '<PresetName>Acceso norte</PresetName>')))).toContain('ter:PresetExist')
    expect(faultCodes(await soap(r, PTZ, op('SetPreset', '<PresetName>bad&lt;name</PresetName>')))).toContain('ter:InvalidPresetName')
    const home = { pan: camera(r).pan, tilt: camera(r).tilt }
    await soap(r, PTZ, op('AbsoluteMove', `<Position>${vector(0.9, 0.9, 0.9)}</Position>`))
    expect(faultCodes(await soap(r, PTZ, op('SetPreset', '<PresetName>moving</PresetName>')))).toContain('ter:MovingPTZ')
    r.sim.world.advanceTo(r.sim.world.timeSec + 10)
    const list = responseBody(await soap(r, PTZ, op('GetPresets')))
    expect(findAll(list, 'Preset').map(p => [attribute(p, 'token'), find(p, 'Name')?.text])).toEqual([['1', 'Acceso norte']])
    await soap(r, PTZ, op('GotoPreset', '<PresetToken>1</PresetToken>'))
    r.sim.world.advanceTo(r.sim.world.timeSec + 10)
    expect(camera(r).pan).toBeCloseTo(home.pan, 5)
    expect(camera(r).tilt).toBeCloseTo(home.tilt, 5)
    expect(faultCodes(await soap(r, PTZ, op('GotoPreset', '<PresetToken>7</PresetToken>')))).toContain('ter:NoToken')
    for (let i = 2; i <= 32; i++) await soap(r, PTZ, op('SetPreset', `<PresetName>p${i}</PresetName>`))
    expect(faultCodes(await soap(r, PTZ, op('SetPreset', '<PresetName>p33</PresetName>')))).toEqual(['env:Receiver', 'ter:Action', 'ter:TooManyPresets'])
    expect((await soap(r, PTZ, op('RemovePreset', '<PresetToken>5</PresetToken>'))).status).toBe(200)
    expect(faultCodes(await soap(r, PTZ, op('RemovePreset', '<PresetToken>5</PresetToken>')))).toContain('ter:NoToken')
    expect(find(responseBody(await soap(r, PTZ, op('SetPreset', '<PresetName>again</PresetName>'))), 'PresetToken')?.text).toBe('5')
  })

  it('goes to the home position (initial pose, or the one set with SetHomePosition)', async () => {
    const r = await rig()
    const initial = r.sim.scenario.cameras.find(c => c.id === 'p01-ptz1')!
    await soap(r, PTZ, op('AbsoluteMove', `<Position>${vector(-0.5, 0.2, 0.3)}</Position>`))
    r.sim.world.advanceTo(r.sim.world.timeSec + 10)
    await soap(r, PTZ, op('GotoHomePosition'))
    r.sim.world.advanceTo(r.sim.world.timeSec + 10)
    expect([camera(r).pan, camera(r).tilt, camera(r).hfov]).toEqual([initial.pan, initial.tilt, initial.hfov])
    await soap(r, PTZ, op('AbsoluteMove', `<Position>${vector(-0.5, 0.2, 0.3)}</Position>`))
    r.sim.world.advanceTo(r.sim.world.timeSec + 10)
    const set = { pan: camera(r).pan, tilt: camera(r).tilt }
    await soap(r, PTZ, op('SetHomePosition'))
    await soap(r, PTZ, op('AbsoluteMove', `<Position>${vector(0, 0, 0)}</Position>`))
    steps(r, 150)
    await soap(r, PTZ, op('GotoHomePosition'))
    steps(r, 150)
    expect(camera(r).pan).toBeCloseTo(set.pan, 5)
    expect(camera(r).tilt).toBeCloseTo(set.tilt, 5)
  })
})

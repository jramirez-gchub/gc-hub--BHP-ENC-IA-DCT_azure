/**
 * ONVIF PTZ service (ver20/ptz/wsdl). Every move goes to the world camera through `World.ptz*`.
 * Spaces: generic position, translation, velocity and speed spaces; pan/tilt in degrees and the field of
 * view in degrees as extra absolute spaces (see `ptz-map.ts`). Presets live in memory per camera.
 */
import { TICK_HZ } from '../world/types.ts'
import type { Camera } from '../world/types.ts'
import { parseBoolean, PTZ_NODE_TOKEN, readVector, requireProfile, token } from './context.ts'
import type { OpContext, Operation, PtzVector } from './context.ts'
import { ptzCapabilities } from './device-service.ts'
import { MAX_PRESETS, PTZ_CONFIG_TOKEN } from './devices.ts'
import { degreeRanges, genericToPose, poseToGeneric, SPACES, translate, velocityToWorld } from './ptz-map.ts'
import type { Pose } from './ptz-map.ts'
import { faults, NS, SoapFault } from './soap.ts'
import { formatDuration, parseDuration, isoUtc } from './time.ts'
import { child, el, textOf } from './xml.ts'
import type { XmlFragment } from './xml.ts'

export const DEFAULT_PTZ_TIMEOUT_MS = 10_000
export const MAX_PTZ_TIMEOUT_MS = 600_000
const MIN_PTZ_TIMEOUT_MS = 100

const range = (name: string, min: number, max: number): XmlFragment => el(name, null, el('tt:Min', null, min), el('tt:Max', null, max))
const space2 = (name: string, uri: string, x: [number, number], y: [number, number]): XmlFragment =>
  el(name, null, el('tt:URI', null, uri), range('tt:XRange', x[0], x[1]), range('tt:YRange', y[0], y[1]))
const space1 = (name: string, uri: string, x: [number, number]): XmlFragment =>
  el(name, null, el('tt:URI', null, uri), range('tt:XRange', x[0], x[1]))

function camera(ctx: OpContext): Readonly<Camera> {
  const cam = ctx.devices.world.getCamera(ctx.cameraId)
  if (cam === undefined) throw new SoapFault('Receiver', ['Action', 'NoEntity'], 'Camera not available')
  return cam
}

function supportedSpaces(ctx: OpContext, name: string): XmlFragment {
  const r = degreeRanges(camera(ctx).limits)
  return el(name, null,
    space2('tt:AbsolutePanTiltPositionSpace', SPACES.absPanTiltGeneric, [-1, 1], [-1, 1]),
    space2('tt:AbsolutePanTiltPositionSpace', SPACES.absPanTiltDegrees, r.pan, r.elevation),
    space1('tt:AbsoluteZoomPositionSpace', SPACES.absZoomGeneric, [0, 1]),
    space1('tt:AbsoluteZoomPositionSpace', SPACES.absZoomFovDegrees, r.fov),
    space2('tt:RelativePanTiltTranslationSpace', SPACES.relPanTiltGeneric, [-1, 1], [-1, 1]),
    space1('tt:RelativeZoomTranslationSpace', SPACES.relZoomGeneric, [-1, 1]),
    space2('tt:ContinuousPanTiltVelocitySpace', SPACES.velPanTiltGeneric, [-1, 1], [-1, 1]),
    space1('tt:ContinuousZoomVelocitySpace', SPACES.velZoomGeneric, [-1, 1]),
    space1('tt:PanTiltSpeedSpace', SPACES.speedPanTiltGeneric, [0, 1]),
    space1('tt:ZoomSpeedSpace', SPACES.speedZoomGeneric, [0, 1]),
  )
}

function node(ctx: OpContext): XmlFragment {
  return el('tptz:PTZNode', { token: PTZ_NODE_TOKEN, FixedHomePosition: false, GeoMove: false },
    el('tt:Name', null, 'PTZ'),
    supportedSpaces(ctx, 'tt:SupportedPTZSpaces'),
    el('tt:MaximumNumberOfPresets', null, MAX_PRESETS),
    el('tt:HomeSupported', null, true),
  )
}

/** PTZ configuration of the profile. `name` is the element name of the caller (Media1, Media2 or PTZ). */
export function ptzConfiguration(ctx: OpContext, name: string): XmlFragment {
  return el(name, { token: PTZ_CONFIG_TOKEN },
    el('tt:Name', null, 'PTZ'),
    el('tt:UseCount', null, 1),
    el('tt:NodeToken', null, PTZ_NODE_TOKEN),
    // The schema element name has this spelling ("Pant").
    el('tt:DefaultAbsolutePantTiltPositionSpace', null, SPACES.absPanTiltGeneric),
    el('tt:DefaultAbsoluteZoomPositionSpace', null, SPACES.absZoomGeneric),
    el('tt:DefaultRelativePanTiltTranslationSpace', null, SPACES.relPanTiltGeneric),
    el('tt:DefaultRelativeZoomTranslationSpace', null, SPACES.relZoomGeneric),
    el('tt:DefaultContinuousPanTiltVelocitySpace', null, SPACES.velPanTiltGeneric),
    el('tt:DefaultContinuousZoomVelocitySpace', null, SPACES.velZoomGeneric),
    el('tt:DefaultPTZSpeed', null,
      el('tt:PanTilt', { x: 1, y: 1, space: SPACES.speedPanTiltGeneric }),
      el('tt:Zoom', { x: 1, space: SPACES.speedZoomGeneric }),
    ),
    el('tt:DefaultPTZTimeout', null, formatDuration(DEFAULT_PTZ_TIMEOUT_MS)),
    el('tt:PanTiltLimits', null, space2('tt:Range', SPACES.absPanTiltGeneric, [-1, 1], [-1, 1])),
    el('tt:ZoomLimits', null, space1('tt:Range', SPACES.absZoomGeneric, [0, 1])),
  )
}

function positionVector(name: string, position: { x: number, y: number, zoom: number }): XmlFragment {
  return el(name, null,
    el('tt:PanTilt', { x: position.x, y: position.y, space: SPACES.absPanTiltGeneric }),
    el('tt:Zoom', { x: position.zoom, space: SPACES.absZoomGeneric }),
  )
}

function currentPose(cam: Readonly<Camera>): Pose {
  return { pan: cam.pan, tilt: cam.tilt, hfov: cam.hfov }
}

function moveStatus(cam: Readonly<Camera>): { panTilt: 'IDLE' | 'MOVING', zoom: 'IDLE' | 'MOVING' } {
  const m = cam.motion
  if (m === null) return { panTilt: 'IDLE', zoom: 'IDLE' }
  if (m.kind === 'continuous') {
    return { panTilt: m.panVel !== 0 || m.tiltVel !== 0 ? 'MOVING' : 'IDLE', zoom: m.zoomVel !== 0 ? 'MOVING' : 'IDLE' }
  }
  return { panTilt: m.pan !== cam.pan || m.tilt !== cam.tilt ? 'MOVING' : 'IDLE', zoom: m.hfov !== cam.hfov ? 'MOVING' : 'IDLE' }
}

function profile(ctx: OpContext): void {
  requireProfile(child(ctx.operation, NS.tptz, 'ProfileToken'))
}

function checkSpeed(vector: PtzVector): void {
  const pt = vector.panTilt
  const z = vector.zoom
  if (pt !== undefined) {
    if (pt.space !== undefined && pt.space !== SPACES.speedPanTiltGeneric) throw faults.invalidArg('SpaceNotSupported', 'Speed space not supported')
    if (pt.x < 0 || pt.x > 1 || pt.y < 0 || pt.y > 1) throw faults.invalidArg('InvalidSpeed', 'Speed out of range')
  }
  if (z !== undefined) {
    if (z.space !== undefined && z.space !== SPACES.speedZoomGeneric) throw faults.invalidArg('SpaceNotSupported', 'Speed space not supported')
    if (z.x < 0 || z.x > 1) throw faults.invalidArg('InvalidSpeed', 'Speed out of range')
  }
}

// ------------------------------------------------------------------ operations

function getStatus(ctx: OpContext): XmlFragment {
  profile(ctx)
  const cam = camera(ctx)
  const status = moveStatus(cam)
  return el('tptz:GetStatusResponse', null,
    el('tptz:PTZStatus', null,
      positionVector('tt:Position', poseToGeneric(currentPose(cam), cam.limits)),
      el('tt:MoveStatus', null, el('tt:PanTilt', null, status.panTilt), el('tt:Zoom', null, status.zoom)),
      el('tt:UtcTime', null, isoUtc(ctx.devices.deviceNow(ctx.cameraId))),
    ),
  )
}

function absoluteMove(ctx: OpContext): XmlFragment {
  profile(ctx)
  const cam = camera(ctx)
  const position = child(ctx.operation, NS.tptz, 'Position')
  if (position === undefined) throw faults.invalidArg('InvalidPosition', 'Position is required')
  const v = readVector(position, NS.tt, 'InvalidPosition')
  checkSpeed(readVector(child(ctx.operation, NS.tptz, 'Speed'), NS.tt, 'InvalidSpeed'))
  const limits = cam.limits
  const generic = poseToGeneric(currentPose(cam), limits)
  const target: Pose = genericToPose(generic, limits)
  if (v.panTilt !== undefined) {
    const { x, y, space } = v.panTilt
    if (space === undefined || space === SPACES.absPanTiltGeneric) {
      if (Math.abs(x) > 1 || Math.abs(y) > 1) throw faults.invalidArg('InvalidPosition', 'Position out of range')
      const p = genericToPose({ x, y, zoom: generic.zoom }, limits)
      target.pan = p.pan
      target.tilt = p.tilt
    }
    else if (space === SPACES.absPanTiltDegrees) {
      if (x < limits.panMin || x > limits.panMax || -y < limits.tiltMin || -y > limits.tiltMax) throw faults.invalidArg('InvalidPosition', 'Position out of range')
      target.pan = x
      target.tilt = -y
    }
    else {
      throw faults.invalidArg('SpaceNotSupported', 'Position space not supported')
    }
  }
  if (v.zoom !== undefined) {
    const { x, space } = v.zoom
    if (space === undefined || space === SPACES.absZoomGeneric) {
      if (x < 0 || x > 1) throw faults.invalidArg('InvalidPosition', 'Zoom out of range')
      target.hfov = genericToPose({ x: 0, y: 0, zoom: x }, limits).hfov
    }
    else if (space === SPACES.absZoomFovDegrees) {
      if (x < limits.hfovMin || x > limits.hfovMax) throw faults.invalidArg('InvalidPosition', 'Zoom out of range')
      target.hfov = x
    }
    else {
      throw faults.invalidArg('SpaceNotSupported', 'Zoom space not supported')
    }
  }
  if (v.panTilt === undefined) {
    target.pan = cam.pan
    target.tilt = cam.tilt
  }
  if (v.zoom === undefined) target.hfov = cam.hfov
  ctx.devices.movedByCommand(ctx.cameraId)
  ctx.devices.world.ptzAbsolute(ctx.cameraId, target)
  return el('tptz:AbsoluteMoveResponse')
}

function relativeMove(ctx: OpContext): XmlFragment {
  profile(ctx)
  const cam = camera(ctx)
  const translation = child(ctx.operation, NS.tptz, 'Translation')
  if (translation === undefined) throw faults.invalidArg('InvalidTranslation', 'Translation is required')
  const v = readVector(translation, NS.tt, 'InvalidTranslation')
  checkSpeed(readVector(child(ctx.operation, NS.tptz, 'Speed'), NS.tt, 'InvalidSpeed'))
  if (v.panTilt !== undefined && v.panTilt.space !== undefined && v.panTilt.space !== SPACES.relPanTiltGeneric) throw faults.invalidArg('SpaceNotSupported', 'Translation space not supported')
  if (v.zoom !== undefined && v.zoom.space !== undefined && v.zoom.space !== SPACES.relZoomGeneric) throw faults.invalidArg('SpaceNotSupported', 'Translation space not supported')
  const dx = v.panTilt?.x ?? 0
  const dy = v.panTilt?.y ?? 0
  const dz = v.zoom?.x ?? 0
  if (Math.abs(dx) > 1 || Math.abs(dy) > 1 || Math.abs(dz) > 1) throw faults.invalidArg('InvalidTranslation', 'Translation out of range')
  const target = translate(currentPose(cam), { x: dx, y: dy, zoom: dz }, cam.limits)
  ctx.devices.movedByCommand(ctx.cameraId)
  ctx.devices.world.ptzAbsolute(ctx.cameraId, target)
  return el('tptz:RelativeMoveResponse')
}

function continuousMove(ctx: OpContext): XmlFragment {
  profile(ctx)
  camera(ctx)
  const velocity = child(ctx.operation, NS.tptz, 'Velocity')
  if (velocity === undefined) throw faults.invalidArg('InvalidVelocity', 'Velocity is required')
  const v = readVector(velocity, NS.tt, 'InvalidVelocity')
  if (v.panTilt !== undefined && v.panTilt.space !== undefined && v.panTilt.space !== SPACES.velPanTiltGeneric) throw faults.invalidArg('SpaceNotSupported', 'Velocity space not supported')
  if (v.zoom !== undefined && v.zoom.space !== undefined && v.zoom.space !== SPACES.velZoomGeneric) throw faults.invalidArg('SpaceNotSupported', 'Velocity space not supported')
  const x = v.panTilt?.x ?? 0
  const y = v.panTilt?.y ?? 0
  const zoom = v.zoom?.x ?? 0
  if (Math.abs(x) > 1 || Math.abs(y) > 1 || Math.abs(zoom) > 1) throw faults.invalidArg('InvalidVelocity', 'Velocity out of range')
  const timeoutText = textOf(child(ctx.operation, NS.tptz, 'Timeout'))
  const timeoutMs = timeoutText === undefined ? DEFAULT_PTZ_TIMEOUT_MS : parseDuration(timeoutText)
  if (timeoutMs === null || timeoutMs < MIN_PTZ_TIMEOUT_MS || timeoutMs > MAX_PTZ_TIMEOUT_MS) throw faults.invalidArg('TimeoutNotSupported', 'Timeout out of range')
  ctx.devices.movedByCommand(ctx.cameraId)
  ctx.devices.world.ptzContinuous(ctx.cameraId, velocityToWorld({ x, y, zoom }), timeoutMs / 1000)
  return el('tptz:ContinuousMoveResponse')
}

function stop(ctx: OpContext): XmlFragment {
  profile(ctx)
  const cam = camera(ctx)
  const panTiltText = textOf(child(ctx.operation, NS.tptz, 'PanTilt'))
  const zoomText = textOf(child(ctx.operation, NS.tptz, 'Zoom'))
  // Both default to true when absent.
  const stopPanTilt = panTiltText === undefined ? true : parseBoolean(panTiltText, 'InvalidArgs')
  const stopZoom = zoomText === undefined ? true : parseBoolean(zoomText, 'InvalidArgs')
  const world = ctx.devices.world
  const m = cam.motion
  ctx.devices.movedByCommand(ctx.cameraId)
  if (m === null || (stopPanTilt && stopZoom)) {
    world.ptzStop(ctx.cameraId)
  }
  else if (stopPanTilt || stopZoom) {
    // The world has no per-axis stop: keep the other axis moving.
    if (m.kind === 'continuous') {
      const remainingSec = Math.max(1 / TICK_HZ, (m.endTick - world.tick) / TICK_HZ)
      world.ptzContinuous(ctx.cameraId, {
        panVel: stopPanTilt ? 0 : m.panVel,
        tiltVel: stopPanTilt ? 0 : m.tiltVel,
        zoomVel: stopZoom ? 0 : m.zoomVel,
      }, remainingSec)
    }
    else {
      world.ptzAbsolute(ctx.cameraId, {
        pan: stopPanTilt ? cam.pan : m.pan,
        tilt: stopPanTilt ? cam.tilt : m.tilt,
        hfov: stopZoom ? cam.hfov : m.hfov,
      })
    }
  }
  return el('tptz:StopResponse')
}

const PRESET_NAME = /^[\p{L}\p{N} ._-]{1,64}$/u

function getPresets(ctx: OpContext): XmlFragment {
  profile(ctx)
  const cam = camera(ctx)
  return el('tptz:GetPresetsResponse', null,
    ...ctx.devices.presets(ctx.cameraId).map(p => el('tptz:Preset', { token: p.token },
      el('tt:Name', null, p.name),
      positionVector('tt:PTZPosition', poseToGeneric(p.pose, cam.limits)),
    )),
  )
}

function setPreset(ctx: OpContext): XmlFragment {
  profile(ctx)
  const cam = camera(ctx)
  const nameText = textOf(child(ctx.operation, NS.tptz, 'PresetName'))
  const tokenElement = child(ctx.operation, NS.tptz, 'PresetToken')
  const presetToken = tokenElement === undefined ? undefined : token(tokenElement)
  if (nameText !== undefined && !PRESET_NAME.test(nameText)) throw faults.invalidArg('InvalidPresetName', 'Invalid preset name')
  if (cam.motion !== null) throw faults.action('MovingPTZ', 'Preset cannot be set while the PTZ unit is moving')
  const result = ctx.devices.setPreset(ctx.cameraId, currentPose(cam), nameText, presetToken)
  if (result === 'no_token') throw faults.invalidArg('NoToken', 'The preset token does not exist')
  if (result === 'name_exists') throw faults.invalidArg('PresetExist', 'A preset with this name exists')
  if (result === 'full') throw faults.action('TooManyPresets', 'Maximum number of presets reached')
  return el('tptz:SetPresetResponse', null, el('tptz:PresetToken', null, result.token))
}

function gotoPreset(ctx: OpContext): XmlFragment {
  profile(ctx)
  camera(ctx)
  const presetToken = token(child(ctx.operation, NS.tptz, 'PresetToken'))
  checkSpeed(readVector(child(ctx.operation, NS.tptz, 'Speed'), NS.tt, 'InvalidSpeed'))
  if (!ctx.devices.gotoPreset(ctx.cameraId, presetToken)) throw faults.invalidArg('NoToken', 'The preset token does not exist')
  return el('tptz:GotoPresetResponse')
}

function removePreset(ctx: OpContext): XmlFragment {
  profile(ctx)
  camera(ctx)
  const presetToken = token(child(ctx.operation, NS.tptz, 'PresetToken'))
  if (!ctx.devices.removePreset(ctx.cameraId, presetToken)) throw faults.invalidArg('NoToken', 'The preset token does not exist')
  return el('tptz:RemovePresetResponse')
}

function gotoHome(ctx: OpContext): XmlFragment {
  profile(ctx)
  camera(ctx)
  checkSpeed(readVector(child(ctx.operation, NS.tptz, 'Speed'), NS.tt, 'InvalidSpeed'))
  ctx.devices.movedByCommand(ctx.cameraId)
  ctx.devices.world.ptzAbsolute(ctx.cameraId, ctx.devices.home(ctx.cameraId))
  return el('tptz:GotoHomePositionResponse')
}

function setHome(ctx: OpContext): XmlFragment {
  profile(ctx)
  const cam = camera(ctx)
  ctx.devices.setHome(ctx.cameraId, currentPose(cam))
  return el('tptz:SetHomePositionResponse')
}

function nodeToken(ctx: OpContext): void {
  if (textOf(child(ctx.operation, NS.tptz, 'NodeToken')) !== PTZ_NODE_TOKEN) throw faults.invalidArg('NoEntity', 'No such PTZ node')
}

function configToken(ctx: OpContext, name: string): void {
  if (textOf(child(ctx.operation, NS.tptz, name)) !== PTZ_CONFIG_TOKEN) throw faults.invalidArg('NoConfig', 'No such configuration')
}

export const PTZ_OPERATIONS: readonly Operation[] = [
  { ns: NS.tptz, local: 'GetServiceCapabilities', services: ['ptz'], handler: () => el('tptz:GetServiceCapabilitiesResponse', null, ptzCapabilities()) },
  { ns: NS.tptz, local: 'GetNodes', services: ['ptz'], handler: ctx => el('tptz:GetNodesResponse', null, node(ctx)) },
  { ns: NS.tptz, local: 'GetNode', services: ['ptz'], handler: (ctx) => { nodeToken(ctx); return el('tptz:GetNodeResponse', null, node(ctx)) } },
  { ns: NS.tptz, local: 'GetConfigurations', services: ['ptz'], handler: ctx => el('tptz:GetConfigurationsResponse', null, ptzConfiguration(ctx, 'tptz:PTZConfiguration')) },
  {
    ns: NS.tptz, local: 'GetConfiguration', services: ['ptz'], handler: (ctx) => {
      configToken(ctx, 'PTZConfigurationToken')
      return el('tptz:GetConfigurationResponse', null, ptzConfiguration(ctx, 'tptz:PTZConfiguration'))
    },
  },
  {
    ns: NS.tptz, local: 'GetConfigurationOptions', services: ['ptz'], handler: (ctx) => {
      configToken(ctx, 'ConfigurationToken')
      return el('tptz:GetConfigurationOptionsResponse', null,
        el('tptz:PTZConfigurationOptions', null,
          supportedSpaces(ctx, 'tt:Spaces'),
          el('tt:PTZTimeout', null, el('tt:Min', null, formatDuration(MIN_PTZ_TIMEOUT_MS)), el('tt:Max', null, formatDuration(MAX_PTZ_TIMEOUT_MS))),
        ),
      )
    },
  },
  { ns: NS.tptz, local: 'GetStatus', services: ['ptz'], handler: getStatus },
  { ns: NS.tptz, local: 'AbsoluteMove', services: ['ptz'], handler: absoluteMove },
  { ns: NS.tptz, local: 'RelativeMove', services: ['ptz'], handler: relativeMove },
  { ns: NS.tptz, local: 'ContinuousMove', services: ['ptz'], handler: continuousMove },
  { ns: NS.tptz, local: 'Stop', services: ['ptz'], handler: stop },
  { ns: NS.tptz, local: 'GetPresets', services: ['ptz'], handler: getPresets },
  { ns: NS.tptz, local: 'SetPreset', services: ['ptz'], handler: setPreset },
  { ns: NS.tptz, local: 'GotoPreset', services: ['ptz'], handler: gotoPreset },
  { ns: NS.tptz, local: 'RemovePreset', services: ['ptz'], handler: removePreset },
  { ns: NS.tptz, local: 'GotoHomePosition', services: ['ptz'], handler: gotoHome },
  { ns: NS.tptz, local: 'SetHomePosition', services: ['ptz'], handler: setHome },
]

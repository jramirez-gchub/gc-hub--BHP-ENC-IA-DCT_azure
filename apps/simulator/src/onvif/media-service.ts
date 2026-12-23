/**
 * ONVIF Media2 (ver20/media/wsdl, Profile T) and the Media1 subset (ver10/media/wsdl) that common clients call first.
 * One H.264 profile per camera. The stream URI points to the site media server and never carries credentials.
 */
import { PROFILE_TOKEN, requireProfile, VIDEO_ENCODER_CONFIG_TOKEN, VIDEO_SOURCE_CONFIG_TOKEN } from './context.ts'
import type { OpContext, Operation } from './context.ts'
import { hasPtz, media1Capabilities, media2Capabilities } from './device-service.ts'
import { VIDEO_SOURCE_TOKEN } from './devices.ts'
import { ptzConfiguration } from './ptz-service.ts'
import { faults, NS, SoapFault } from './soap.ts'
import { child, childrenNamed, el, textOf } from './xml.ts'
import type { XmlFragment } from './xml.ts'

export function streamUri(ctx: OpContext): string {
  return `${ctx.settings.rtspBase}/${ctx.cameraId}`
}

function videoSourceConfigurationBody(ctx: OpContext): XmlFragment[] {
  return [
    el('tt:Name', null, 'VideoSource'),
    el('tt:UseCount', null, 1),
    el('tt:SourceToken', null, VIDEO_SOURCE_TOKEN),
    el('tt:Bounds', { x: 0, y: 0, width: ctx.settings.width, height: ctx.settings.height }),
  ]
}

function resolution(ctx: OpContext): XmlFragment {
  return el('tt:Resolution', null, el('tt:Width', null, ctx.settings.width), el('tt:Height', null, ctx.settings.height))
}

// ------------------------------------------------------------------ Media2

function media2Profile(ctx: OpContext, types: readonly string[]): XmlFragment {
  const want = (type: string): boolean => types.includes('All') || types.includes(type)
  return el('tr2:Profiles', { token: PROFILE_TOKEN, fixed: true },
    el('tr2:Name', null, 'main'),
    el('tr2:Configurations', null,
      want('VideoSource') ? el('tr2:VideoSource', { token: VIDEO_SOURCE_CONFIG_TOKEN }, ...videoSourceConfigurationBody(ctx)) : null,
      want('VideoEncoder')
        ? el('tr2:VideoEncoder', { token: VIDEO_ENCODER_CONFIG_TOKEN, GovLength: ctx.settings.fps, Profile: 'Baseline' },
          el('tt:Name', null, 'H264'),
          el('tt:UseCount', null, 1),
          el('tt:Encoding', null, 'H264'),
          resolution(ctx),
          el('tt:RateControl', { ConstantBitRate: false },
            el('tt:FrameRateLimit', null, ctx.settings.fps),
            el('tt:BitrateLimit', null, ctx.settings.bitrateKbps),
          ),
          el('tt:Quality', null, 5),
        )
        : null,
      want('PTZ') && hasPtz(ctx) ? ptzConfiguration(ctx, 'tr2:PTZ') : null,
    ),
  )
}

const MEDIA2_TYPES = new Set(['All', 'VideoSource', 'VideoEncoder', 'AudioSource', 'AudioEncoder', 'PTZ', 'Analytics', 'Metadata', 'AudioOutput', 'AudioDecoder'])

function media2GetProfiles(ctx: OpContext): XmlFragment {
  const tokenText = textOf(child(ctx.operation, NS.tr2, 'Token'))
  if (tokenText !== undefined && tokenText !== PROFILE_TOKEN) throw faults.invalidArg('NoProfile', 'The requested profile token does not exist')
  const types = childrenNamed(ctx.operation, NS.tr2, 'Type').map(t => t.text.trim())
  for (const type of types) if (!MEDIA2_TYPES.has(type)) throw faults.invalidArg('InvalidArgs', 'Unknown configuration type')
  return el('tr2:GetProfilesResponse', null, media2Profile(ctx, types))
}

function media2GetStreamUri(ctx: OpContext): XmlFragment {
  const protocol = textOf(child(ctx.operation, NS.tr2, 'Protocol'))
  requireProfile(child(ctx.operation, NS.tr2, 'ProfileToken'))
  // The media server accepts RTSP with interleaved TCP only.
  if (protocol !== 'RTSP') throw faults.invalidArg('InvalidStreamSetup', 'Only the RTSP protocol (RTP over RTSP/TCP) is supported')
  return el('tr2:GetStreamUriResponse', null, el('tr2:Uri', null, streamUri(ctx)))
}

function media2GetVideoSourceConfigurations(ctx: OpContext): XmlFragment {
  const configToken = textOf(child(ctx.operation, NS.tr2, 'ConfigurationToken'))
  if (configToken !== undefined && configToken !== VIDEO_SOURCE_CONFIG_TOKEN) throw faults.invalidArg('NoConfig', 'The configuration does not exist')
  const profile = textOf(child(ctx.operation, NS.tr2, 'ProfileToken'))
  if (profile !== undefined && profile !== PROFILE_TOKEN) throw faults.invalidArg('NoProfile', 'The requested profile token does not exist')
  return el('tr2:GetVideoSourceConfigurationsResponse', null,
    el('tr2:Configurations', { token: VIDEO_SOURCE_CONFIG_TOKEN }, ...videoSourceConfigurationBody(ctx)))
}

// ------------------------------------------------------------------ Media1

function media1Profile(ctx: OpContext, name: 'trt:Profiles' | 'trt:Profile'): XmlFragment {
  return el(name, { token: PROFILE_TOKEN, fixed: true },
    el('tt:Name', null, 'main'),
    el('tt:VideoSourceConfiguration', { token: VIDEO_SOURCE_CONFIG_TOKEN }, ...videoSourceConfigurationBody(ctx)),
    el('tt:VideoEncoderConfiguration', { token: VIDEO_ENCODER_CONFIG_TOKEN },
      el('tt:Name', null, 'H264'),
      el('tt:UseCount', null, 1),
      el('tt:Encoding', null, 'H264'),
      resolution(ctx),
      el('tt:Quality', null, 5),
      el('tt:RateControl', null,
        el('tt:FrameRateLimit', null, ctx.settings.fps),
        el('tt:EncodingInterval', null, 1),
        el('tt:BitrateLimit', null, ctx.settings.bitrateKbps),
      ),
      el('tt:H264', null, el('tt:GovLength', null, ctx.settings.fps), el('tt:H264Profile', null, 'Baseline')),
      el('tt:Multicast', null,
        el('tt:Address', null, el('tt:Type', null, 'IPv4'), el('tt:IPv4Address', null, '0.0.0.0')),
        el('tt:Port', null, 0), el('tt:TTL', null, 0), el('tt:AutoStart', null, false),
      ),
      el('tt:SessionTimeout', null, 'PT60S'),
    ),
    hasPtz(ctx) ? ptzConfiguration(ctx, 'tt:PTZConfiguration') : null,
  )
}

function media1GetStreamUri(ctx: OpContext): XmlFragment {
  requireProfile(child(ctx.operation, NS.trt, 'ProfileToken'))
  const setup = child(ctx.operation, NS.trt, 'StreamSetup')
  const stream = textOf(child(setup, NS.tt, 'Stream'))
  const protocol = textOf(child(child(setup, NS.tt, 'Transport'), NS.tt, 'Protocol'))
  if (stream !== 'RTP-Unicast' || (protocol !== 'RTSP' && protocol !== 'TCP')) {
    throw faults.invalidArg('InvalidStreamSetup', 'Only RTP-Unicast over RTSP/TCP is supported')
  }
  return el('trt:GetStreamUriResponse', null,
    el('trt:MediaUri', null,
      el('tt:Uri', null, streamUri(ctx)),
      el('tt:InvalidAfterConnect', null, false),
      el('tt:InvalidAfterReboot', null, false),
      el('tt:Timeout', null, 'PT0S'),
    ),
  )
}

function media1GetVideoSources(ctx: OpContext): XmlFragment {
  return el('trt:GetVideoSourcesResponse', null,
    el('trt:VideoSources', { token: VIDEO_SOURCE_TOKEN }, el('tt:Framerate', null, ctx.settings.fps), resolution(ctx)))
}

const snapshotNotSupported = (): never => {
  throw new SoapFault('Receiver', ['ActionNotSupported'], 'Snapshots are not supported by this device')
}

export const MEDIA_OPERATIONS: readonly Operation[] = [
  { ns: NS.tr2, local: 'GetServiceCapabilities', services: ['media'], handler: ctx => el('tr2:GetServiceCapabilitiesResponse', null, media2Capabilities(hasPtz(ctx))) },
  { ns: NS.tr2, local: 'GetProfiles', services: ['media'], handler: media2GetProfiles },
  { ns: NS.tr2, local: 'GetStreamUri', services: ['media'], handler: media2GetStreamUri },
  { ns: NS.tr2, local: 'GetVideoSourceConfigurations', services: ['media'], handler: media2GetVideoSourceConfigurations },
  { ns: NS.tr2, local: 'GetSnapshotUri', services: ['media'], handler: snapshotNotSupported },
  { ns: NS.trt, local: 'GetServiceCapabilities', services: ['media'], handler: () => el('trt:GetServiceCapabilitiesResponse', null, media1Capabilities()) },
  { ns: NS.trt, local: 'GetProfiles', services: ['media'], handler: ctx => el('trt:GetProfilesResponse', null, media1Profile(ctx, 'trt:Profiles')) },
  {
    ns: NS.trt, local: 'GetProfile', services: ['media'], handler: (ctx) => {
      requireProfile(child(ctx.operation, NS.trt, 'ProfileToken'))
      return el('trt:GetProfileResponse', null, media1Profile(ctx, 'trt:Profile'))
    },
  },
  { ns: NS.trt, local: 'GetStreamUri', services: ['media'], handler: media1GetStreamUri },
  { ns: NS.trt, local: 'GetVideoSources', services: ['media'], handler: media1GetVideoSources },
  { ns: NS.trt, local: 'GetSnapshotUri', services: ['media'], handler: snapshotNotSupported },
]

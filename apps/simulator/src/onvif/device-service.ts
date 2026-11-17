/** ONVIF Device service (ver10/device/wsdl): the minimum operation list of the BAP (section 4.4). */
import { serviceUrl } from './context.ts'
import type { OpContext, Operation } from './context.ts'
import { PULLPOINT_LIMITS } from './pullpoint.ts'
import { faults, NS, SoapFault } from './soap.ts'
import { child, el, textOf } from './xml.ts'
import type { XmlFragment } from './xml.ts'

const VERSION = { major: 2, minor: 60 }

const version = (): XmlFragment[] => [el('tds:Version', null, el('tt:Major', null, VERSION.major), el('tt:Minor', null, VERSION.minor))]

function deviceCapabilities(ctx: OpContext): XmlFragment {
  return el('tds:Capabilities', null,
    el('tds:Network', { IPFilter: false, ZeroConfiguration: false, IPVersion6: false, DynDNS: false, Dot11Configuration: false, HostnameFromDHCP: false, NTP: 0 }),
    el('tds:Security', {
      'TLS1.0': false, 'TLS1.1': false, 'TLS1.2': false, 'OnboardKeyGeneration': false, 'AccessPolicyConfig': false, 'DefaultAccessPolicy': false,
      'Dot1X': false, 'RemoteUserHandling': false, 'X.509Token': false, 'SAMLToken': false, 'KerberosToken': false,
      'UsernameToken': ctx.settings.allowWsse, 'HttpDigest': true, 'RELToken': false,
    }),
    el('tds:System', {
      DiscoveryResolve: false, DiscoveryBye: false, RemoteDiscovery: false, SystemBackup: false, SystemLogging: false,
      FirmwareUpgrade: false, HttpFirmwareUpgrade: false, HttpSystemBackup: false, HttpSystemLogging: false, HttpSupportInformation: false,
    }),
  )
}

export function eventCapabilities(): XmlFragment {
  return el('tev:Capabilities', {
    WSSubscriptionPolicySupport: false,
    WSPausableSubscriptionManagerInterfaceSupport: false,
    MaxNotificationProducers: 0,
    MaxPullPoints: PULLPOINT_LIMITS.maxPerCamera,
    PersistentNotificationStorage: false,
  })
}

/** True when the camera has PTZ. A panoramic camera is fixed: no PTZ service, capability or configuration. */
export function hasPtz(ctx: OpContext): boolean {
  return ctx.devices.world.getCamera(ctx.cameraId)?.role !== 'panoramic'
}

export function ptzCapabilities(): XmlFragment {
  return el('tptz:Capabilities', { EFlip: false, Reverse: false, GetCompatibleConfigurations: false, MoveStatus: true, StatusPosition: true })
}

export function media2Capabilities(ptz = true): XmlFragment {
  return el('tr2:Capabilities', { SnapshotUri: false, Rotation: false, VideoSourceMode: false, OSD: false, Mask: false, SourceMask: false },
    el('tr2:ProfileCapabilities', { MaximumNumberOfProfiles: 1, ConfigurationsSupported: ptz ? 'VideoSource VideoEncoder PTZ' : 'VideoSource VideoEncoder' }),
    el('tr2:StreamingCapabilities', { RTSPStreaming: true, RTPMulticast: false, RTP_RTSP_TCP: true, NonAggregateControl: false, AutoStartMulticast: false }),
  )
}

export function media1Capabilities(): XmlFragment {
  return el('trt:Capabilities', { SnapshotUri: false, Rotation: false, VideoSourceMode: false, OSD: false },
    el('trt:ProfileCapabilities', { MaximumNumberOfProfiles: 1 }),
    el('trt:StreamingCapabilities', { RTPMulticast: false, RTP_TCP: false, RTP_RTSP_TCP: true, NonAggregateControl: false, NoRTSPStreaming: false }),
  )
}

function getSystemDateAndTime(ctx: OpContext): XmlFragment {
  const now = new Date(ctx.devices.deviceNow(ctx.cameraId))
  return el('tds:GetSystemDateAndTimeResponse', null,
    el('tds:SystemDateAndTime', null,
      el('tt:DateTimeType', null, 'Manual'),
      el('tt:DaylightSavings', null, false),
      el('tt:TimeZone', null, el('tt:TZ', null, 'UTC0')),
      el('tt:UTCDateTime', null,
        el('tt:Time', null, el('tt:Hour', null, now.getUTCHours()), el('tt:Minute', null, now.getUTCMinutes()), el('tt:Second', null, now.getUTCSeconds())),
        el('tt:Date', null, el('tt:Year', null, now.getUTCFullYear()), el('tt:Month', null, now.getUTCMonth() + 1), el('tt:Day', null, now.getUTCDate())),
      ),
    ),
  )
}

function getDeviceInformation(ctx: OpContext): XmlFragment {
  const id = ctx.settings.identity
  return el('tds:GetDeviceInformationResponse', null,
    el('tds:Manufacturer', null, id.manufacturer),
    el('tds:Model', null, id.model),
    el('tds:FirmwareVersion', null, id.firmwareVersion),
    el('tds:SerialNumber', null, `SIM-${ctx.cameraId.toUpperCase()}`),
    el('tds:HardwareId', null, id.hardwareId),
  )
}

const CATEGORIES = new Set(['All', 'Device', 'Events', 'Media', 'PTZ', 'Analytics', 'Imaging'])

function getCapabilities(ctx: OpContext): XmlFragment {
  const categories = ctx.operation.children.filter(c => c.ns === NS.tds && c.local === 'Category').map(c => c.text.trim())
  for (const category of categories) if (!CATEGORIES.has(category)) throw faults.invalidArg('NoSuchService', 'Unknown category')
  const want = (name: string): boolean => categories.length === 0 || categories.includes('All') || categories.includes(name)
  if (categories.length > 0 && !categories.some(c => c === 'All' || c === 'Device' || c === 'Events' || c === 'Media' || c === 'PTZ')) {
    throw new SoapFault('Receiver', ['ActionNotSupported', 'NoSuchService'], 'The requested service is not supported')
  }
  return el('tds:GetCapabilitiesResponse', null,
    el('tds:Capabilities', null,
      want('Device')
        ? el('tt:Device', null,
          el('tt:XAddr', null, serviceUrl(ctx, 'device')),
          el('tt:Network', null, el('tt:IPFilter', null, false), el('tt:ZeroConfiguration', null, false), el('tt:IPVersion6', null, false), el('tt:DynDNS', null, false)),
          el('tt:System', null,
            el('tt:DiscoveryResolve', null, false), el('tt:DiscoveryBye', null, false), el('tt:RemoteDiscovery', null, false),
            el('tt:SystemBackup', null, false), el('tt:SystemLogging', null, false), el('tt:FirmwareUpgrade', null, false),
            el('tt:SupportedVersions', null, el('tt:Major', null, VERSION.major), el('tt:Minor', null, VERSION.minor)),
          ),
          el('tt:IO', null, el('tt:InputConnectors', null, 0), el('tt:RelayOutputs', null, 0)),
          el('tt:Security', null,
            el('tt:TLS1.1', null, false), el('tt:TLS1.2', null, false), el('tt:OnboardKeyGeneration', null, false), el('tt:AccessPolicyConfig', null, false),
            el('tt:X.509Token', null, false), el('tt:SAMLToken', null, false), el('tt:KerberosToken', null, false), el('tt:RELToken', null, false),
          ),
        )
        : null,
      want('Events')
        ? el('tt:Events', null,
          el('tt:XAddr', null, serviceUrl(ctx, 'events')),
          el('tt:WSSubscriptionPolicySupport', null, false),
          el('tt:WSPullPointSupport', null, true),
          el('tt:WSPausableSubscriptionManagerInterfaceSupport', null, false),
        )
        : null,
      want('Media')
        ? el('tt:Media', null,
          el('tt:XAddr', null, serviceUrl(ctx, 'media')),
          el('tt:StreamingCapabilities', null, el('tt:RTPMulticast', null, false), el('tt:RTP_TCP', null, false), el('tt:RTP_RTSP_TCP', null, true)),
        )
        : null,
      want('PTZ') && hasPtz(ctx) ? el('tt:PTZ', null, el('tt:XAddr', null, serviceUrl(ctx, 'ptz'))) : null,
    ),
  )
}

function getServices(ctx: OpContext): XmlFragment {
  const include = textOf(child(ctx.operation, NS.tds, 'IncludeCapability')) === 'true'
  const service = (namespace: string, xaddr: string, capabilities: XmlFragment): XmlFragment =>
    el('tds:Service', null,
      el('tds:Namespace', null, namespace),
      el('tds:XAddr', null, xaddr),
      include ? el('tds:Capabilities', null, capabilities) : null,
      ...version(),
    )
  return el('tds:GetServicesResponse', null,
    service(NS.tds, serviceUrl(ctx, 'device'), deviceCapabilities(ctx)),
    service(NS.trt, serviceUrl(ctx, 'media'), media1Capabilities()),
    service(NS.tr2, serviceUrl(ctx, 'media'), media2Capabilities(hasPtz(ctx))),
    hasPtz(ctx) ? service(NS.tptz, serviceUrl(ctx, 'ptz'), ptzCapabilities()) : null,
    service(NS.tev, serviceUrl(ctx, 'events'), eventCapabilities()),
  )
}

function getScopes(ctx: OpContext): XmlFragment {
  const label = ctx.devices.world.getCamera(ctx.cameraId)?.label ?? ctx.cameraId
  const scope = (item: string): XmlFragment => el('tds:Scopes', null, el('tt:ScopeDef', null, 'Fixed'), el('tt:ScopeItem', null, item))
  return el('tds:GetScopesResponse', null,
    scope('onvif://www.onvif.org/Profile/T'),
    scope('onvif://www.onvif.org/type/video_encoder'),
    scope('onvif://www.onvif.org/type/ptz'),
    scope(`onvif://www.onvif.org/hardware/${encodeURIComponent(ctx.settings.identity.model)}`),
    scope(`onvif://www.onvif.org/name/${encodeURIComponent(label)}`),
    scope(`onvif://www.onvif.org/location/${encodeURIComponent(ctx.devices.world.scenario.point)}`),
  )
}

function getNetworkInterfaces(ctx: OpContext): XmlFragment {
  // Locally administered MAC address derived from the camera id: clearly synthetic.
  let h = 0
  for (const ch of ctx.cameraId) h = (h * 31 + (ch.codePointAt(0) ?? 0)) >>> 0
  const mac = ['02', '00', ...[24, 16, 8, 0].map(s => ((h >>> s) & 0xff).toString(16).padStart(2, '0'))].join(':')
  return el('tds:GetNetworkInterfacesResponse', null,
    el('tds:NetworkInterfaces', { token: 'eth0' },
      el('tt:Enabled', null, true),
      el('tt:Info', null, el('tt:Name', null, 'eth0'), el('tt:HwAddress', null, mac), el('tt:MTU', null, 1500)),
      el('tt:IPv4', null, el('tt:Enabled', null, true), el('tt:Config', null, el('tt:DHCP', null, true))),
    ),
  )
}

export const DEVICE_OPERATIONS: readonly Operation[] = [
  { ns: NS.tds, local: 'GetSystemDateAndTime', services: ['device'], public: true, handler: getSystemDateAndTime },
  { ns: NS.tds, local: 'GetDeviceInformation', services: ['device'], handler: getDeviceInformation },
  { ns: NS.tds, local: 'GetCapabilities', services: ['device'], handler: getCapabilities },
  { ns: NS.tds, local: 'GetServices', services: ['device'], handler: getServices },
  { ns: NS.tds, local: 'GetServiceCapabilities', services: ['device'], handler: ctx => el('tds:GetServiceCapabilitiesResponse', null, deviceCapabilities(ctx)) },
  { ns: NS.tds, local: 'GetScopes', services: ['device'], handler: getScopes },
  { ns: NS.tds, local: 'GetNetworkInterfaces', services: ['device'], handler: getNetworkInterfaces },
]

/** Shared types and helpers of the ONVIF service handlers. */
import type { OnvifDevices } from './devices.ts'
import type { PullPointManager } from './pullpoint.ts'
import { faults } from './soap.ts'
import { attribute, textOf } from './xml.ts'
import type { XmlElement, XmlFragment } from './xml.ts'

export type ServiceName = 'device' | 'media' | 'ptz' | 'events' | 'pullpoint'

export interface DeviceIdentity {
  manufacturer: string
  model: string
  firmwareVersion: string
  hardwareId: string
}

export interface ServiceSettings {
  /** RTSP base of the site media server, without credentials. Example: rtsp://mediamtx:8554 */
  rtspBase: string
  allowWsse: boolean
  identity: DeviceIdentity
  width: number
  height: number
  fps: number
  /** Kilobits per second of the encoder (informational). */
  bitrateKbps: number
}

export interface OpContext {
  cameraId: string
  /** Base URL that the client used (scheme, host, port), for the XAddr values. */
  baseUrl: string
  operation: XmlElement
  header: XmlElement | undefined
  devices: OnvifDevices
  pullpoints: PullPointManager
  settings: ServiceSettings
  /** Set for requests to a pull-point address. */
  subscriptionId: string | null
  /** Registers a callback for a client that goes away during a long poll. */
  onAbort(callback: () => void): void
}

export type Handler = (ctx: OpContext) => XmlFragment | Promise<XmlFragment>

export interface Operation {
  ns: string
  local: string
  /** Services (paths) where the operation is answered. */
  services: readonly ServiceName[]
  /** Pre-authentication operation (only GetSystemDateAndTime). */
  public?: boolean
  handler: Handler
}

export const PROFILE_TOKEN = 'profile_1'
export const VIDEO_SOURCE_CONFIG_TOKEN = 'vsc_1'
export const VIDEO_ENCODER_CONFIG_TOKEN = 'vec_1'
export const PTZ_NODE_TOKEN = 'ptz_node_1'

export function serviceUrl(ctx: Pick<OpContext, 'baseUrl' | 'cameraId'>, service: Exclude<ServiceName, 'pullpoint'>): string {
  return `${ctx.baseUrl}/onvif/${ctx.cameraId}/${service}_service`
}

const NUMBER = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d{1,3})?$/

/** Strict xs:float / xs:double. Throws an InvalidArgVal fault. */
export function parseNumber(text: string | undefined, sub: string): number {
  if (text === undefined || !NUMBER.test(text.trim())) throw faults.invalidArg(sub, 'Invalid number')
  const value = Number(text.trim())
  if (!Number.isFinite(value)) throw faults.invalidArg(sub, 'Invalid number')
  return value
}

export function parseBoolean(text: string | undefined, sub: string): boolean {
  const value = text?.trim()
  if (value === 'true' || value === '1') return true
  if (value === 'false' || value === '0') return false
  throw faults.invalidArg(sub, 'Invalid boolean')
}

/** A ReferenceToken: short, printable, no markup. */
export function token(element: XmlElement | undefined, sub = 'NoToken'): string {
  const value = textOf(element)
  if (value === undefined || value.length === 0 || value.length > 64 || !/^[A-Za-z0-9._-]+$/.test(value)) throw faults.invalidArg(sub, 'Invalid token')
  return value
}

export function requireProfile(element: XmlElement | undefined): void {
  const value = textOf(element)
  if (value !== PROFILE_TOKEN) throw faults.invalidArg('NoProfile', 'The requested profile token does not exist')
}

export interface PtzVector {
  panTilt?: { x: number, y: number, space: string | undefined }
  zoom?: { x: number, space: string | undefined }
}

/** Reads `tt:PanTilt` and `tt:Zoom` children of a PTZVector / PTZSpeed element. */
export function readVector(element: XmlElement | undefined, ttNs: string, sub: string): PtzVector {
  const result: PtzVector = {}
  if (element === undefined) return result
  for (const c of element.children) {
    if (c.ns !== ttNs) continue
    if (c.local === 'PanTilt') {
      result.panTilt = { x: parseNumber(attribute(c, 'x'), sub), y: parseNumber(attribute(c, 'y'), sub), space: attribute(c, 'space') }
    }
    else if (c.local === 'Zoom') {
      result.zoom = { x: parseNumber(attribute(c, 'x'), sub), space: attribute(c, 'space') }
    }
  }
  return result
}

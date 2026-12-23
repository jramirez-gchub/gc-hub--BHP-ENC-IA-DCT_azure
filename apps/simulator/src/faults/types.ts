/** Contracts of the fault controller (Fase 7). */
import type { IdentityName, EdgeControl } from '../edge/supervisor.ts'
import type { Logger } from '../runtime/context.ts'
import type { CameraFeeds } from '../runtime/feeds.ts'
import type { OnvifDevices } from '../onvif/devices.ts'
import type { Simulation } from '../runtime/simulation.ts'
import type { LinkFaults } from './link.ts'

export const FAULT_GROUPS = ['camera', 'edge', 'link', 'identity'] as const
export type FaultGroup = (typeof FAULT_GROUPS)[number]

export const FAULT_IDS = [
  'camera_down', 'video_freeze', 'low_fps', 'camera_tamper', 'image_dark', 'image_blurry',
  'edge_restart', 'clock_skew', 'duplicate_events', 'out_of_order_events', 'delayed_events',
  'malformed_message', 'evidence_tamper', 'battery_low', 'no_sun', 'update_health_fails',
  'link_down', 'link_latency', 'link_bandwidth', 'link_reset', 'link_slow_close', 'mqtt_only_down',
  'cert_expired', 'cert_wrong_point', 'cert_unknown_ca',
] as const
export type FaultId = (typeof FAULT_IDS)[number]

export type Params = Readonly<Record<string, number | string>>

export type ParamSpec =
  | { name: string, label: string, type: 'int', min: number, max: number, default: number, unit?: string }
  | { name: string, label: string, type: 'camera' }
  | { name: string, label: string, type: 'select', options: readonly { value: string, label: string }[], default: string }

export class FaultError extends Error {
  override name = 'FaultError'
  readonly code: 'not_found' | 'invalid_argument' | 'conflict' | 'unavailable'
  constructor(code: FaultError['code'], message: string) {
    super(message)
    this.code = code
  }
}

/** What a fault can touch. Every part is optional: a fault that needs a missing part is `unavailable`. */
export interface FaultEnv {
  /** Wall clock in ms. Tests inject a fake one. */
  now: () => number
  simulation: Pick<Simulation, 'world'>
  feeds: Pick<CameraFeeds, 'setMode'>
  onvif?: Pick<OnvifDevices, 'setCameraCondition' | 'setDeviceOptions'>
  edge?: EdgeControl
  link?: LinkFaults
  log: Logger
}

export interface FaultDefinition {
  id: FaultId
  group: FaultGroup
  /** Spanish label. */
  label: string
  /** Spanish: what the fault does. */
  description: string
  /** Spanish: what the application must show (table of `03_plan_desarrollo.md` section 3.3). */
  expect: string
  params: readonly ParamSpec[]
  /** `default: null` = until it is stopped. */
  duration: { default: number | null, max: number }
  /** The fault ends by itself when `start` returns; it never becomes active. */
  instant?: boolean
  conflicts?: readonly FaultId[]
  /** Reason in Spanish when the fault cannot run now, or `null`. */
  unavailable?: (env: FaultEnv) => string | null
  /** Instance key. Default: the fault id. Camera faults use the camera id too. */
  key?: (params: Params) => string
  start: (params: Params, env: FaultEnv) => Promise<string | void>
  stop: (params: Params, env: FaultEnv) => Promise<void>
  /** Live text for the console, for example the credits left. */
  detail?: (params: Params, env: FaultEnv) => string | null
  /** The fault is over by itself (for example every tamper credit was used). */
  done?: (params: Params, env: FaultEnv) => boolean
}

export interface FaultInfo {
  id: FaultId
  group: FaultGroup
  label: string
  description: string
  expect: string
  params: readonly ParamSpec[]
  duration: { default: number | null, max: number }
  instant: boolean
  available: boolean
  unavailableReason: string | null
}

export interface ActiveFault {
  key: string
  id: FaultId
  label: string
  group: FaultGroup
  params: Params
  startedAt: string
  /** `null` = until it is stopped. */
  endsAt: string | null
  remainingSec: number | null
  detail: string | null
}

export interface FaultHistoryEntry {
  id: FaultId
  at: string
  event: 'started' | 'stopped' | 'expired' | 'failed'
  detail: string | null
}

export type { IdentityName, Logger }

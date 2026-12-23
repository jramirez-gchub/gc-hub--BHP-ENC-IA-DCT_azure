/**
 * State of the simulated ONVIF devices, one per world camera: presets, home position, image conditions
 * (the source of the events) and fault options (unreachable, slow, wrong clock).
 * `setCameraCondition` and `setDeviceOptions` are the API for the rest of the simulator (fault injection).
 */
import type { Simulation } from '../runtime/simulation.ts'
import type { World } from '../world/world.ts'
import type { Pose } from './ptz-map.ts'
import { PROPERTY_TOPICS, TOPICS } from './pullpoint.ts'
import type { Notification, PullPointManager, TopicPath } from './pullpoint.ts'

export interface CameraConditions {
  signalLoss: boolean
  tamper: boolean
  tooDark: boolean
  tooBlurry: boolean
}

export interface DeviceOptions {
  /** The device does not answer: connections are closed at once. */
  unreachable: boolean
  /** Extra delay before each answer, ms (0 to 30000). */
  delayMs: number
  /** Offset of the device clock, ms. `GetSystemDateAndTime`, event times and the WS-Security window use it. */
  clockOffsetMs: number
}

export interface Preset {
  token: string
  name: string
  pose: Pose
}

interface DeviceState {
  manual: CameraConditions
  effective: CameraConditions
  options: DeviceOptions
  presets: Map<string, Preset>
  home: Pose | null
  pendingPreset: Preset | null
}

export const MAX_PRESETS = 32
/** `dust` with a visibility under this value makes the image too blurry. */
export const BLUR_VISIBILITY_M = 150
/**
 * A night look reports "too dark" below this visibility. The default night (300 m) is too dark; a lit night of the
 * director of the live worlds (site light towers, `src/site/director.ts`) is not.
 */
export const DARK_VISIBILITY_M = 350
export const VIDEO_SOURCE_TOKEN = 'vs_1'
export const PTZ_CONFIG_TOKEN = 'ptzc_1'

const NO_CONDITIONS: CameraConditions = { signalLoss: false, tamper: false, tooDark: false, tooBlurry: false }
const CONDITION_TOPIC: Record<keyof CameraConditions, TopicPath> = {
  signalLoss: TOPICS.signalLoss,
  tamper: TOPICS.tamper,
  tooDark: TOPICS.tooDark,
  tooBlurry: TOPICS.tooBlurry,
}
const TOPIC_CONDITION = new Map<TopicPath, keyof CameraConditions>(Object.entries(CONDITION_TOPIC).map(([k, v]) => [v, k as keyof CameraConditions]))

export class DeviceError extends Error {
  override name = 'DeviceError'
}

export class OnvifDevices {
  readonly #simulation: Simulation
  readonly #pullpoints: PullPointManager
  readonly #now: () => number
  readonly #states = new Map<string, DeviceState>()
  readonly #off: (() => void)[] = []

  constructor(simulation: Simulation, pullpoints: PullPointManager, now: () => number = () => Date.now()) {
    this.#simulation = simulation
    this.#pullpoints = pullpoints
    this.#now = now
    this.#off.push(simulation.onTick(world => this.update(world)))
    this.#off.push(simulation.onReset(world => {
      for (const state of this.#states.values()) state.pendingPreset = null
      this.update(world)
    }))
  }

  get world(): World {
    return this.#simulation.world
  }

  has(cameraId: string): boolean {
    return this.world.getCamera(cameraId) !== undefined
  }

  /** Device state of an existing camera. Throws `DeviceError` when the camera does not exist. */
  state(cameraId: string): DeviceState {
    if (!this.has(cameraId)) throw new DeviceError('camera not found')
    let state = this.#states.get(cameraId)
    if (state === undefined) {
      const effective = this.#automatic(this.world)
      state = {
        manual: { ...NO_CONDITIONS },
        effective,
        options: { unreachable: false, delayMs: 0, clockOffsetMs: 0 },
        presets: new Map(),
        home: null,
        pendingPreset: null,
      }
      this.#states.set(cameraId, state)
    }
    return state
  }

  /** Sets image conditions of a camera. Fields left out keep their value. The change produces events. */
  setCameraCondition(cameraId: string, conditions: Partial<CameraConditions>): void {
    const state = this.state(cameraId)
    for (const key of ['signalLoss', 'tamper', 'tooDark', 'tooBlurry'] as const) {
      const value = conditions[key]
      if (value !== undefined) state.manual[key] = value === true
    }
    this.update(this.world)
  }

  setDeviceOptions(cameraId: string, options: Partial<DeviceOptions>): void {
    const state = this.state(cameraId)
    if (options.delayMs !== undefined) {
      if (!Number.isInteger(options.delayMs) || options.delayMs < 0 || options.delayMs > 30_000) throw new DeviceError('delayMs must be an integer in [0, 30000]')
      state.options.delayMs = options.delayMs
    }
    if (options.clockOffsetMs !== undefined) {
      if (!Number.isInteger(options.clockOffsetMs) || Math.abs(options.clockOffsetMs) > 7 * 86_400_000) throw new DeviceError('clockOffsetMs out of range')
      state.options.clockOffsetMs = options.clockOffsetMs
    }
    if (options.unreachable !== undefined) {
      state.options.unreachable = options.unreachable === true
      if (state.options.unreachable) {
        // Pending long polls end; the server then drops their connections.
        this.#pullpoints.closeCamera(cameraId)
      }
    }
  }

  options(cameraId: string): DeviceOptions {
    return this.#states.get(cameraId)?.options ?? { unreachable: false, delayMs: 0, clockOffsetMs: 0 }
  }

  /** Device clock in ms. */
  deviceNow(cameraId: string): number {
    return this.#now() + this.options(cameraId).clockOffsetMs
  }

  conditions(cameraId: string): CameraConditions {
    return { ...this.state(cameraId).effective }
  }

  /** Current value of every property topic, for a new subscription or a synchronization point. */
  propertyNotifications(cameraId: string): Notification[] {
    const state = this.state(cameraId)
    const time = this.deviceNow(cameraId)
    return PROPERTY_TOPICS.map(topic => this.#property(topic, state.effective[TOPIC_CONDITION.get(topic) ?? 'signalLoss'], 'Initialized', time))
  }

  // ------------------------------------------------------------------ presets and home

  presets(cameraId: string): Preset[] {
    return [...this.state(cameraId).presets.values()]
  }

  /** Stores the pose under `token` (update) or under a new numeric token. */
  setPreset(cameraId: string, pose: Pose, name: string | undefined, token: string | undefined): Preset | 'no_token' | 'full' | 'name_exists' {
    const state = this.state(cameraId)
    if (token !== undefined) {
      const existing = state.presets.get(token)
      if (existing === undefined) return 'no_token'
      if (name !== undefined && [...state.presets.values()].some(p => p.name === name && p.token !== token)) return 'name_exists'
      existing.pose = { ...pose }
      if (name !== undefined) existing.name = name
      return existing
    }
    if (state.presets.size >= MAX_PRESETS) return 'full'
    let n = 1
    while (state.presets.has(String(n))) n++
    const newToken = String(n)
    const presetName = name ?? `Preset ${newToken}`
    if ([...state.presets.values()].some(p => p.name === presetName)) return 'name_exists'
    const preset = { token: newToken, name: presetName, pose: { ...pose } }
    state.presets.set(newToken, preset)
    return preset
  }

  removePreset(cameraId: string, token: string): boolean {
    const state = this.state(cameraId)
    if (state.pendingPreset?.token === token) state.pendingPreset = null
    return state.presets.delete(token)
  }

  /** Starts a move to a preset. The `Reached` event goes out when the camera stops there. */
  gotoPreset(cameraId: string, token: string): boolean {
    const state = this.state(cameraId)
    const preset = state.presets.get(token)
    if (preset === undefined) return false
    this.world.ptzAbsolute(cameraId, preset.pose)
    state.pendingPreset = preset
    return true
  }

  /** Any other move cancels the pending `Reached` event. */
  movedByCommand(cameraId: string): void {
    this.state(cameraId).pendingPreset = null
  }

  home(cameraId: string): Pose {
    const state = this.state(cameraId)
    if (state.home !== null) return { ...state.home }
    const initial = this.#simulation.scenario.cameras.find(c => c.id === cameraId)
    const camera = this.world.getCamera(cameraId)
    const source = initial ?? camera
    if (source === undefined) throw new DeviceError('camera not found')
    return { pan: source.pan, tilt: source.tilt, hfov: source.hfov }
  }

  setHome(cameraId: string, pose: Pose): void {
    this.state(cameraId).home = { ...pose }
  }

  // ------------------------------------------------------------------ updates

  /** Runs on every tick: automatic conditions, preset reached, removed cameras. Public for tests. */
  update(world: World): void {
    const automatic = this.#automatic(world)
    for (const [cameraId, state] of this.#states) {
      const camera = world.getCamera(cameraId)
      if (camera === undefined) {
        this.#states.delete(cameraId)
        this.#pullpoints.closeCamera(cameraId)
        continue
      }
      const time = this.deviceNow(cameraId)
      for (const key of ['signalLoss', 'tamper', 'tooDark', 'tooBlurry'] as const) {
        const value = state.manual[key] || automatic[key]
        if (value !== state.effective[key]) {
          state.effective[key] = value
          this.#pullpoints.publish(cameraId, this.#property(CONDITION_TOPIC[key], value, 'Changed', time))
        }
      }
      const pending = state.pendingPreset
      if (pending !== null && camera.motion === null) {
        state.pendingPreset = null
        this.#pullpoints.publish(cameraId, {
          topic: TOPICS.presetReached,
          utcTime: time,
          operation: null,
          source: [['PTZConfigurationToken', PTZ_CONFIG_TOKEN]],
          data: [['PresetToken', pending.token], ['PresetName', pending.name]],
        })
      }
    }
  }

  dispose(): void {
    for (const off of this.#off.splice(0)) off()
  }

  #automatic(world: World): CameraConditions {
    const look = world.look
    return {
      signalLoss: false,
      tamper: false,
      tooDark: look.name === 'night' && look.visibilityM < DARK_VISIBILITY_M,
      tooBlurry: look.name === 'dust' && look.visibilityM < BLUR_VISIBILITY_M,
    }
  }

  #property(topic: TopicPath, state: boolean, operation: 'Initialized' | 'Changed', time: number): Notification {
    return {
      topic,
      utcTime: time,
      operation,
      source: [['Source', VIDEO_SOURCE_TOKEN]],
      data: [['State', state ? 'true' : 'false']],
    }
  }
}

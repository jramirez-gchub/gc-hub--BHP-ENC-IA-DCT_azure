/**
 * Link of the edge to one camera over ONVIF. It connects, reads the device information, the profile and
 * the stream URI, learns the PTZ calibration, subscribes to pull-point events and keeps the subscription
 * renewed. It reconnects with exponential backoff and reports reachability and image health.
 */
import { randomInt } from 'node:crypto'
import type { Logger } from '../../runtime/context.ts'
import { calibrationFromSpaces, DEFAULT_CALIBRATION } from './calibration.ts'
import type { Calibration } from './calibration.ts'
import { OnvifClient } from './client.ts'
import type { DeviceInfo, OnvifClientOptions, PtzStatus, RawNotification } from './client.ts'

export type CameraHealthReason = 'video_loss' | 'tamper' | 'image_too_dark' | 'image_too_blurry'

export interface CameraHealth {
  status: 'ok' | 'degraded' | 'down'
  reason: CameraHealthReason | null
}

export interface CameraConditionsSeen {
  signalLoss: boolean
  tamper: boolean
  tooDark: boolean
  tooBlurry: boolean
}

/** Topic (without prefix) -> condition. */
const TOPIC_CONDITION: Record<string, keyof CameraConditionsSeen> = {
  'VideoSource/SignalLoss': 'signalLoss',
  'VideoSource/GlobalSceneChange/ImagingService': 'tamper',
  'VideoSource/ImageTooDark/ImagingService': 'tooDark',
  'VideoSource/ImageTooBlurry/ImagingService': 'tooBlurry',
}
const PRESET_REACHED = 'PTZController/PTZPresets/Reached'

export interface CameraLinkOptions {
  cameraId: string
  url: string
  username: string
  password: string
  log: Logger
  /** Called when the reachability or the health changes. */
  onChange: (link: CameraLink) => void
  /** Called for each `PTZPresets/Reached` event. */
  onPresetReached?: (link: CameraLink, presetToken: string) => void
  requestTimeoutMs?: number
  minBackoffMs?: number
  maxBackoffMs?: number
  /** Renew when the subscription has less than this left. */
  renewBeforeMs?: number
  clientFactory?: (options: OnvifClientOptions) => OnvifClient
}

const NO_CONDITIONS: CameraConditionsSeen = { signalLoss: false, tamper: false, tooDark: false, tooBlurry: false }

/** Some cameras put credentials in the stream URI. Never log them. */
export function withoutCredentials(uri: string): string {
  try {
    const url = new URL(uri)
    url.username = ''
    url.password = ''
    return url.href
  }
  catch {
    return 'invalid URI'
  }
}

export function healthOf(online: boolean, c: CameraConditionsSeen): CameraHealth {
  if (!online || c.signalLoss) return { status: 'down', reason: 'video_loss' }
  if (c.tamper) return { status: 'degraded', reason: 'tamper' }
  if (c.tooDark) return { status: 'degraded', reason: 'image_too_dark' }
  if (c.tooBlurry) return { status: 'degraded', reason: 'image_too_blurry' }
  return { status: 'ok', reason: null }
}

export class CameraLink {
  readonly cameraId: string
  readonly #o: Required<Omit<CameraLinkOptions, 'onPresetReached' | 'clientFactory'>> & Pick<CameraLinkOptions, 'onPresetReached'>
  readonly #factory: (options: OnvifClientOptions) => OnvifClient
  #client: OnvifClient | null = null
  #online = false
  /** Health is known after the first pull of each connection (Initialized messages). */
  #synced = false
  #conditions: CameraConditionsSeen = { ...NO_CONDITIONS }
  #calibration: Calibration = DEFAULT_CALIBRATION
  #info: DeviceInfo | null = null
  #streamUri: string | null = null
  #media2 = false
  #hasPtz = true
  #stopped = true
  #wake: (() => void) | null = null
  #loop: Promise<void> | null = null
  #lastError: string | null = null

  constructor(options: CameraLinkOptions) {
    this.cameraId = options.cameraId
    this.#o = {
      requestTimeoutMs: 5000,
      minBackoffMs: 1000,
      maxBackoffMs: 30_000,
      renewBeforeMs: 60_000,
      ...options,
    }
    this.#factory = options.clientFactory ?? (o => new OnvifClient(o))
  }

  get online(): boolean { return this.#online }
  get synced(): boolean { return this.#synced }
  get conditions(): CameraConditionsSeen { return { ...this.#conditions } }
  get calibration(): Calibration { return this.#calibration }
  get deviceInfo(): DeviceInfo | null { return this.#info }
  get streamUri(): string | null { return this.#streamUri }
  get media2(): boolean { return this.#media2 }
  /** False for a fixed camera (no PTZ configuration in its profile). */
  get hasPtz(): boolean { return this.#hasPtz }
  get lastError(): string | null { return this.#lastError }

  health(): CameraHealth {
    return healthOf(this.#online, this.#conditions)
  }

  start(): void {
    if (!this.#stopped) return
    this.#stopped = false
    this.#loop = this.#run()
  }

  async stop(): Promise<void> {
    if (this.#stopped) return
    this.#stopped = true
    this.#wake?.()
    const client = this.#client
    // Unsubscribe ends the pending long poll on the device. Best effort, bounded by the request timeout.
    if (client !== null && this.#online) await client.unsubscribe().catch(() => {})
    client?.destroy()
    // A long poll that could not be ended returns within 1 min; do not wait for it longer than a request.
    const loop = this.#loop
    let timer: ReturnType<typeof setTimeout> | undefined
    await Promise.race([loop, new Promise<void>(resolve => { timer = setTimeout(resolve, this.#o.requestTimeoutMs) })])
    clearTimeout(timer)
    this.#loop = null
  }

  /** The connected client, or an error when the camera is offline. */
  client(): OnvifClient {
    if (!this.#online || this.#client === null) throw new Error('camera offline')
    return this.#client
  }

  async status(): Promise<PtzStatus> {
    return this.client().status()
  }

  async #run(): Promise<void> {
    let backoff = this.#o.minBackoffMs
    while (!this.#stopped) {
      const client = this.#factory({ url: this.#o.url, username: this.#o.username, password: this.#o.password, timeoutMs: this.#o.requestTimeoutMs })
      this.#client = client
      try {
        await client.connect()
        this.#info = await client.deviceInformation()
        this.#streamUri = await client.streamUri()
        this.#media2 = client.media2
        const spaces = await client.ptzSpaces()
        this.#hasPtz = spaces !== null
        this.#calibration = spaces === null ? DEFAULT_CALIBRATION : calibrationFromSpaces(spaces)
        if (spaces !== null && !this.#calibration.fromDevice) this.#o.log.warn('camera does not advertise degree spaces: default calibration', { cameraId: this.cameraId })
        let terminationAt = await client.createPullPoint()
        if (this.#stopped) break
        this.#online = true
        this.#synced = false
        this.#conditions = { ...NO_CONDITIONS }
        this.#lastError = null
        backoff = this.#o.minBackoffMs
        this.#o.log.info('camera connected over onvif', {
          cameraId: this.cameraId,
          model: this.#info.model,
          media2: this.#media2,
          streamUri: withoutCredentials(this.#streamUri),
          calibrated: this.#calibration.fromDevice,
        })
        this.#o.onChange(this)
        while (!this.#stopped) {
          const result = await client.pull(10)
          terminationAt = result.terminationAt
          this.#apply(result.messages)
          if (!this.#synced) {
            this.#synced = true
            this.#o.onChange(this)
          }
          if (terminationAt - Date.now() < this.#o.renewBeforeMs && !this.#stopped) terminationAt = await client.renew()
        }
      }
      catch (error) {
        if (this.#stopped) break
        const message = error instanceof Error ? error.message : 'unknown error'
        if (this.#online || this.#lastError !== message) {
          this.#o.log.warn('camera link failed', { cameraId: this.cameraId, error: message })
        }
        this.#lastError = message
      }
      client.destroy()
      const wasOnline = this.#online
      const wasSynced = this.#synced
      this.#online = false
      this.#synced = true
      this.#client = null
      if (wasOnline || !wasSynced) this.#o.onChange(this)
      if (this.#stopped) break
      await this.#sleep(backoff + randomInt(0, Math.max(1, Math.floor(backoff / 4))))
      backoff = Math.min(this.#o.maxBackoffMs, backoff * 2)
    }
    this.#online = false
    this.#client = null
  }

  #apply(messages: readonly RawNotification[]): void {
    let changed = false
    for (const m of messages) {
      const topic = m.topic.replace(/^[A-Za-z0-9_-]+:/, '')
      const condition = TOPIC_CONDITION[topic]
      if (condition !== undefined) {
        const state = m.data.State === 'true'
        if (this.#conditions[condition] !== state) {
          this.#conditions[condition] = state
          changed = true
        }
      }
      else if (topic === PRESET_REACHED) {
        const token = m.data.PresetToken
        if (token !== undefined) this.#o.onPresetReached?.(this, token)
      }
    }
    if (changed && this.#synced) this.#o.onChange(this)
  }

  #sleep(ms: number): Promise<void> {
    return new Promise(resolve => {
      const timer = setTimeout(() => { this.#wake = null; resolve() }, ms)
      this.#wake = () => { clearTimeout(timer); this.#wake = null; resolve() }
    })
  }
}

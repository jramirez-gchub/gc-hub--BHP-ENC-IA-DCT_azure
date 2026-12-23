/**
 * Pull-point subscriptions of the simulated devices (ONVIF Events, WS-BaseNotification).
 * Everything is bounded: subscriptions per camera, queued messages per subscription, long-poll time and
 * messages per pull. Subscriptions expire unless renewed.
 */
import { randomBytes } from 'node:crypto'

/** Topic paths below `tns1:` (http://www.onvif.org/ver10/topics). */
export const TOPICS = {
  signalLoss: 'VideoSource/SignalLoss',
  tamper: 'VideoSource/GlobalSceneChange/ImagingService',
  tooDark: 'VideoSource/ImageTooDark/ImagingService',
  tooBlurry: 'VideoSource/ImageTooBlurry/ImagingService',
  presetReached: 'PTZController/PTZPresets/Reached',
} as const

export type TopicPath = (typeof TOPICS)[keyof typeof TOPICS]
export const PROPERTY_TOPICS: readonly TopicPath[] = [TOPICS.signalLoss, TOPICS.tamper, TOPICS.tooDark, TOPICS.tooBlurry]

export interface Notification {
  topic: TopicPath
  /** Device clock, ms. */
  utcTime: number
  /** Property events only. */
  operation: 'Initialized' | 'Changed' | null
  source: readonly (readonly [string, string])[]
  data: readonly (readonly [string, string])[]
}

/** One alternative of a ConcreteSet topic expression. `descendants` is the `//.` suffix. */
export interface TopicMatcher {
  path: string
  descendants: boolean
}

export const PULLPOINT_LIMITS = {
  maxPerCamera: 4,
  maxQueue: 100,
  maxMessagesPerPull: 100,
  maxPullTimeoutMs: 60_000,
  minTerminationMs: 10_000,
  maxTerminationMs: 60 * 60_000,
  defaultTerminationMs: 60_000,
} as const

export function topicMatches(filter: readonly TopicMatcher[] | null, topic: TopicPath): boolean {
  if (filter === null) return true
  return filter.some(m => m.path === topic || (m.descendants && topic.startsWith(`${m.path}/`)))
}

interface Waiter {
  limit: number
  timer: ReturnType<typeof setTimeout>
  resolve: (result: Notification[] | 'closed') => void
}

export interface Subscription {
  readonly id: string
  readonly cameraId: string
  readonly filter: readonly TopicMatcher[] | null
  expiresAt: number
  readonly queue: Notification[]
  waiter: Waiter | null
  dropped: number
}

export class PullPointManager {
  readonly #byCamera = new Map<string, Map<string, Subscription>>()
  readonly #now: () => number

  constructor(now: () => number = () => Date.now()) {
    this.#now = now
  }

  /** Returns `null` when the camera already has the maximum number of subscriptions. */
  create(cameraId: string, filter: readonly TopicMatcher[] | null, expiresAt: number, initial: readonly Notification[]): Subscription | null {
    this.sweep()
    let subs = this.#byCamera.get(cameraId)
    if (subs === undefined) {
      subs = new Map()
      this.#byCamera.set(cameraId, subs)
    }
    if (subs.size >= PULLPOINT_LIMITS.maxPerCamera) return null
    const sub: Subscription = { id: randomBytes(16).toString('base64url'), cameraId, filter, expiresAt, queue: [], waiter: null, dropped: 0 }
    subs.set(sub.id, sub)
    for (const n of initial) this.#push(sub, n)
    return sub
  }

  get(cameraId: string, id: string): Subscription | undefined {
    this.sweep()
    return this.#byCamera.get(cameraId)?.get(id)
  }

  count(cameraId: string): number {
    return this.#byCamera.get(cameraId)?.size ?? 0
  }

  /** Delivers a notification to every matching subscription of the camera. */
  publish(cameraId: string, notification: Notification): void {
    for (const sub of this.#byCamera.get(cameraId)?.values() ?? []) this.#push(sub, notification)
  }

  /** Queues messages for one subscription only (SetSynchronizationPoint). */
  push(sub: Subscription, notification: Notification): void {
    this.#push(sub, notification)
  }

  /**
   * Long poll: resolves at once when messages are queued, else at the first message or at the timeout
   * (with no message). A new pull on the same subscription ends the previous one with no message.
   */
  pull(sub: Subscription, timeoutMs: number, limit: number): { result: Promise<Notification[] | 'closed'>, cancel: () => void } {
    const max = Math.max(1, Math.min(limit, PULLPOINT_LIMITS.maxMessagesPerPull))
    if (sub.waiter !== null) this.#wake(sub, [])
    if (sub.queue.length > 0 || timeoutMs <= 0) {
      return { result: Promise.resolve(sub.queue.splice(0, max)), cancel: () => {} }
    }
    let waiter: Waiter | null = null
    const result = new Promise<Notification[] | 'closed'>(resolve => {
      waiter = {
        limit: max,
        resolve,
        timer: setTimeout(() => this.#wake(sub, []), Math.min(timeoutMs, PULLPOINT_LIMITS.maxPullTimeoutMs)),
      }
      sub.waiter = waiter
    })
    return {
      result,
      cancel: () => {
        if (waiter !== null && sub.waiter === waiter) {
          clearTimeout(waiter.timer)
          sub.waiter = null
        }
      },
    }
  }

  unsubscribe(sub: Subscription): void {
    this.#byCamera.get(sub.cameraId)?.delete(sub.id)
    this.#wake(sub, 'closed')
  }

  /** Ends every subscription of a camera (camera removed, device made unreachable). */
  closeCamera(cameraId: string): void {
    const subs = this.#byCamera.get(cameraId)
    if (subs === undefined) return
    this.#byCamera.delete(cameraId)
    for (const sub of subs.values()) this.#wake(sub, 'closed')
  }

  closeAll(): void {
    for (const cameraId of [...this.#byCamera.keys()]) this.closeCamera(cameraId)
  }

  /** Removes expired subscriptions. */
  sweep(): void {
    const now = this.#now()
    for (const [cameraId, subs] of this.#byCamera) {
      for (const sub of subs.values()) {
        if (sub.expiresAt <= now) {
          subs.delete(sub.id)
          this.#wake(sub, 'closed')
        }
      }
      if (subs.size === 0) this.#byCamera.delete(cameraId)
    }
  }

  #push(sub: Subscription, notification: Notification): void {
    if (!topicMatches(sub.filter, notification.topic)) return
    sub.queue.push(notification)
    while (sub.queue.length > PULLPOINT_LIMITS.maxQueue) {
      sub.queue.shift()
      sub.dropped++
    }
    const waiter = sub.waiter
    if (waiter !== null) this.#wake(sub, sub.queue.splice(0, waiter.limit))
  }

  #wake(sub: Subscription, result: Notification[] | 'closed'): void {
    const waiter = sub.waiter
    if (waiter === null) return
    sub.waiter = null
    clearTimeout(waiter.timer)
    waiter.resolve(result)
  }
}

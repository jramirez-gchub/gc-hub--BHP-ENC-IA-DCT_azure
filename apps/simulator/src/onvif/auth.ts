/**
 * Authentication policy of the simulated ONVIF devices.
 * HTTP Digest is the default. WS-UsernameToken is accepted only when enabled.
 * Repeated failures from one client address lock that address out, with a growing backoff.
 */
import { DigestAuthenticator } from './digest.ts'
import type { DigestAlgorithm } from './digest.ts'
import { WsseAuthenticator } from './wsse.ts'
import type { XmlElement } from './xml.ts'

export interface AuthOptions {
  username: string
  password: string
  realm: string
  allowWsse: boolean
  digestAlgorithms: readonly DigestAlgorithm[]
  /** Failures inside `failureWindowMs` that start a lockout. Default 5. */
  maxFailures?: number
  failureWindowMs?: number
  /** First lockout. It doubles at each new lockout, up to `maxLockoutMs`. */
  lockoutMs?: number
  maxLockoutMs?: number
  now?: () => number
}

export type AuthDecision =
  | { ok: true, method: 'digest' | 'wsse' }
  /** 401 with a fresh Digest challenge. `stale` asks the client to retry with the new nonce. */
  | { ok: false, kind: 'challenge', stale: boolean, failure: boolean }
  /** The address is locked out. */
  | { ok: false, kind: 'locked', retryAfterSec: number }
  /** WS-Security credentials were sent and refused (400 + NotAuthorized fault). */
  | { ok: false, kind: 'wsse_refused' }

interface ClientState {
  failures: number[]
  lockedUntil: number
  lockouts: number
}

const MAX_CLIENTS = 1024

export class OnvifAuth {
  readonly digest: DigestAuthenticator
  readonly #wsse: WsseAuthenticator | null
  readonly #maxFailures: number
  readonly #windowMs: number
  readonly #lockoutMs: number
  readonly #maxLockoutMs: number
  readonly #now: () => number
  readonly #clients = new Map<string, ClientState>()

  constructor(options: AuthOptions) {
    this.#now = options.now ?? (() => Date.now())
    this.digest = new DigestAuthenticator({
      realm: options.realm,
      username: options.username,
      password: options.password,
      algorithms: options.digestAlgorithms,
      now: this.#now,
    })
    this.#wsse = options.allowWsse ? new WsseAuthenticator({ username: options.username, password: options.password }) : null
    this.#maxFailures = options.maxFailures ?? 5
    this.#windowMs = options.failureWindowMs ?? 60_000
    this.#lockoutMs = options.lockoutMs ?? 30_000
    this.#maxLockoutMs = options.maxLockoutMs ?? 15 * 60_000
  }

  /**
   * Decides on one request. `deviceNowMs` is the device clock used for the WS-Security freshness check.
   * An Authorization header wins over a WS-Security header.
   */
  check(input: { client: string, method: string, uri: string, authorization: string | undefined, header: XmlElement | undefined, deviceNowMs: number }): AuthDecision {
    const now = this.#now()
    const state = this.#clients.get(input.client)
    if (state !== undefined && state.lockedUntil > now) {
      return { ok: false, kind: 'locked', retryAfterSec: Math.ceil((state.lockedUntil - now) / 1000) }
    }
    if (input.authorization !== undefined) {
      const result = this.digest.verify(input.method, input.uri, input.authorization)
      if (result.ok) {
        this.#success(input.client)
        return { ok: true, method: 'digest' }
      }
      if (result.reason === 'stale') return { ok: false, kind: 'challenge', stale: true, failure: false }
      this.#failure(input.client, now)
      return { ok: false, kind: 'challenge', stale: false, failure: true }
    }
    if (this.#wsse !== null) {
      const result = this.#wsse.verify(input.header, input.deviceNowMs)
      if (result.ok) {
        this.#success(input.client)
        return { ok: true, method: 'wsse' }
      }
      if (result.reason !== 'missing') {
        this.#failure(input.client, now)
        return { ok: false, kind: 'wsse_refused' }
      }
    }
    // No credentials (or WS-Security disabled): ask for Digest. This is the normal first round trip.
    return { ok: false, kind: 'challenge', stale: false, failure: false }
  }

  #success(client: string): void {
    const state = this.#clients.get(client)
    if (state !== undefined) state.failures = []
  }

  #failure(client: string, now: number): void {
    let state = this.#clients.get(client)
    if (state === undefined) {
      if (this.#clients.size >= MAX_CLIENTS) this.#prune(now)
      state = { failures: [], lockedUntil: 0, lockouts: 0 }
      this.#clients.set(client, state)
    }
    state.failures = state.failures.filter(t => now - t < this.#windowMs)
    state.failures.push(now)
    if (state.failures.length >= this.#maxFailures) {
      const duration = Math.min(this.#maxLockoutMs, this.#lockoutMs * 2 ** state.lockouts)
      state.lockedUntil = now + duration
      state.lockouts++
      state.failures = []
    }
  }

  #prune(now: number): void {
    for (const [client, state] of this.#clients) {
      if (state.lockedUntil <= now && state.failures.every(t => now - t >= this.#windowMs)) this.#clients.delete(client)
    }
    while (this.#clients.size >= MAX_CLIENTS) {
      const oldest = this.#clients.keys().next()
      if (oldest.done === true) break
      this.#clients.delete(oldest.value)
    }
  }
}

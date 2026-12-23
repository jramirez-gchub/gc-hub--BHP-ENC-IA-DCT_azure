/**
 * Authentication of the control API. A bearer token or a session cookie.
 * The cookie holds a random session id (256 bits). The server keeps the ids in memory with an expiry, so a
 * logout revokes the session and an old cookie stops working. The cookie never carries or derives from the token.
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'

export const COOKIE_NAME = 'sim_session'
/** Server-side lifetime of a session, and the cookie `Max-Age`. */
export const SESSION_LIFETIME_MS = 12 * 3600 * 1000
/** Open sessions at the same time. When full, the oldest one is dropped. */
export const MAX_SESSIONS = 64

function digest(value: string): Buffer {
  return createHash('sha256').update(value).digest()
}

/** Constant-time comparison of two strings of any length. */
export function safeEqual(a: string, b: string): boolean {
  return timingSafeEqual(digest(a), digest(b))
}

/** Sessions of the console, in memory. A restart of the simulator ends all of them. */
export class SessionStore {
  readonly #expiry = new Map<string, number>()
  readonly #now: () => number
  readonly #lifetimeMs: number
  readonly #max: number

  constructor(now: () => number = () => Date.now(), lifetimeMs = SESSION_LIFETIME_MS, max = MAX_SESSIONS) {
    this.#now = now
    this.#lifetimeMs = lifetimeMs
    this.#max = max
  }

  get size(): number { return this.#expiry.size }

  /** Opens a session and returns its id. */
  create(): string {
    this.#prune()
    // Map keeps the insertion order, and every session has the same lifetime: the first key is the oldest.
    while (this.#expiry.size >= this.#max) {
      const oldest = this.#expiry.keys().next().value
      if (oldest === undefined) break
      this.#expiry.delete(oldest)
    }
    const id = randomBytes(32).toString('base64url')
    this.#expiry.set(id, this.#now() + this.#lifetimeMs)
    return id
  }

  valid(id: string): boolean {
    const until = this.#expiry.get(id)
    if (until === undefined) return false
    if (until <= this.#now()) {
      this.#expiry.delete(id)
      return false
    }
    return true
  }

  revoke(id: string): void {
    this.#expiry.delete(id)
  }

  #prune(): void {
    const now = this.#now()
    for (const [id, until] of this.#expiry) {
      if (until <= now) this.#expiry.delete(id)
    }
  }
}

export function sessionCookie(id: string): string {
  return `${COOKIE_NAME}=${id}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_LIFETIME_MS / 1000}`
}

export function clearedCookie(): string {
  return `${COOKIE_NAME}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`
}

/** The session id of the request cookie, or null. */
export function sessionIdOf(header: string | undefined): string | null {
  return readCookie(header, COOKIE_NAME)
}

function readCookie(header: string | undefined, name: string): string | null {
  if (!header) return null
  for (const part of header.split(';')) {
    const index = part.indexOf('=')
    if (index < 0) continue
    if (part.slice(0, index).trim() === name) return part.slice(index + 1).trim()
  }
  return null
}

export type AuthResult = 'ok' | 'none' | 'bad'

/** `none`: no credentials sent. `bad`: credentials sent and wrong. */
export function checkCredentials(token: string, authorization: string | undefined, cookieHeader: string | undefined, sessions: SessionStore): AuthResult {
  if (authorization !== undefined) {
    const match = /^Bearer (\S{1,512})$/.exec(authorization)
    return match?.[1] !== undefined && safeEqual(match[1], token) ? 'ok' : 'bad'
  }
  const cookie = readCookie(cookieHeader, COOKIE_NAME)
  if (cookie === null) return 'none'
  return sessions.valid(cookie) ? 'ok' : 'bad'
}

/** Sliding-window limiter. Records failures; `blocked` is true when the window holds `max` of them. */
export class FailureLimiter {
  readonly #max: number
  readonly #windowMs: number
  readonly #now: () => number
  #failures: number[] = []

  constructor(max: number, windowMs: number, now: () => number = () => Date.now()) {
    this.#max = max
    this.#windowMs = windowMs
    this.#now = now
  }

  #prune(): void {
    const limit = this.#now() - this.#windowMs
    this.#failures = this.#failures.filter(t => t > limit)
  }

  /** Seconds until a new attempt is allowed, or 0 when it is allowed now. */
  retryAfterSec(): number {
    this.#prune()
    if (this.#failures.length < this.#max) return 0
    const oldest = this.#failures[0] ?? this.#now()
    return Math.max(1, Math.ceil((oldest + this.#windowMs - this.#now()) / 1000))
  }

  recordFailure(): void {
    this.#prune()
    this.#failures.push(this.#now())
  }
}

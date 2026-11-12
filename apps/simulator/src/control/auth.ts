/**
 * Authentication of the control API. A bearer token or a stateless session cookie.
 * The cookie value is an HMAC-SHA256 keyed with the token: no server state, and the token never leaves the server.
 */
import { createHash, createHmac, timingSafeEqual } from 'node:crypto'

export const COOKIE_NAME = 'sim_session'
const COOKIE_MAX_AGE_SEC = 8 * 3600
const COOKIE_MESSAGE = 'gchub-sim-console-session-v1'

function digest(value: string): Buffer {
  return createHash('sha256').update(value).digest()
}

/** Constant-time comparison of two strings of any length. */
export function safeEqual(a: string, b: string): boolean {
  return timingSafeEqual(digest(a), digest(b))
}

export function sessionValue(token: string): string {
  return createHmac('sha256', token).update(COOKIE_MESSAGE).digest('hex')
}

export function sessionCookie(token: string): string {
  return `${COOKIE_NAME}=${sessionValue(token)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${COOKIE_MAX_AGE_SEC}`
}

export function clearedCookie(): string {
  return `${COOKIE_NAME}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`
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
export function checkCredentials(token: string, authorization: string | undefined, cookieHeader: string | undefined): AuthResult {
  if (authorization !== undefined) {
    const match = /^Bearer (\S{1,512})$/.exec(authorization)
    return match?.[1] !== undefined && safeEqual(match[1], token) ? 'ok' : 'bad'
  }
  const cookie = readCookie(cookieHeader, COOKIE_NAME)
  if (cookie === null) return 'none'
  return safeEqual(cookie, sessionValue(token)) ? 'ok' : 'bad'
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

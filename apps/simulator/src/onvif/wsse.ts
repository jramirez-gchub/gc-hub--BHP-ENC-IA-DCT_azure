/**
 * WS-Security UsernameToken with PasswordDigest. Legacy (ONVIF Profile S): accepted only when enabled.
 * PasswordDigest = Base64(SHA-1(nonce + created + password)) is fixed by the OASIS profile; it is not our choice.
 * Rules: Nonce and Created are mandatory, Created must be inside the freshness window, and a nonce is accepted once.
 * Plain-text passwords are refused.
 */
import { createHash } from 'node:crypto'
import { safeEqual } from './digest.ts'
import { NS } from './soap.ts'
import { attribute, child, textOf } from './xml.ts'
import type { XmlElement } from './xml.ts'
import { parseDateTime } from './time.ts'

const PASSWORD_DIGEST = 'http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-username-token-profile-1.0#PasswordDigest'

export interface WsseOptions {
  username: string
  password: string
  /** Accepted distance between Created and the device clock. Default 5 min. */
  windowMs?: number
  /** Maximum number of remembered nonces. Default 4096. */
  maxNonces?: number
}

export type WsseResult =
  | { ok: true }
  | { ok: false, reason: 'missing' | 'malformed' | 'stale' | 'replay' | 'bad_credentials' }

export class WsseAuthenticator {
  readonly #username: string
  readonly #password: string
  readonly #windowMs: number
  readonly #maxNonces: number
  /** nonce -> time (device clock, ms) after which it can be forgotten. */
  readonly #seen = new Map<string, number>()

  constructor(options: WsseOptions) {
    this.#username = options.username
    this.#password = options.password
    this.#windowMs = options.windowMs ?? 5 * 60_000
    this.#maxNonces = options.maxNonces ?? 4096
  }

  /** `nowMs` is the device clock (it can carry a simulated offset). */
  verify(header: XmlElement | undefined, nowMs: number): WsseResult {
    const security = child(header, NS.wsse, 'Security')
    const token = child(security, NS.wsse, 'UsernameToken')
    if (token === undefined) return { ok: false, reason: 'missing' }
    const username = textOf(child(token, NS.wsse, 'Username'))
    const passwordEl = child(token, NS.wsse, 'Password')
    const password = textOf(passwordEl)
    const nonceText = textOf(child(token, NS.wsse, 'Nonce'))
    const created = textOf(child(token, NS.wsu, 'Created'))
    if (username === undefined || password === undefined || nonceText === undefined || created === undefined) return { ok: false, reason: 'malformed' }
    if (attribute(passwordEl, 'Type') !== PASSWORD_DIGEST) return { ok: false, reason: 'malformed' }
    if (!/^[A-Za-z0-9+/]{16,88}={0,2}$/.test(nonceText) || !/^[A-Za-z0-9+/]{27}=$/.test(password)) return { ok: false, reason: 'malformed' }
    const nonce = Buffer.from(nonceText, 'base64')
    if (nonce.length < 12 || nonce.length > 64) return { ok: false, reason: 'malformed' }
    const createdMs = parseDateTime(created)
    if (createdMs === null) return { ok: false, reason: 'malformed' }
    if (Math.abs(nowMs - createdMs) > this.#windowMs) return { ok: false, reason: 'stale' }
    const expected = createHash('sha1').update(Buffer.concat([nonce, Buffer.from(created, 'utf8'), Buffer.from(this.#password, 'utf8')])).digest('base64')
    const userOk = safeEqual(username, this.#username)
    const passOk = safeEqual(password, expected)
    if (!(userOk && passOk)) return { ok: false, reason: 'bad_credentials' }
    this.#prune(nowMs)
    if (this.#seen.has(nonceText)) return { ok: false, reason: 'replay' }
    if (this.#seen.size >= this.#maxNonces) {
      // Full: refuse rather than forget a nonce that is still inside the window.
      return { ok: false, reason: 'replay' }
    }
    this.#seen.set(nonceText, createdMs + 2 * this.#windowMs)
    return { ok: true }
  }

  #prune(nowMs: number): void {
    for (const [nonce, until] of this.#seen) {
      if (until <= nowMs) this.#seen.delete(nonce)
    }
  }
}

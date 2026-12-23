// Command signing: detached JWS compact (RFC 7515 + RFC 7797 style, EdDSA / Ed25519).
// The cloud signs the canonical JSON of the request event. The edge verifies it.
// Keys are parameters. This file holds no secret.
import { createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify } from 'node:crypto'
import type { KeyObject } from 'node:crypto'
import type { CommandErrorCode } from './messages.ts'

export const JWS_HEADER = { alg: 'EdDSA', typ: 'gchub-cmd+jws' } as const
const HEADER_B64 = Buffer.from(JSON.stringify(JWS_HEADER)).toString('base64url')
/**
 * Header of a release signature (`cfg/release`, ADR 0028). Another `typ` than a command: a command signature never
 * verifies as a release, and a release signature never verifies as a command.
 */
export const RELEASE_JWS_HEADER = { alg: 'EdDSA', typ: 'gchub-release+jws' } as const
const RELEASE_HEADER_B64 = Buffer.from(JSON.stringify(RELEASE_JWS_HEADER)).toString('base64url')

/** Longest allowed time between the event `time` and `data.expiresAt`. */
export const MAX_COMMAND_TTL_SEC = 300
export const DEFAULT_MAX_SKEW_SEC = 30

/** The parts of a command request event that signing and verification need. */
export interface SignableCommandEvent {
  time: string
  data: { expiresAt: string, jti: string }
}

/** JSON with sorted keys and no spaces. Same value, same bytes. Throws on values JSON cannot carry. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return JSON.stringify(value)
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new TypeError('Non-finite number')
    return JSON.stringify(value)
  }
  if (Array.isArray(value)) return `[${value.map(item => canonicalJson(item)).join(',')}]`
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>
    const parts = Object.keys(record)
      .sort()
      .map(key => `${JSON.stringify(key)}:${canonicalJson(record[key])}`)
    return `{${parts.join(',')}}`
  }
  throw new TypeError('Unsupported value in canonical JSON')
}

function signingInput(event: unknown, headerB64 = HEADER_B64): Buffer {
  const payload = Buffer.from(canonicalJson(event), 'utf8').toString('base64url')
  return Buffer.from(`${headerB64}.${payload}`, 'ascii')
}

/** Create an Ed25519 key pair. For tests and development. Production keys come from the secret store. */
export function generateSigningKeyPair(): { privateKey: KeyObject, publicKey: KeyObject } {
  return generateKeyPairSync('ed25519')
}

export function privateKeyFromPem(pem: string): KeyObject {
  return createPrivateKey(pem)
}

export function publicKeyFromPem(pem: string): KeyObject {
  return createPublicKey(pem)
}

/** Sign a command request event. Returns a detached JWS compact: `header..signature`. */
export function signCommand(event: SignableCommandEvent, privateKey: KeyObject): string {
  const signature = sign(null, signingInput(event), privateKey)
  return `${HEADER_B64}..${signature.toString('base64url')}`
}

export type VerifyFailureReason
  = | 'malformed'
    | 'bad_signature'
    | 'expired'
    | 'future_dated'
    | 'ttl_too_long'
    | 'replayed'
    | 'replay_guard_full'

export type VerifyResult = { ok: true, jti: string } | { ok: false, reason: VerifyFailureReason }

export interface VerifyOptions {
  /** Current time. Injected for tests. */
  now: Date | number
  /** Allowed clock difference between the cloud and the edge. Default 30 s. */
  maxSkewSec?: number
  /** When set, a valid command also passes the replay check. */
  replayGuard?: ReplayGuard
}

function toMs(value: Date | number): number {
  return typeof value === 'number' ? value : value.getTime()
}

/** Verify signature, freshness and (if a guard is given) replay. Never throws on bad input. */
export function verifyCommand(
  event: SignableCommandEvent,
  jws: string,
  publicKey: KeyObject,
  options: VerifyOptions,
): VerifyResult {
  try {
    if (typeof jws !== 'string' || jws.length > 512) return { ok: false, reason: 'malformed' }
    const parts = jws.split('.')
    if (parts.length !== 3 || parts[0] !== HEADER_B64 || parts[1] !== '') return { ok: false, reason: 'malformed' }
    const signature = Buffer.from(parts[2] as string, 'base64url')
    if (signature.length !== 64) return { ok: false, reason: 'malformed' }
    if (!verify(null, signingInput(event), publicKey, signature)) return { ok: false, reason: 'bad_signature' }

    const now = toMs(options.now)
    const skewMs = (options.maxSkewSec ?? DEFAULT_MAX_SKEW_SEC) * 1000
    const issuedMs = Date.parse(event.time)
    const expiresMs = Date.parse(event.data.expiresAt)
    if (Number.isNaN(issuedMs) || Number.isNaN(expiresMs)) return { ok: false, reason: 'malformed' }
    if (issuedMs > now + skewMs) return { ok: false, reason: 'future_dated' }
    if (expiresMs - issuedMs > MAX_COMMAND_TTL_SEC * 1000) return { ok: false, reason: 'ttl_too_long' }
    if (expiresMs < now) return { ok: false, reason: 'expired' }

    if (options.replayGuard) {
      const outcome = options.replayGuard.check(event.data.jti, expiresMs + skewMs, now)
      if (outcome !== 'new') return { ok: false, reason: outcome === 'full' ? 'replay_guard_full' : 'replayed' }
    }
    return { ok: true, jti: event.data.jti }
  } catch {
    return { ok: false, reason: 'malformed' }
  }
}

/**
 * Sign a release event (`cfg/release`) with the release key. Returns a detached JWS compact: `header..signature`.
 * The release key is not the command key (ADR 0028).
 */
export function signRelease(event: unknown, privateKey: KeyObject): string {
  const signature = sign(null, signingInput(event, RELEASE_HEADER_B64), privateKey)
  return `${RELEASE_HEADER_B64}..${signature.toString('base64url')}`
}

export type ReleaseVerifyResult = { ok: true } | { ok: false, reason: 'malformed' | 'bad_signature' }

/**
 * Verify the signature of a release event. No freshness check: the message is retained and comes again after a
 * restart. The edge protects against replay with the `sequence` of the release. Never throws on bad input.
 */
export function verifyRelease(event: unknown, jws: string, publicKey: KeyObject): ReleaseVerifyResult {
  try {
    if (typeof jws !== 'string' || jws.length > 512) return { ok: false, reason: 'malformed' }
    const parts = jws.split('.')
    if (parts.length !== 3 || parts[0] !== RELEASE_HEADER_B64 || parts[1] !== '') return { ok: false, reason: 'malformed' }
    const signature = Buffer.from(parts[2] as string, 'base64url')
    if (signature.length !== 64) return { ok: false, reason: 'malformed' }
    return verify(null, signingInput(event, RELEASE_HEADER_B64), publicKey, signature) ? { ok: true } : { ok: false, reason: 'bad_signature' }
  } catch {
    return { ok: false, reason: 'malformed' }
  }
}

/** Error code for the command response that matches a verification failure. */
export function commandErrorFor(reason: VerifyFailureReason): CommandErrorCode {
  switch (reason) {
    case 'expired': return 'expired'
    case 'replayed': return 'replayed'
    case 'replay_guard_full': return 'busy'
    default: return 'bad_signature'
  }
}

/** Remembers each `jti` until its expiry. Bounded. When full, it fails closed (rejects new ids). */
export class ReplayGuard {
  private readonly entries = new Map<string, number>()
  private readonly maxEntries: number

  constructor(maxEntries = 10_000) {
    if (!Number.isInteger(maxEntries) || maxEntries < 1) throw new RangeError('maxEntries must be a positive integer')
    this.maxEntries = maxEntries
  }

  check(jti: string, rememberUntilMs: number, nowMs: number): 'new' | 'replayed' | 'full' {
    this.purge(nowMs)
    if (this.entries.has(jti)) return 'replayed'
    if (this.entries.size >= this.maxEntries) return 'full'
    this.entries.set(jti, rememberUntilMs)
    return 'new'
  }

  get size(): number {
    return this.entries.size
  }

  private purge(nowMs: number): void {
    for (const [jti, until] of this.entries) {
      if (until < nowMs) this.entries.delete(jti)
    }
  }
}

/** Name of the MQTT 5 user property that carries the detached JWS of a command. */
export const JWS_USER_PROPERTY = 'jws'

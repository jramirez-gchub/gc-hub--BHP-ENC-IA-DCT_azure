/**
 * HTTP Digest authentication, server side (RFC 7616), as ONVIF Profile T requires.
 * - Algorithms: SHA-256 always; MD5 only when enabled (old clients). No `-sess` variants.
 * - `qop=auth` is mandatory. `auth-int` is not offered.
 * - Server nonces are random, expire, and accept each nonce count once and in increasing order (replay protection).
 * - Every secret comparison is constant time.
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'

export type DigestAlgorithm = 'SHA-256' | 'MD5'

export interface DigestOptions {
  realm: string
  username: string
  password: string
  algorithms: readonly DigestAlgorithm[]
  /** Nonce lifetime. Default 5 min. */
  nonceTtlMs?: number
  /** Maximum number of live nonces. The oldest is dropped first. Default 4096. */
  maxNonces?: number
  /** Wall clock in ms. Tests inject a fake one. */
  now?: () => number
}

export type DigestResult =
  | { ok: true }
  | { ok: false, reason: 'missing' | 'malformed' | 'stale' | 'replay' | 'bad_credentials' }

interface NonceState {
  expiresAt: number
  lastNc: number
}

const HASH: Record<DigestAlgorithm, string> = { 'SHA-256': 'sha256', 'MD5': 'md5' }
const MAX_HEADER = 2048

function hash(algorithm: DigestAlgorithm, value: string): string {
  return createHash(HASH[algorithm]).update(value, 'utf8').digest('hex')
}

/** Constant-time comparison of two strings of any length (both are hashed first). */
export function safeEqual(a: string, b: string): boolean {
  const ha = createHash('sha256').update(a, 'utf8').digest()
  const hb = createHash('sha256').update(b, 'utf8').digest()
  return timingSafeEqual(ha, hb)
}

/** Parses `Digest k=v, k="v"` into a map. Returns null for anything unexpected. */
export function parseDigestHeader(header: string): Map<string, string> | null {
  if (header.length > MAX_HEADER || !/^Digest\s/i.test(header)) return null
  const rest = header.replace(/^Digest\s+/i, '')
  const params = new Map<string, string>()
  const re = /\s*([A-Za-z0-9_-]+)\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^\s,"]*))\s*(?:,|$)/y
  let pos = 0
  while (pos < rest.length) {
    re.lastIndex = pos
    const m = re.exec(rest)
    if (m === null || m[0].length === 0) return null
    const key = (m[1] ?? '').toLowerCase()
    if (params.has(key)) return null
    params.set(key, m[2] !== undefined ? m[2].replace(/\\(.)/g, '$1') : (m[3] ?? ''))
    pos = re.lastIndex
  }
  return params
}

export class DigestAuthenticator {
  readonly #o: Required<Omit<DigestOptions, 'now'>> & { now: () => number }
  readonly #nonces = new Map<string, NonceState>()

  constructor(options: DigestOptions) {
    if (options.algorithms.length === 0) throw new RangeError('at least one digest algorithm is required')
    this.#o = {
      nonceTtlMs: 5 * 60_000,
      maxNonces: 4096,
      now: () => Date.now(),
      ...options,
    }
  }

  /** `WWW-Authenticate` values: one challenge per algorithm, strongest first, all with the same new nonce. */
  challenge(stale = false): string[] {
    const nonce = this.#newNonce()
    return this.#o.algorithms.map(algorithm =>
      `Digest realm="${this.#o.realm}", qop="auth", algorithm=${algorithm}, nonce="${nonce}"${stale ? ', stale=true' : ''}`)
  }

  verify(method: string, uri: string, header: string | undefined): DigestResult {
    if (header === undefined) return { ok: false, reason: 'missing' }
    const p = parseDigestHeader(header)
    if (p === null) return { ok: false, reason: 'malformed' }
    const username = p.get('username')
    const realm = p.get('realm')
    const nonce = p.get('nonce')
    const digestUri = p.get('uri')
    const response = p.get('response')
    const qop = p.get('qop')
    const nc = p.get('nc')
    const cnonce = p.get('cnonce')
    const algorithmText = p.get('algorithm') ?? 'MD5'
    const algorithm = this.#o.algorithms.find(a => a.toLowerCase() === algorithmText.toLowerCase())
    if (username === undefined || realm === undefined || nonce === undefined || digestUri === undefined || response === undefined) {
      return { ok: false, reason: 'malformed' }
    }
    if (algorithm === undefined || qop !== 'auth' || nc === undefined || !/^[0-9a-fA-F]{8}$/.test(nc) || cnonce === undefined || cnonce.length === 0 || cnonce.length > 128) {
      return { ok: false, reason: 'malformed' }
    }
    if (realm !== this.#o.realm || digestUri !== uri) return { ok: false, reason: 'malformed' }
    const state = this.#nonces.get(nonce)
    const now = this.#o.now()
    if (state === undefined || state.expiresAt <= now) {
      this.#nonces.delete(nonce)
      return { ok: false, reason: 'stale' }
    }
    // Compute the expected answer with the configured user, so that a wrong user costs the same time.
    const ha1 = hash(algorithm, `${this.#o.username}:${this.#o.realm}:${this.#o.password}`)
    const ha2 = hash(algorithm, `${method}:${digestUri}`)
    const expected = hash(algorithm, `${ha1}:${nonce}:${nc}:${cnonce}:${qop}:${ha2}`)
    const userOk = safeEqual(username, this.#o.username)
    const responseOk = safeEqual(response.toLowerCase(), expected)
    if (!(userOk && responseOk)) return { ok: false, reason: 'bad_credentials' }
    const count = Number.parseInt(nc, 16)
    if (count <= state.lastNc) return { ok: false, reason: 'replay' }
    state.lastNc = count
    return { ok: true }
  }

  get liveNonces(): number {
    return this.#nonces.size
  }

  #newNonce(): string {
    const now = this.#o.now()
    if (this.#nonces.size >= this.#o.maxNonces) {
      for (const [key, value] of this.#nonces) {
        if (value.expiresAt <= now) this.#nonces.delete(key)
      }
      while (this.#nonces.size >= this.#o.maxNonces) {
        const oldest = this.#nonces.keys().next()
        if (oldest.done === true) break
        this.#nonces.delete(oldest.value)
      }
    }
    const nonce = randomBytes(18).toString('base64url')
    this.#nonces.set(nonce, { expiresAt: now + this.#o.nonceTtlMs, lastNc: 0 })
    return nonce
  }
}

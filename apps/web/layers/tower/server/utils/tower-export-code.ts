// Verification code of an evidence export (ADR 0021). The server computes it, the file prints it and the audit entry
// keeps it. Only the server knows the key: a user who reads an export id cannot draw a file with a valid code.
// The key never leaves this module: no log line, no response and no audit entry has it or the full MAC.
import { createHmac, hkdfSync, timingSafeEqual } from 'node:crypto'

/** HKDF context of the key. A new version of the code changes the label (and old codes stop matching). */
export const EXPORT_CODE_CONTEXT = 'gchub/evidence-export/v1'
const HKDF_SALT = 'gchub'
/** The same minimum as `deriveSecret` of Nuxt for `appSecret`. */
const MIN_SECRET_LENGTH = 32
/** Crockford base32: no I, L, O or U. */
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'
/** 10 characters of 5 bits: the first 50 bits of the HMAC-SHA-256. */
const CODE_CHARS = 10

export interface ExportCodeInput {
  exportId: string
  findingId: string
  /** IdP subject of the person who exported. */
  sub: string
  /** ISO time of the export: the `exportedAt` of the answer and the `at` of the audit entry. */
  exportedAt: string
}

/** Audit entry of an export, as the audit keeps it (`AuditEntry` of tower-data.ts). */
export interface ExportAuditLike {
  at: string
  user: { sub: string }
  target: { id: string, exportId?: string } | null
}

/**
 * Dedicated key of the codes: HKDF-SHA-256 of the app secret (`runtimeConfig.appSecret`, `NUXT_APP_SECRET`, the same
 * secret that seals the session cookie) with a fixed context. Throws a generic 500 without a secret of 32 characters.
 */
export function exportCodeKey(appSecret: unknown): Buffer {
  if (typeof appSecret !== 'string' || appSecret.length < MIN_SECRET_LENGTH) {
    throw createError({ statusCode: 500, statusMessage: 'Server Error' })
  }
  return Buffer.from(hkdfSync('sha256', appSecret, HKDF_SALT, EXPORT_CODE_CONTEXT, 32))
}

let cached: { secret: string, key: Buffer } | null = null

/** The key from the private runtime config. Derived once per secret value. */
export function exportCodeKeyFromConfig(): Buffer {
  const secret = (useRuntimeConfig() as { appSecret?: unknown }).appSecret
  if (cached && cached.secret === secret) return cached.key
  const key = exportCodeKey(secret)
  cached = { secret: secret as string, key }
  return key
}

/**
 * `K7Q2-M9TX-4B`: HMAC-SHA-256 of `exportId|findingId|sub|exportedAt`, truncated to 50 bits, in Crockford base32. The
 * separator cannot be ambiguous: the export id, the finding id (UUID) and the ISO time have fixed formats without `|`.
 */
export function exportVerificationCode(key: Buffer, input: ExportCodeInput): string {
  const mac = createHmac('sha256', key).update(`${input.exportId}|${input.findingId}|${input.sub}|${input.exportedAt}`).digest()
  let bits = 0n
  for (const byte of mac.subarray(0, 7)) bits = (bits << 8n) | BigInt(byte)
  bits >>= 6n
  let code = ''
  for (let i = CODE_CHARS - 1; i >= 0; i--) code += ALPHABET[Number((bits >> BigInt(i * 5)) & 31n)]
  return `${code.slice(0, 4)}-${code.slice(4, 8)}-${code.slice(8)}`
}

/** A code as a person types it: no dashes or spaces, upper case, and the Crockford aliases (I and L = 1, O = 0). */
export function normalizeExportCode(code: string): string {
  return code.toUpperCase().replace(/[\s-]/g, '').replace(/[IL]/g, '1').replace(/O/g, '0')
}

/**
 * True when `code` (for example the code of a leaked file) is the code of the export in the audit entry. The entry
 * gives the export id, the finding, the user and the time. Timing-safe compare. Use: an audit review on the server.
 */
export function verifyExportCode(key: Buffer, entry: ExportAuditLike, code: string): boolean {
  if (!entry.target?.exportId || code.length > 40) return false
  const expected = Buffer.from(normalizeExportCode(exportVerificationCode(key, { exportId: entry.target.exportId, findingId: entry.target.id, sub: entry.user.sub, exportedAt: entry.at })))
  const given = Buffer.from(normalizeExportCode(code))
  return given.length === expected.length && timingSafeEqual(given, expected)
}

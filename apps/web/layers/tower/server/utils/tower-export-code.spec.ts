// Verification code of an evidence export (ADR 0021): key derivation, format, and the check of an audit entry.
import { randomBytes } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { testRuntimeConfig } from '~~/server/tests/runtime-config'
import { VERIFICATION_CODE } from '../../shared/tower'
import { exportCodeKey, exportCodeKeyFromConfig, exportVerificationCode, normalizeExportCode, verifyExportCode } from './tower-export-code'

const SECRET = randomBytes(32).toString('hex')
const KEY = exportCodeKey(SECRET)
const INPUT = { exportId: 'EXP-2026-000123', findingId: '7c1f3b8e-4a8e-4d7b-9a51-1f3c0e2d9b10', sub: 'analyst-sub', exportedAt: '2026-11-13T19:02:40.000Z' }
const ENTRY = { at: INPUT.exportedAt, user: { sub: INPUT.sub }, target: { kind: 'finding', id: INPUT.findingId, exportId: INPUT.exportId } }

describe('exportVerificationCode', () => {
  it('gives 10 Crockford base32 characters in groups of 4, 4 and 2', () => {
    const code = exportVerificationCode(KEY, INPUT)
    expect(code).toMatch(VERIFICATION_CODE)
    expect(code.replaceAll('-', '')).toHaveLength(10)
    expect(code).not.toMatch(/[ILOU]/)
  })

  it('is stable for the same input and key', () => {
    expect(exportVerificationCode(exportCodeKey(SECRET), INPUT)).toBe(exportVerificationCode(KEY, INPUT))
  })

  it.each([
    ['export id', { exportId: 'EXP-2026-000124' }],
    ['finding', { findingId: '7c1f3b8e-4a8e-4d7b-9a51-1f3c0e2d9b11' }],
    ['user', { sub: 'admin-sub' }],
    ['time', { exportedAt: '2026-11-13T19:02:41.000Z' }],
  ])('changes with the %s', (_, change) => {
    expect(exportVerificationCode(KEY, { ...INPUT, ...change })).not.toBe(exportVerificationCode(KEY, INPUT))
  })

  it('changes with the app secret: only the server can compute it', () => {
    expect(exportVerificationCode(exportCodeKey(randomBytes(32).toString('hex')), INPUT)).not.toBe(exportVerificationCode(KEY, INPUT))
  })

  it('derives a key that is not the app secret', () => {
    expect(KEY).toHaveLength(32)
    expect(KEY.toString('hex')).not.toBe(SECRET.slice(0, 64))
    expect(KEY.includes(Buffer.from(SECRET))).toBe(false)
  })

  it.each([undefined, '', 'short-secret', 42, ['x'.repeat(40)]])('refuses an app secret that is missing or shorter than 32 characters (%j)', (secret) => {
    expect(() => exportCodeKey(secret)).toThrow()
  })

  it('reads the key from the private runtime config', () => {
    expect(exportCodeKeyFromConfig().equals(exportCodeKey(testRuntimeConfig.appSecret))).toBe(true)
  })
})

describe('verifyExportCode (audit review)', () => {
  const code = exportVerificationCode(KEY, INPUT)

  it('accepts the code of the audit entry, also typed in lower case, without dashes or with the Crockford aliases', () => {
    expect(verifyExportCode(KEY, ENTRY, code)).toBe(true)
    expect(verifyExportCode(KEY, ENTRY, code.toLowerCase())).toBe(true)
    expect(verifyExportCode(KEY, ENTRY, code.replaceAll('-', ''))).toBe(true)
    expect(normalizeExportCode('k7q2-m9tx-4b')).toBe('K7Q2M9TX4B')
    expect(normalizeExportCode('IlO0')).toBe('1100')
  })

  it('refuses the code of another export, another user, another time or another key', () => {
    expect(verifyExportCode(KEY, { ...ENTRY, target: { ...ENTRY.target, exportId: 'EXP-2026-000124' } }, code)).toBe(false)
    expect(verifyExportCode(KEY, { ...ENTRY, user: { sub: 'admin-sub' } }, code)).toBe(false)
    expect(verifyExportCode(KEY, { ...ENTRY, at: '2026-11-13T19:02:41.000Z' }, code)).toBe(false)
    expect(verifyExportCode(exportCodeKey(randomBytes(32).toString('hex')), ENTRY, code)).toBe(false)
  })

  it('refuses a wrong, short or long code and an entry without an export id', () => {
    const last = code.at(-1) === '0' ? '1' : '0'
    expect(verifyExportCode(KEY, ENTRY, `${code.slice(0, -1)}${last}`)).toBe(false)
    expect(verifyExportCode(KEY, ENTRY, code.slice(0, 6))).toBe(false)
    expect(verifyExportCode(KEY, ENTRY, `${code}${code}`)).toBe(false)
    expect(verifyExportCode(KEY, ENTRY, 'x'.repeat(1000))).toBe(false)
    expect(verifyExportCode(KEY, ENTRY, '')).toBe(false)
    expect(verifyExportCode(KEY, { ...ENTRY, target: { id: INPUT.findingId } }, code)).toBe(false)
    expect(verifyExportCode(KEY, { ...ENTRY, target: null }, code)).toBe(false)
  })
})

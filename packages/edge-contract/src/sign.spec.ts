import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { canonicalJson, commandErrorFor, generateSigningKeyPair, ReplayGuard, signCommand, signRelease, verifyCommand, verifyRelease } from './sign.ts'
import * as s from './testing/samples.ts'

const NOW = Date.parse('2026-11-12T13:00:00Z')

function command(overrides: { time?: string, expiresAt?: string, jti?: string } = {}) {
  const event = s.cloudEvent(s.MESSAGE_TYPES.ptzReq, { ...s.ptzSample, expiresAt: overrides.expiresAt ?? '2026-11-12T13:00:10Z', jti: overrides.jti ?? s.UUID_B })
  return { ...event, time: overrides.time ?? '2026-11-12T13:00:00Z' }
}

describe('canonicalJson', () => {
  it('sorts keys and is stable', () => {
    expect(canonicalJson({ b: 1, a: [{ d: 1, c: 2 }] })).toBe('{"a":[{"c":2,"d":1}],"b":1}')
    expect(canonicalJson({ a: 1, b: 2 })).toBe(canonicalJson({ b: 2, a: 1 }))
  })

  it('writes small numbers as the shared vector (the Python edge checks the same file)', () => {
    const vector = JSON.parse(readFileSync(new URL('../signing/canonical-numbers.json', import.meta.url), 'utf8')) as { value: unknown, canonical: string }
    expect(canonicalJson(vector.value)).toBe(vector.canonical)
  })

  it('throws on non-finite numbers and undefined', () => {
    expect(() => canonicalJson({ a: Infinity })).toThrow()
    expect(() => canonicalJson({ a: undefined })).toThrow()
  })
})

describe('signCommand and verifyCommand', () => {
  const keys = generateSigningKeyPair()

  it('verifies a valid signature and gives a detached JWS', () => {
    const event = command()
    const jws = signCommand(event, keys.privateKey)
    expect(jws.split('.')).toHaveLength(3)
    expect(jws.split('.')[1]).toBe('')
    expect(JSON.parse(Buffer.from(jws.split('.')[0] as string, 'base64url').toString())).toEqual({ alg: 'EdDSA', typ: 'gchub-cmd+jws' })
    expect(verifyCommand(event, jws, keys.publicKey, { now: NOW })).toEqual({ ok: true, jti: s.UUID_B })
  })

  it('fails when the payload changes', () => {
    const event = command()
    const jws = signCommand(event, keys.privateKey)
    const tampered = { ...event, data: { ...event.data, cameraId: 'P-01-PTZ-2' } }
    expect(verifyCommand(tampered, jws, keys.publicKey, { now: NOW })).toEqual({ ok: false, reason: 'bad_signature' })
    const moved = { ...event, seq: event.seq + 1 }
    expect(verifyCommand(moved, jws, keys.publicKey, { now: NOW })).toEqual({ ok: false, reason: 'bad_signature' })
  })

  it('fails with the wrong key', () => {
    const event = command()
    const jws = signCommand(event, keys.privateKey)
    const other = generateSigningKeyPair()
    expect(verifyCommand(event, jws, other.publicKey, { now: NOW })).toEqual({ ok: false, reason: 'bad_signature' })
  })

  it('fails when expired, and accepts up to the expiry', () => {
    const event = command()
    const jws = signCommand(event, keys.privateKey)
    expect(verifyCommand(event, jws, keys.publicKey, { now: NOW + 10_001 })).toEqual({ ok: false, reason: 'expired' })
    expect(verifyCommand(event, jws, keys.publicKey, { now: NOW + 10_000 }).ok).toBe(true)
  })

  it('fails when future-dated beyond the skew', () => {
    const event = command({ time: '2026-11-12T13:05:00Z', expiresAt: '2026-11-12T13:05:10Z' })
    const jws = signCommand(event, keys.privateKey)
    expect(verifyCommand(event, jws, keys.publicKey, { now: NOW })).toEqual({ ok: false, reason: 'future_dated' })
    expect(verifyCommand(event, jws, keys.publicKey, { now: NOW, maxSkewSec: 600 }).ok).toBe(true)
  })

  it('fails when the lifetime is too long', () => {
    const event = command({ expiresAt: '2026-11-12T13:10:00Z' })
    const jws = signCommand(event, keys.privateKey)
    expect(verifyCommand(event, jws, keys.publicKey, { now: NOW })).toEqual({ ok: false, reason: 'ttl_too_long' })
  })

  it('fails on a replayed jti and lets another jti pass', () => {
    const guard = new ReplayGuard()
    const event = command()
    const jws = signCommand(event, keys.privateKey)
    expect(verifyCommand(event, jws, keys.publicKey, { now: NOW, replayGuard: guard }).ok).toBe(true)
    expect(verifyCommand(event, jws, keys.publicKey, { now: NOW + 1000, replayGuard: guard })).toEqual({ ok: false, reason: 'replayed' })
    const next = command({ jti: s.UUID_C })
    expect(verifyCommand(next, signCommand(next, keys.privateKey), keys.publicKey, { now: NOW, replayGuard: guard }).ok).toBe(true)
  })

  it('rejects malformed JWS values without throwing', () => {
    const event = command()
    const good = signCommand(event, keys.privateKey)
    const [header, , signature] = good.split('.') as [string, string, string]
    for (const jws of ['', 'a.b.c', `${header}.payload.${signature}`, `${header}..`, `${header}..AAAA`, 'x'.repeat(600), `none..${signature}`]) {
      expect(verifyCommand(event, jws, keys.publicKey, { now: NOW }).ok).toBe(false)
    }
  })

  it('maps failures to command error codes', () => {
    expect(commandErrorFor('expired')).toBe('expired')
    expect(commandErrorFor('replayed')).toBe('replayed')
    expect(commandErrorFor('replay_guard_full')).toBe('busy')
    expect(commandErrorFor('bad_signature')).toBe('bad_signature')
    expect(commandErrorFor('future_dated')).toBe('bad_signature')
  })
})

describe('ReplayGuard', () => {
  it('forgets a jti after its expiry', () => {
    const guard = new ReplayGuard()
    expect(guard.check('a', 1000, 0)).toBe('new')
    expect(guard.check('a', 1000, 500)).toBe('replayed')
    expect(guard.check('a', 3000, 2000)).toBe('new')
  })

  it('is bounded and fails closed when full', () => {
    const guard = new ReplayGuard(2)
    expect(guard.check('a', 1000, 0)).toBe('new')
    expect(guard.check('b', 1000, 0)).toBe('new')
    expect(guard.check('c', 1000, 0)).toBe('full')
    expect(guard.size).toBe(2)
    expect(guard.check('c', 5000, 2000)).toBe('new')
  })
})

describe('signRelease and verifyRelease (ADR 0028)', () => {
  const keys = generateSigningKeyPair()
  const release = () => s.cloudEvent(s.MESSAGE_TYPES.cfgRelease, s.releaseSample)

  it('verifies a release signed with the release key, with its own JWS type', () => {
    const event = release()
    const jws = signRelease(event, keys.privateKey)
    expect(JSON.parse(Buffer.from(jws.split('.')[0] as string, 'base64url').toString())).toEqual({ alg: 'EdDSA', typ: 'gchub-release+jws' })
    expect(verifyRelease(event, jws, keys.publicKey)).toEqual({ ok: true })
  })

  it('has no freshness check: a retained release verifies after a long time', () => {
    const event = { ...release(), time: '2020-01-01T00:00:00Z' }
    expect(verifyRelease(event, signRelease(event, keys.privateKey), keys.publicKey)).toEqual({ ok: true })
  })

  it('refuses a changed release, another key and a command signature', () => {
    const event = release()
    const jws = signRelease(event, keys.privateKey)
    const changed = { ...event, data: { ...event.data, sequence: 4 } }
    expect(verifyRelease(changed, jws, keys.publicKey)).toEqual({ ok: false, reason: 'bad_signature' })
    expect(verifyRelease(event, jws, generateSigningKeyPair().publicKey)).toEqual({ ok: false, reason: 'bad_signature' })
    const asCommand = signCommand({ ...event, data: { ...event.data, expiresAt: '2026-11-12T13:00:10Z', jti: s.UUID_B } } as never, keys.privateKey)
    expect(verifyRelease(event, asCommand, keys.publicKey)).toEqual({ ok: false, reason: 'malformed' })
  })

  it('a release signature never verifies as a command', () => {
    const event = command()
    const jws = signRelease(event, keys.privateKey)
    expect(verifyCommand(event, jws, keys.publicKey, { now: NOW })).toEqual({ ok: false, reason: 'malformed' })
  })

  it.each(['', 'a.b', 'x'.repeat(513)])('refuses the malformed JWS %j without throwing', (jws) => {
    expect(verifyRelease(release(), jws, keys.publicKey)).toEqual({ ok: false, reason: 'malformed' })
  })
})

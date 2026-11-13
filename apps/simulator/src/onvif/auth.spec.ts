import { createHash, randomBytes } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { OnvifAuth } from './auth.ts'
import { DigestAuthenticator, parseDigestHeader } from './digest.ts'
import { NS } from './soap.ts'
import { digestHeader, testCredentials } from './test-support.ts'
import { WsseAuthenticator } from './wsse.ts'
import { parseXml } from './xml.ts'
import type { XmlElement } from './xml.ts'

const URI = '/onvif/p01-ptz1/ptz_service'

function clock(start = 1_800_000_000_000): { now: () => number, advance: (ms: number) => void } {
  let t = start
  return { now: () => t, advance: (ms: number) => { t += ms } }
}

function nonceOf(challenge: string): string {
  return /nonce="([^"]+)"/.exec(challenge)?.[1] ?? ''
}

describe('HTTP Digest (RFC 7616)', () => {
  const creds = testCredentials()
  const make = (algorithms: ('SHA-256' | 'MD5')[] = ['SHA-256'], c = clock()) =>
    ({ auth: new DigestAuthenticator({ realm: 'r', ...creds, algorithms, now: c.now }), c })

  it('accepts a valid SHA-256 answer with qop=auth and offers only SHA-256 by default', () => {
    const { auth } = make()
    const challenges = auth.challenge()
    expect(challenges).toHaveLength(1)
    expect(challenges[0]).toMatch(/^Digest realm="r", qop="auth", algorithm=SHA-256, nonce="[A-Za-z0-9_-]{24}"$/)
    const header = digestHeader({ ...creds, realm: 'r', nonce: nonceOf(challenges[0]!), uri: URI, algorithm: 'SHA-256' })
    expect(auth.verify('POST', URI, header)).toEqual({ ok: true })
  })

  it('negotiates the algorithm: MD5 only when enabled, SHA-256 first', () => {
    const md5Off = make(['SHA-256'])
    const n = nonceOf(md5Off.auth.challenge()[0]!)
    expect(md5Off.auth.verify('POST', URI, digestHeader({ ...creds, realm: 'r', nonce: n, uri: URI, algorithm: 'MD5' }))).toEqual({ ok: false, reason: 'malformed' })
    const both = make(['SHA-256', 'MD5'])
    const offered = both.auth.challenge()
    expect(offered.map(c => /algorithm=([A-Z0-9-]+)/.exec(c)?.[1])).toEqual(['SHA-256', 'MD5'])
    expect(both.auth.verify('POST', URI, digestHeader({ ...creds, realm: 'r', nonce: nonceOf(offered[1]!), uri: URI, algorithm: 'MD5' }))).toEqual({ ok: true })
  })

  it('refuses a wrong password, a wrong user, another URI and a missing qop', () => {
    const { auth } = make()
    const nonce = nonceOf(auth.challenge()[0]!)
    const ok = { ...creds, realm: 'r', nonce, uri: URI, algorithm: 'SHA-256' as const }
    expect(auth.verify('POST', URI, digestHeader({ ...ok, password: 'wrong-password' }))).toEqual({ ok: false, reason: 'bad_credentials' })
    expect(auth.verify('POST', URI, digestHeader({ ...ok, username: 'admin' }))).toEqual({ ok: false, reason: 'bad_credentials' })
    expect(auth.verify('POST', '/onvif/p01-ptz2/ptz_service', digestHeader(ok))).toEqual({ ok: false, reason: 'malformed' })
    expect(auth.verify('POST', URI, digestHeader(ok).replace('qop=auth, ', ''))).toEqual({ ok: false, reason: 'malformed' })
    expect(auth.verify('POST', URI, undefined)).toEqual({ ok: false, reason: 'missing' })
    expect(auth.verify('POST', URI, 'Basic Zm9vOmJhcg==')).toEqual({ ok: false, reason: 'malformed' })
  })

  it('treats an expired or unknown nonce as stale', () => {
    const { auth, c } = make()
    const nonce = nonceOf(auth.challenge()[0]!)
    c.advance(5 * 60_000 + 1)
    expect(auth.verify('POST', URI, digestHeader({ ...creds, realm: 'r', nonce, uri: URI, algorithm: 'SHA-256' }))).toEqual({ ok: false, reason: 'stale' })
    expect(auth.verify('POST', URI, digestHeader({ ...creds, realm: 'r', nonce: 'forged', uri: URI, algorithm: 'SHA-256' }))).toEqual({ ok: false, reason: 'stale' })
    expect(auth.challenge(true)[0]).toContain('stale=true')
  })

  it('refuses a replayed or lower nonce count and accepts a higher one', () => {
    const { auth } = make()
    const nonce = nonceOf(auth.challenge()[0]!)
    const h = (nc: number): string => digestHeader({ ...creds, realm: 'r', nonce, uri: URI, algorithm: 'SHA-256', nc })
    expect(auth.verify('POST', URI, h(1))).toEqual({ ok: true })
    expect(auth.verify('POST', URI, h(1))).toEqual({ ok: false, reason: 'replay' })
    expect(auth.verify('POST', URI, h(3))).toEqual({ ok: true })
    expect(auth.verify('POST', URI, h(2))).toEqual({ ok: false, reason: 'replay' })
  })

  it('bounds the number of live nonces', () => {
    const auth = new DigestAuthenticator({ realm: 'r', ...creds, algorithms: ['SHA-256'], maxNonces: 3 })
    for (let i = 0; i < 10; i++) auth.challenge()
    expect(auth.liveNonces).toBe(3)
  })

  it('parses quoted and unquoted parameters strictly', () => {
    expect(parseDigestHeader('Digest a="x, y", b=z')).toEqual(new Map([['a', 'x, y'], ['b', 'z']]))
    expect(parseDigestHeader('Digest a="1", a="2"')).toBeNull()
    expect(parseDigestHeader(`Digest a="${'x'.repeat(3000)}"`)).toBeNull()
  })
})

function wsseHeader(input: { username: string, password: string, nonce?: Buffer, created: string, type?: string }): XmlElement {
  const nonce = input.nonce ?? randomBytes(16)
  const digest = createHash('sha1').update(Buffer.concat([nonce, Buffer.from(input.created), Buffer.from(input.password)])).digest('base64')
  const type = input.type ?? 'http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-username-token-profile-1.0#PasswordDigest'
  return parseXml(`<s:Header xmlns:s="${NS.env}"><Security xmlns="${NS.wsse}" s:mustUnderstand="1"><UsernameToken><Username>${input.username}</Username>`
    + `<Password Type="${type}">${type.endsWith('PasswordText') ? input.password : digest}</Password><Nonce>${nonce.toString('base64')}</Nonce>`
    + `<Created xmlns="${NS.wsu}">${input.created}</Created></UsernameToken></Security></s:Header>`)
}

describe('WS-UsernameToken (legacy)', () => {
  const creds = testCredentials()
  const now = Date.parse('2026-11-12T10:00:00Z')

  it('accepts a fresh digest once and refuses its replay', () => {
    const wsse = new WsseAuthenticator(creds)
    const nonce = randomBytes(16)
    const header = wsseHeader({ ...creds, nonce, created: '2026-11-12T09:59:00Z' })
    expect(wsse.verify(header, now)).toEqual({ ok: true })
    expect(wsse.verify(header, now + 1000)).toEqual({ ok: false, reason: 'replay' })
  })

  it('refuses a Created outside the 5 min window, a wrong password and a plain-text password', () => {
    const wsse = new WsseAuthenticator(creds)
    expect(wsse.verify(wsseHeader({ ...creds, created: '2026-11-12T09:54:59Z' }), now)).toEqual({ ok: false, reason: 'stale' })
    expect(wsse.verify(wsseHeader({ ...creds, created: '2026-11-12T10:05:01Z' }), now)).toEqual({ ok: false, reason: 'stale' })
    expect(wsse.verify(wsseHeader({ ...creds, password: 'nope-nope', created: '2026-11-12T10:00:00Z' }), now)).toEqual({ ok: false, reason: 'bad_credentials' })
    const text = wsseHeader({ ...creds, created: '2026-11-12T10:00:00Z', type: 'http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-username-token-profile-1.0#PasswordText' })
    expect(wsse.verify(text, now)).toEqual({ ok: false, reason: 'malformed' })
  })

  it('requires the nonce and the created time', () => {
    const wsse = new WsseAuthenticator(creds)
    const header = parseXml(`<s:Header xmlns:s="${NS.env}"><Security xmlns="${NS.wsse}"><UsernameToken><Username>edge</Username><Password Type="x">y</Password></UsernameToken></Security></s:Header>`)
    expect(wsse.verify(header, now)).toEqual({ ok: false, reason: 'malformed' })
    expect(wsse.verify(undefined, now)).toEqual({ ok: false, reason: 'missing' })
  })
})

describe('authentication policy', () => {
  const creds = testCredentials()
  const base = { client: '10.0.0.9', method: 'POST', uri: URI, header: undefined, deviceNowMs: Date.parse('2026-11-12T10:00:00Z') }

  it('ignores WS-Security when it is off (Digest challenge) and accepts it when on', () => {
    const header = wsseHeader({ ...creds, created: '2026-11-12T10:00:00Z' })
    const off = new OnvifAuth({ ...creds, realm: 'r', allowWsse: false, digestAlgorithms: ['SHA-256'] })
    expect(off.check({ ...base, authorization: undefined, header })).toEqual({ ok: false, kind: 'challenge', stale: false, failure: false })
    const on = new OnvifAuth({ ...creds, realm: 'r', allowWsse: true, digestAlgorithms: ['SHA-256'] })
    expect(on.check({ ...base, authorization: undefined, header })).toEqual({ ok: true, method: 'wsse' })
    expect(on.check({ ...base, authorization: undefined, header })).toEqual({ ok: false, kind: 'wsse_refused' })
  })

  it('locks a client out after 5 failures, with a growing backoff, and leaves other clients alone', () => {
    const c = clock()
    const auth = new OnvifAuth({ ...creds, realm: 'r', allowWsse: false, digestAlgorithms: ['SHA-256'], now: c.now })
    const bad = (client: string): ReturnType<OnvifAuth['check']> => {
      const nonce = nonceOf(auth.digest.challenge()[0]!)
      return auth.check({ ...base, client, authorization: digestHeader({ ...creds, password: 'wrong', realm: 'r', nonce, uri: URI, algorithm: 'SHA-256' }) })
    }
    const good = (client: string): ReturnType<OnvifAuth['check']> => {
      const nonce = nonceOf(auth.digest.challenge()[0]!)
      return auth.check({ ...base, client, authorization: digestHeader({ ...creds, realm: 'r', nonce, uri: URI, algorithm: 'SHA-256' }) })
    }
    for (let i = 0; i < 4; i++) expect(bad('10.0.0.9')).toMatchObject({ kind: 'challenge', failure: true })
    expect(bad('10.0.0.9')).toMatchObject({ kind: 'challenge', failure: true })
    expect(good('10.0.0.9')).toEqual({ ok: false, kind: 'locked', retryAfterSec: 30 })
    expect(good('10.0.0.10')).toEqual({ ok: true, method: 'digest' })
    c.advance(30_001)
    expect(good('10.0.0.9')).toEqual({ ok: true, method: 'digest' })
    for (let i = 0; i < 5; i++) bad('10.0.0.9')
    expect(good('10.0.0.9')).toEqual({ ok: false, kind: 'locked', retryAfterSec: 60 })
  })
})

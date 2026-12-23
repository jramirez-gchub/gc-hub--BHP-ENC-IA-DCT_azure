import { describe, expect, it } from 'vitest'
import { allowsPlainHttpIssuer, isLocalDevHost } from './local-dev-host'

describe('isLocalDevHost', () => {
  it.each(['localhost', '127.0.0.1', 'idp.localhost', 'IDP.LOCALHOST'])('accepts %s', (host) => {
    expect(isLocalDevHost(host)).toBe(true)
  })

  it.each([
    'login.microsoftonline.com',
    'localhost.example.com',
    'evil-localhost',
    'idp.localhost.attacker.com',
    '127.0.0.2',
    '',
  ])('rejects %s', (host) => {
    expect(isLocalDevHost(host)).toBe(false)
  })
})

describe('allowsPlainHttpIssuer', () => {
  const devIssuer = new URL('http://idp.localhost:8090/gchub')

  it('allows the local dev IdP when the flag is on', () => {
    expect(allowsPlainHttpIssuer(devIssuer, true)).toBe(true)
  })

  it('rejects plain HTTP when the flag is off (production default)', () => {
    expect(allowsPlainHttpIssuer(devIssuer, false)).toBe(false)
    expect(allowsPlainHttpIssuer(new URL('http://localhost:8090/gchub'), false)).toBe(false)
  })

  it('rejects a non-local host even when the flag is on', () => {
    expect(allowsPlainHttpIssuer(new URL('http://idp.example.com/gchub'), true)).toBe(false)
  })

  it('never needs the exception for HTTPS', () => {
    expect(allowsPlainHttpIssuer(new URL('https://idp.localhost/gchub'), true)).toBe(false)
  })
})

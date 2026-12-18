import { spawnSync } from 'node:child_process'
import { readFileSync, readdirSync, rmSync, statSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { makeEvent, MESSAGE_TYPES, privateKeyFromPem, publicKeyFromPem, signCommand, signRelease, verifyCommand, verifyRelease } from '@gchub/edge-contract'
import { ensurePki } from './pki-init.ts'
import { tempDir } from './test-support.ts'

const hasOpenssl = spawnSync('openssl', ['version']).status === 0
const dirs: string[] = []
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })

/** `CN = P-01` (OpenSSL 3.0) or `CN=P-01` (OpenSSL 3.5). */
const cnPattern = (cn: string): RegExp => new RegExp(`CN ?= ?${cn}\\b`)
const openssl = (args: string[]): string => spawnSync('openssl', args, { encoding: 'utf8' }).stdout

describe.skipIf(!hasOpenssl)('ensurePki', () => {
  it('creates the layout, keeps it when valid and renews it when it is close to expiry', () => {
    const dir = tempDir()
    dirs.push(dir)
    expect(ensurePki({ dir, points: ['P-01', 'P-02'], days: 1 })).toBe('created')
    for (const key of ['broker/server.key', 'cloud/client.key', 'cloud/cmd-signing.key', 'cloud/release-signing.key', 'edge/P-01/client.key', 'edge/P-02/client.key', 'ca/ca.key']) {
      expect(statSync(join(dir, key)).mode & 0o777).toBe(0o600)
    }
    // A client certificate of every point verifies against the CA and carries the point id as CN.
    for (const [file, cn] of [['edge/P-01/client.crt', 'P-01'], ['edge/P-02/client.crt', 'P-02'], ['cloud/client.crt', 'cloud']] as const) {
      expect(spawnSync('openssl', ['verify', '-CAfile', join(dir, 'ca/ca.crt'), join(dir, file)]).status).toBe(0)
      expect(openssl(['x509', '-in', join(dir, file), '-noout', '-subject'])).toMatch(cnPattern(cn))
    }
    const san = openssl(['x509', '-in', join(dir, 'broker/server.crt'), '-noout', '-ext', 'subjectAltName'])
    expect(san).toContain('DNS:mqtt')
    // Name of the broker on the cloud side of the link in AKS (infra-azure, ADR 0032): the app connects there directly.
    expect(san).toContain('DNS:cloud-mqtt')
    expect(san).toContain('DNS:localhost')
    expect(san).toContain('IP Address:127.0.0.1')
    // The command key pair works with the contract.
    const event = makeEvent({ type: MESSAGE_TYPES.ptzReq, source: 'gchub/cloud', seq: 1, data: { expiresAt: new Date(Date.now() + 5000).toISOString(), jti: 'j-1' } })
    const jws = signCommand(event, privateKeyFromPem(readFileSync(join(dir, 'cloud/cmd-signing.key'), 'utf8')))
    expect(verifyCommand(event, jws, publicKeyFromPem(readFileSync(join(dir, 'edge/P-01/cmd-signing.pub'), 'utf8')), { now: Date.now() }).ok).toBe(true)
    // The release key pair works with the contract and is not the command key.
    const releaseKey = privateKeyFromPem(readFileSync(join(dir, 'cloud/release-signing.key'), 'utf8'))
    for (const point of ['P-01', 'P-02']) {
      expect(statSync(join(dir, 'edge', point, 'release-signing.pub')).mode & 0o777).toBe(0o644)
      const releasePub = publicKeyFromPem(readFileSync(join(dir, 'edge', point, 'release-signing.pub'), 'utf8'))
      expect(verifyRelease(event, signRelease(event, releaseKey), releasePub).ok).toBe(true)
    }
    expect(readFileSync(join(dir, 'edge/P-01/release-signing.pub'), 'utf8')).not.toBe(readFileSync(join(dir, 'edge/P-01/cmd-signing.pub'), 'utf8'))
    const commandPub = publicKeyFromPem(readFileSync(join(dir, 'edge/P-01/cmd-signing.pub'), 'utf8'))
    expect(verifyRelease(event, signRelease(event, releaseKey), commandPub).ok).toBe(false)
    // Valid for 1 day only: the 2 day threshold asks for a new set.
    expect(ensurePki({ dir, points: ['P-01', 'P-02'], days: 1 })).toBe('renewed')
    expect(ensurePki({ dir, points: ['P-01', 'P-02'], days: 30 })).toBe('renewed')
    expect(ensurePki({ dir, points: ['P-01', 'P-02'], days: 30 })).toBe('kept')
    expect(ensurePki({ dir, points: ['P-01', 'P-02', 'P-03'], days: 30 })).toBe('renewed')
    // A set of an older version without the release key is generated again.
    unlinkSync(join(dir, 'edge/P-02/release-signing.pub'))
    expect(ensurePki({ dir, points: ['P-01', 'P-02', 'P-03'], days: 30 })).toBe('renewed')
    unlinkSync(join(dir, 'cloud/release-signing.key'))
    expect(ensurePki({ dir, points: ['P-01', 'P-02', 'P-03'], days: 30 })).toBe('renewed')
    expect(ensurePki({ dir, points: ['P-01', 'P-02', 'P-03'], days: 30 })).toBe('kept')
  })

  it('deletes the identities of other points and the test ones from a kept set, and changes nothing else (ADR 0038)', () => {
    const dir = tempDir()
    dirs.push(dir)
    expect(ensurePki({ dir, points: ['P-01', 'P-11'], testIdentities: true })).toBe('created')
    const read = () => ['ca/ca.crt', 'broker/server.crt', 'cloud/client.crt', 'edge/P-11/client.crt', 'edge/P-11/client.key'].map(file => readFileSync(join(dir, file), 'utf8'))
    const before = read()
    expect(ensurePki({ dir, points: ['P-11'] })).toBe('kept')
    expect(read()).toEqual(before)
    expect(readdirSync(join(dir, 'edge'))).toEqual(['P-11'])
    expect(readdirSync(dir).sort()).toEqual(['broker', 'ca', 'cloud', 'edge'])
  })

  it('rejects an invalid point id before it runs openssl', () => {
    expect(() => ensurePki({ dir: tempDir(), points: ['P-1; rm'] })).toThrow(RangeError)
  })

  it('adds the public name of the edge ports to the broker certificate and renews a set without it (ADR 0035)', () => {
    const dir = tempDir()
    dirs.push(dir)
    const san = (): string => openssl(['x509', '-in', join(dir, 'broker/server.crt'), '-noout', '-ext', 'subjectAltName'])
    expect(ensurePki({ dir, points: ['P-11'], days: 30 })).toBe('created')
    expect(san()).not.toContain('gchub-dev-edge.example.com')
    // The same set without the name is not kept: the edge outside the cluster checks the broker against it.
    expect(ensurePki({ dir, points: ['P-11'], days: 30, brokerDnsNames: ['gchub-dev-edge.example.com'] })).toBe('renewed')
    expect(san()).toContain('DNS:gchub-dev-edge.example.com')
    expect(san()).toContain('DNS:mqtt')
    expect(san()).toContain('DNS:cloud-mqtt')
    expect(ensurePki({ dir, points: ['P-11'], days: 30, brokerDnsNames: ['gchub-dev-edge.example.com'] })).toBe('kept')
    // A repeated name adds nothing.
    expect(ensurePki({ dir, points: ['P-11'], days: 30, brokerDnsNames: ['gchub-dev-edge.example.com', 'gchub-dev-edge.example.com'] })).toBe('kept')
  })

  it('rejects an invalid broker DNS name before it runs openssl', () => {
    for (const name of ['a.example.com,DNS:evil.com', 'UPPER.example.com', 'localhost2', 'a.example.com\nextra', '*.example.com']) {
      expect(() => ensurePki({ dir: tempDir(), points: ['P-01'], brokerDnsNames: [name] })).toThrow(RangeError)
    }
  })
})

describe.skipIf(!hasOpenssl)('ensurePki test identities (Fase 7)', () => {
  it('writes an expired, a wrong-point and an unknown-CA identity under test/', () => {
    const dir = tempDir()
    dirs.push(dir)
    expect(ensurePki({ dir, points: ['P-01'], days: 30, testIdentities: true })).toBe('created')
    const ca = join(dir, 'ca/ca.crt')
    const verify = (name: string): { status: number | null, out: string } => {
      const result = spawnSync('openssl', ['verify', '-CAfile', ca, join(dir, 'test', name, 'client.crt')], { encoding: 'utf8' })
      return { status: result.status, out: `${result.stdout}${result.stderr}` }
    }
    const subject = (name: string): string => openssl(['x509', '-in', join(dir, 'test', name, 'client.crt'), '-noout', '-subject'])

    // The point certificate is fine. The wrong-point one is valid, for P-02.
    expect(verify('wrong-point').status).toBe(0)
    expect(subject('wrong-point')).toMatch(cnPattern('P-02'))
    // Expired: right CA, right point, dates in the past.
    const expired = verify('expired')
    expect(expired.status).not.toBe(0)
    expect(expired.out).toMatch(/expired/i)
    expect(subject('expired')).toMatch(cnPattern('P-01'))
    // Unknown CA: the issuer is not the development CA.
    const unknown = verify('unknown-ca')
    expect(unknown.status).not.toBe(0)
    expect(subject('unknown-ca')).toMatch(cnPattern('P-01'))
    // Keys are private; the folders carry the CA the broker trusts for the server check.
    for (const name of ['expired', 'wrong-point', 'unknown-ca']) {
      expect(statSync(join(dir, 'test', name, 'client.key')).mode & 0o777).toBe(0o600)
      expect(readFileSync(join(dir, 'test', name, 'ca.crt'), 'utf8')).toBe(readFileSync(ca, 'utf8'))
    }
    // Kept as it is while valid; without the option the folder goes away on the next renewal.
    expect(ensurePki({ dir, points: ['P-01'], days: 30, testIdentities: true })).toBe('kept')
    expect(ensurePki({ dir, points: ['P-01'], days: 30 })).toBe('kept')
  })
})

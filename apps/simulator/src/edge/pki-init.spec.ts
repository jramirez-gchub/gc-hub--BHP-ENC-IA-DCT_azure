import { spawnSync } from 'node:child_process'
import { readFileSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { makeEvent, MESSAGE_TYPES, privateKeyFromPem, publicKeyFromPem, signCommand, verifyCommand } from '@gchub/edge-contract'
import { ensurePki } from './pki-init.ts'
import { tempDir } from './test-support.ts'

const hasOpenssl = spawnSync('openssl', ['version']).status === 0
const dirs: string[] = []
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })

const openssl = (args: string[]): string => spawnSync('openssl', args, { encoding: 'utf8' }).stdout

describe.skipIf(!hasOpenssl)('ensurePki', () => {
  it('creates the layout, keeps it when valid and renews it when it is close to expiry', () => {
    const dir = tempDir()
    dirs.push(dir)
    expect(ensurePki({ dir, points: ['P-01', 'P-02'], days: 1 })).toBe('created')
    for (const key of ['broker/server.key', 'cloud/client.key', 'cloud/cmd-signing.key', 'edge/P-01/client.key', 'edge/P-02/client.key', 'ca/ca.key']) {
      expect(statSync(join(dir, key)).mode & 0o777).toBe(0o600)
    }
    // A client certificate of every point verifies against the CA and carries the point id as CN.
    for (const [file, cn] of [['edge/P-01/client.crt', 'P-01'], ['edge/P-02/client.crt', 'P-02'], ['cloud/client.crt', 'cloud']] as const) {
      expect(spawnSync('openssl', ['verify', '-CAfile', join(dir, 'ca/ca.crt'), join(dir, file)]).status).toBe(0)
      expect(openssl(['x509', '-in', join(dir, file), '-noout', '-subject'])).toContain(`CN = ${cn}`)
    }
    const san = openssl(['x509', '-in', join(dir, 'broker/server.crt'), '-noout', '-ext', 'subjectAltName'])
    expect(san).toContain('DNS:mqtt')
    expect(san).toContain('DNS:localhost')
    expect(san).toContain('IP Address:127.0.0.1')
    // The command key pair works with the contract.
    const event = makeEvent({ type: MESSAGE_TYPES.ptzReq, source: 'gchub/cloud', seq: 1, data: { expiresAt: new Date(Date.now() + 5000).toISOString(), jti: 'j-1' } })
    const jws = signCommand(event, privateKeyFromPem(readFileSync(join(dir, 'cloud/cmd-signing.key'), 'utf8')))
    expect(verifyCommand(event, jws, publicKeyFromPem(readFileSync(join(dir, 'edge/P-01/cmd-signing.pub'), 'utf8')), { now: Date.now() }).ok).toBe(true)
    // Valid for 1 day only: the 2 day threshold asks for a new set.
    expect(ensurePki({ dir, points: ['P-01', 'P-02'], days: 1 })).toBe('renewed')
    expect(ensurePki({ dir, points: ['P-01', 'P-02'], days: 30 })).toBe('renewed')
    expect(ensurePki({ dir, points: ['P-01', 'P-02'], days: 30 })).toBe('kept')
    expect(ensurePki({ dir, points: ['P-01', 'P-02', 'P-03'], days: 30 })).toBe('renewed')
  })

  it('rejects an invalid point id before it runs openssl', () => {
    expect(() => ensurePki({ dir: tempDir(), points: ['P-1; rm'] })).toThrow(RangeError)
  })
})

/**
 * Development PKI for the simulated edge. Fills a volume once. Never goes into git.
 * Run as root in a one-shot container: `node src/edge/pki-init.ts`.
 *
 * Layout (the web app and the broker rely on it):
 *   /pki/ca/ca.{crt,key}                      private CA (key stays here, mounted nowhere else)
 *   /pki/broker/{ca.crt,server.crt,server.key}
 *   /pki/edge/<point>/{ca.crt,client.crt,client.key,cmd-signing.pub,release-signing.pub}   CN = point id
 *   /pki/cloud/{ca.crt,client.crt,client.key,cmd-signing.key,release-signing.key}          CN = cloud
 *   /pki/test/<name>/{ca.crt,client.crt,client.key}                      identity faults (Fase 7), only with `testIdentities`
 *     expired      CN = first point, signed by the CA, validity ended in 2024
 *     wrong-point  CN = P-02, valid, signed by the CA (the broker ACL must deny the topics of the first point)
 *     unknown-ca   CN = first point, signed by a CA that is not in the broker trust store
 * Two Ed25519 signing keys of the cloud: `cmd-signing` (commands) and `release-signing` (edge update, ADR 0028).
 * They are separate keys: a leak of the command key does not let anyone install software on an edge.
 * Keys are mode 0600 and owned by the user that reads them. Certificates last 30 days.
 * Idempotent: a complete set with every certificate valid for 2 more days, and a broker certificate with every
 * expected DNS name, is kept as it is.
 * In a kept set, the folders of other points, and the test identities when they are off, are deleted (ADR 0038). The CA
 * does not change, so a copy made before stays valid until its end date.
 * Otherwise the whole set is generated again (a new CA too). Restart the broker and the clients after that.
 * Every openssl call uses an argument array. There is no shell.
 */
import { spawnSync } from 'node:child_process'
import { chmodSync, chownSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

export interface Owner { uid: number, gid: number }

export interface PkiOptions {
  dir: string
  /** Point ids that get an edge certificate. */
  points: readonly string[]
  /** Lifetime of every certificate, in days. Default 30. */
  days?: number
  /** Regenerate when a certificate expires within this many days. Default 2. */
  renewBeforeDays?: number
  /** Owner of the broker files. Omit to keep the current user (tests). */
  brokerOwner?: Owner
  /** Owner of the edge and cloud files. */
  appOwner?: Owner
  /**
   * More DNS names in the broker certificate, besides `mqtt` and `cloud-mqtt`: the public name of the edge ports in AKS
   * (`PKI_BROKER_EXTRA_DNS`, ADR 0035). A real edge outside the cluster checks the broker against that name.
   */
  brokerDnsNames?: readonly string[]
  /** Also write the test identities of the identity faults under `test/`. They are development material only. */
  testIdentities?: boolean
  openssl?: string
  log?: (message: string) => void
}

export type PkiOutcome = 'kept' | 'created' | 'renewed'

const POINT = /^P-\d{2}$/
// Lowercase DNS name with at least 2 labels, 63 characters at most (the same rule as infra-azure/scripts/render.py).
const DNS_NAME = /^(?=.{1,63}$)[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/
const BROKER_DNS = ['mqtt', 'cloud-mqtt', 'localhost']
const CURVE = ['-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1']

export function ensurePki(options: PkiOptions): PkiOutcome {
  const { dir, points } = options
  const openssl = options.openssl ?? 'openssl'
  const days = options.days ?? 30
  const renewSec = (options.renewBeforeDays ?? 2) * 86_400
  const log = options.log ?? (() => {})
  for (const point of points) if (!POINT.test(point)) throw new RangeError('Invalid point id')
  const extraDns = [...new Set(options.brokerDnsNames ?? [])]
  for (const name of extraDns) if (!DNS_NAME.test(name)) throw new RangeError('Invalid broker DNS name')
  const brokerDns = [...BROKER_DNS, ...extraDns.filter(name => !BROKER_DNS.includes(name))]

  const run = (args: string[]): void => {
    const result = spawnSync(openssl, args, { encoding: 'utf8' })
    if (result.status !== 0) throw new Error(`openssl ${args[0]} failed: ${result.stderr.trim().slice(0, 300)}`)
  }
  const files = expectedFiles(dir, points, options.testIdentities === true)
  const complete = files.every(file => existsSync(file))
  const existed = existsSync(join(dir, 'ca', 'ca.crt'))
  const valid = (): boolean => certificates(dir, points, options.testIdentities === true)
    .every(crt => spawnSync(openssl, ['x509', '-checkend', String(renewSec), '-noout', '-in', crt]).status === 0)
  if (complete && valid() && hasDnsNames(openssl, join(dir, 'broker', 'server.crt'), brokerDns)) {
    const removed = pruneIdentities(dir, points, options.testIdentities === true)
    log(removed.length > 0 ? `PKI is complete and valid: removed the identities ${removed.join(', ')}` : 'PKI is complete and valid: nothing to do')
    return 'kept'
  }

  const stage = join(dir, '.staging')
  rmSync(stage, { recursive: true, force: true })
  mkdirSync(stage, { recursive: true })
  const ca = { crt: join(stage, 'ca', 'ca.crt'), key: join(stage, 'ca', 'ca.key') }
  mkdirSync(join(stage, 'ca'))
  run(['req', '-x509', ...CURVE, '-noenc', '-keyout', ca.key, '-out', ca.crt, '-days', String(days),
    '-subj', '/CN=GC-HUB simulator development CA',
    '-addext', 'basicConstraints=critical,CA:TRUE', '-addext', 'keyUsage=critical,keyCertSign,cRLSign'])

  const issue = (folder: string, cn: string, usage: 'serverAuth' | 'clientAuth', san: string | null, keyName: string, crtName: string): void => {
    mkdirSync(folder, { recursive: true })
    const csr = join(folder, 'request.csr')
    const ext = join(folder, 'extensions.cnf')
    const lines = ['basicConstraints=CA:FALSE', 'keyUsage=critical,digitalSignature', `extendedKeyUsage=${usage}`]
    if (san !== null) lines.push(`subjectAltName=${san}`)
    writeFileSync(ext, `${lines.join('\n')}\n`)
    run(['req', '-new', ...CURVE, '-noenc', '-keyout', join(folder, keyName), '-out', csr, '-subj', `/CN=${cn}`])
    run(['x509', '-req', '-in', csr, '-CA', ca.crt, '-CAkey', ca.key, '-CAcreateserial', '-days', String(days), '-out', join(folder, crtName), '-extfile', ext])
    rmSync(csr)
    rmSync(ext)
  }
  const copyCa = (folder: string): void => {
    mkdirSync(folder, { recursive: true })
    writeFileSync(join(folder, 'ca.crt'), readFileSync(ca.crt))
  }

  const broker = join(stage, 'broker')
  copyCa(broker)
  // `mqtt`: the name the edges use (through the link). `cloud-mqtt`: the cloud-side name of the broker in AKS, where the
  // app connects without the link (infra-azure, ADR 0032).
  // More names: the public name of the edge ports, for a real edge outside the cluster (ADR 0035).
  issue(broker, 'mqtt', 'serverAuth', `${brokerDns.map(name => `DNS:${name}`).join(',')},IP:127.0.0.1`, 'server.key', 'server.crt')

  const cloud = join(stage, 'cloud')
  copyCa(cloud)
  issue(cloud, 'cloud', 'clientAuth', null, 'client.key', 'client.crt')
  run(['genpkey', '-algorithm', 'ed25519', '-out', join(cloud, 'cmd-signing.key')])
  run(['genpkey', '-algorithm', 'ed25519', '-out', join(cloud, 'release-signing.key')])
  const publicKeyOf = (folder: string): void => {
    run(['pkey', '-in', join(cloud, 'cmd-signing.key'), '-pubout', '-out', join(folder, 'cmd-signing.pub')])
    run(['pkey', '-in', join(cloud, 'release-signing.key'), '-pubout', '-out', join(folder, 'release-signing.pub')])
  }

  for (const point of points) {
    const folder = join(stage, 'edge', point)
    copyCa(folder)
    issue(folder, point, 'clientAuth', null, 'client.key', 'client.crt')
    publicKeyOf(folder)
  }

  if (options.testIdentities === true) {
    const first = points[0] ?? 'P-01'
    const test = join(stage, 'test')
    const folderOf = (name: string): string => {
      const folder = join(test, name)
      copyCa(folder)
      return folder
    }
    issue(folderOf('wrong-point'), 'P-02', 'clientAuth', null, 'client.key', 'client.crt')

    // A second CA that nobody trusts. Its key is deleted at once.
    const other = join(stage, '.other-ca')
    mkdirSync(other)
    run(['req', '-x509', ...CURVE, '-noenc', '-keyout', join(other, 'ca.key'), '-out', join(other, 'ca.crt'), '-days', String(days),
      '-subj', '/CN=Unknown development CA', '-addext', 'basicConstraints=critical,CA:TRUE', '-addext', 'keyUsage=critical,keyCertSign,cRLSign'])
    const unknown = folderOf('unknown-ca')
    const unknownCsr = join(unknown, 'request.csr')
    const unknownExt = join(unknown, 'extensions.cnf')
    writeFileSync(unknownExt, 'basicConstraints=CA:FALSE\nkeyUsage=critical,digitalSignature\nextendedKeyUsage=clientAuth\n')
    run(['req', '-new', ...CURVE, '-noenc', '-keyout', join(unknown, 'client.key'), '-out', unknownCsr, '-subj', `/CN=${first}`])
    run(['x509', '-req', '-in', unknownCsr, '-CA', join(other, 'ca.crt'), '-CAkey', join(other, 'ca.key'), '-CAcreateserial', '-days', String(days), '-out', join(unknown, 'client.crt'), '-extfile', unknownExt])
    rmSync(unknownCsr)
    rmSync(unknownExt)
    rmSync(other, { recursive: true, force: true })

    // A certificate that ended in the past. `openssl ca` accepts explicit dates; `x509 -req` does not.
    const expired = folderOf('expired')
    const book = join(stage, '.ca-book')
    mkdirSync(book)
    writeFileSync(join(book, 'index.txt'), '')
    writeFileSync(join(book, 'serial'), '0A\n')
    const config = join(book, 'ca.cnf')
    writeFileSync(config, [
      '[ca]', 'default_ca=CA_default', '[CA_default]',
      `database=${join(book, 'index.txt')}`, `new_certs_dir=${book}`, `serial=${join(book, 'serial')}`,
      'default_md=sha256', 'policy=policy_any', 'unique_subject=no', 'copy_extensions=none', 'x509_extensions=client_ext',
      '[policy_any]', 'commonName=supplied',
      '[client_ext]', 'basicConstraints=CA:FALSE', 'keyUsage=critical,digitalSignature', 'extendedKeyUsage=clientAuth', '',
    ].join('\n'))
    const expiredCsr = join(expired, 'request.csr')
    run(['req', '-new', ...CURVE, '-noenc', '-keyout', join(expired, 'client.key'), '-out', expiredCsr, '-subj', `/CN=${first}`])
    run(['ca', '-batch', '-notext', '-config', config, '-cert', ca.crt, '-keyfile', ca.key, '-in', expiredCsr, '-out', join(expired, 'client.crt'),
      '-startdate', '20240101000000Z', '-enddate', '20240102000000Z'])
    rmSync(expiredCsr)
    rmSync(book, { recursive: true, force: true })
  }

  // Modes and owners go on before the swap, so no reader sees a key with the wrong owner.
  const secure = (folder: string, owner: Owner | undefined, keys: string[]): void => {
    chmodSync(folder, 0o755)
    if (owner !== undefined) chownSync(folder, owner.uid, owner.gid)
    for (const name of ['ca.crt', 'server.crt', 'client.crt', 'cmd-signing.pub', 'release-signing.pub', ...keys]) {
      const file = join(folder, name)
      if (!existsSync(file)) continue
      chmodSync(file, keys.includes(name) ? 0o600 : 0o644)
      if (owner !== undefined) chownSync(file, owner.uid, owner.gid)
    }
  }
  chmodSync(join(stage, 'ca'), 0o700)
  chmodSync(ca.key, 0o600)
  secure(broker, options.brokerOwner, ['server.key'])
  secure(cloud, options.appOwner, ['client.key', 'cmd-signing.key', 'release-signing.key'])
  for (const point of points) secure(join(stage, 'edge', point), options.appOwner, ['client.key'])
  if (options.testIdentities === true) {
    chmodSync(join(stage, 'test'), 0o755)
    if (options.appOwner !== undefined) chownSync(join(stage, 'test'), options.appOwner.uid, options.appOwner.gid)
    for (const name of ['expired', 'wrong-point', 'unknown-ca']) secure(join(stage, 'test', name), options.appOwner, ['client.key'])
  }
  chmodSync(join(stage, 'edge'), 0o755)
  if (options.appOwner !== undefined) chownSync(join(stage, 'edge'), options.appOwner.uid, options.appOwner.gid)

  for (const folder of ['ca', 'broker', 'cloud', 'edge']) {
    rmSync(join(dir, folder), { recursive: true, force: true })
    renameSync(join(stage, folder), join(dir, folder))
  }
  rmSync(join(dir, 'test'), { recursive: true, force: true })
  if (options.testIdentities === true) renameSync(join(stage, 'test'), join(dir, 'test'))
  rmSync(stage, { recursive: true, force: true })
  log(existed ? 'PKI renewed' : 'PKI created')
  return existed ? 'renewed' : 'created'
}

/** Deletes the identities that the options do not ask for. Only folders named as a point, and `test`. */
function pruneIdentities(dir: string, points: readonly string[], testIdentities: boolean): string[] {
  const removed = readdirSync(join(dir, 'edge')).filter(name => POINT.test(name) && !points.includes(name)).sort()
  for (const name of removed) rmSync(join(dir, 'edge', name), { recursive: true, force: true })
  if (!testIdentities && existsSync(join(dir, 'test'))) {
    rmSync(join(dir, 'test'), { recursive: true, force: true })
    removed.push('test')
  }
  return removed
}

function expectedFiles(dir: string, points: readonly string[], testIdentities: boolean): string[] {
  const test = testIdentities
    ? ['expired', 'wrong-point', 'unknown-ca'].flatMap(name => ['ca.crt', 'client.crt', 'client.key'].map(file => join(dir, 'test', name, file)))
    : []
  return [
    ...test,
    join(dir, 'ca', 'ca.crt'), join(dir, 'ca', 'ca.key'),
    join(dir, 'broker', 'ca.crt'), join(dir, 'broker', 'server.crt'), join(dir, 'broker', 'server.key'),
    join(dir, 'cloud', 'ca.crt'), join(dir, 'cloud', 'client.crt'), join(dir, 'cloud', 'client.key'), join(dir, 'cloud', 'cmd-signing.key'),
    join(dir, 'cloud', 'release-signing.key'),
    ...points.flatMap(point => ['ca.crt', 'client.crt', 'client.key', 'cmd-signing.pub', 'release-signing.pub'].map(name => join(dir, 'edge', point, name))),
  ]
}

function certificates(dir: string, points: readonly string[], testIdentities: boolean): string[] {
  // The expired certificate is expired on purpose: it is not checked here.
  const test = testIdentities ? ['wrong-point', 'unknown-ca'].map(name => join(dir, 'test', name, 'client.crt')) : []
  return [
    ...test,
    join(dir, 'ca', 'ca.crt'), join(dir, 'broker', 'server.crt'), join(dir, 'cloud', 'client.crt'),
    ...points.map(point => join(dir, 'edge', point, 'client.crt')),
  ]
}

/** True if the subjectAltName of the certificate has every name. `DNS:a, DNS:b, IP Address:127.0.0.1` in OpenSSL 3. */
function hasDnsNames(openssl: string, crt: string, names: readonly string[]): boolean {
  const result = spawnSync(openssl, ['x509', '-in', crt, '-noout', '-ext', 'subjectAltName'], { encoding: 'utf8' })
  if (result.status !== 0) return false
  const present = new Set([...result.stdout.matchAll(/DNS:([^,\s]+)/g)].map(match => match[1]))
  return names.every(name => present.has(name))
}

function ownerFromEnv(prefix: string, env: Record<string, string | undefined>): Owner | undefined {
  const uid = env[`${prefix}_UID`]
  if (uid === undefined) return undefined
  const gid = env[`${prefix}_GID`] ?? uid
  const owner = { uid: Number.parseInt(uid, 10), gid: Number.parseInt(gid, 10) }
  if (!Number.isInteger(owner.uid) || !Number.isInteger(owner.gid) || owner.uid < 0 || owner.gid < 0) throw new RangeError(`Invalid ${prefix} owner`)
  return owner
}

if (process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1]) {
  const env = process.env
  const outcome = ensurePki({
    dir: env.PKI_DIR ?? '/pki',
    points: (env.PKI_POINTS ?? 'P-01').split(',').map(point => point.trim()).filter(point => point !== ''),
    brokerOwner: ownerFromEnv('PKI_BROKER', env),
    appOwner: ownerFromEnv('PKI_APP', env),
    brokerDnsNames: (env.PKI_BROKER_EXTRA_DNS ?? '').split(',').map(name => name.trim()).filter(name => name !== ''),
    testIdentities: env.PKI_TEST_IDENTITIES === 'on',
    log: message => process.stdout.write(`${JSON.stringify({ level: 'info', time: new Date().toISOString(), message })}\n`),
  })
  process.stdout.write(`${JSON.stringify({ level: 'info', time: new Date().toISOString(), message: 'pki ready', outcome })}\n`)
}

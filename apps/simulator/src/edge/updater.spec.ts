import { createHash, randomUUID } from 'node:crypto'
import type { KeyObject } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { generateSigningKeyPair, makeEvent, MESSAGE_TYPES, ReplayGuard, signCommand, signRelease, updateStatusSchema } from '@gchub/edge-contract'
import type { UpdateStatus } from '@gchub/edge-contract'
import { EdgeAgent } from './agent.ts'
import { createFileAuditLog } from './audit.ts'
import { ReleaseDownloader } from './release-downloader.ts'
import type { DownloadFetchFn } from './release-downloader.ts'
import { expectAllValid, FakeFindings, FakeLink, fakeClock, makeSimulation, silentLogger, tempDir } from './test-support.ts'
import { readUpdaterState, Updater } from './updater.ts'
import type { UpdaterDeps } from './updater.ts'

const dirs: string[] = []
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })

const SOFTWARE = Buffer.from(Array.from({ length: 6000 }, (_, i) => (i * 13) % 251))
const MODEL = Buffer.from(Array.from({ length: 4000 }, (_, i) => (i * 29) % 241))
const FILES = new Map([['sim-edge-0.2.0.tar', SOFTWARE], ['epp-v1.4.onnx', MODEL]])
const sha = (b: Buffer): string => createHash('sha256').update(b).digest('hex')
const BASE = { software: 'sim-edge/0.1.0', model: 'epp-v1.3' }
const TIMING = { healthPollMs: 5, healthTimeoutMs: 60, recheckMs: 5 }

function releaseEvent(clock: { now: () => Date }, overrides: { sequence?: number, pointId?: string, minBatteryPct?: number, notBefore?: string | null, source?: string, modelSha?: string } = {}) {
  return makeEvent({
    type: MESSAGE_TYPES.cfgRelease,
    source: overrides.source ?? 'gchub/cloud',
    seq: 1,
    time: clock.now().toISOString(),
    data: {
      releaseId: randomUUID(),
      pointId: overrides.pointId ?? 'P-01',
      sequence: overrides.sequence ?? 1,
      publishedAt: clock.now().toISOString(),
      software: { version: 'sim-edge/0.2.0', artifact: { name: 'sim-edge-0.2.0.tar', sha256: sha(SOFTWARE), bytes: SOFTWARE.length } },
      model: { version: 'epp-v1.4', artifact: { name: 'epp-v1.4.onnx', sha256: overrides.modelSha ?? sha(MODEL), bytes: MODEL.length } },
      conditions: { minBatteryPct: overrides.minBatteryPct ?? 0, notBefore: overrides.notBefore ?? null },
    },
  })
}

/** Serves the artifacts, with Range support. `hold` keeps the response open after that many bytes until it is aborted. */
function cloudFetch(options: { hold?: number, served?: string[] } = {}): DownloadFetchFn {
  return (url, init) => {
    const name = url.split('/').at(-1) ?? ''
    const file = FILES.get(name)
    const range = (init.headers as Record<string, string>).Range
    options.served?.push(range === undefined ? name : `${name} ${range}`)
    if (file === undefined) return Promise.resolve(new Response(null, { status: 404 }))
    const start = range === undefined ? 0 : Number(/^bytes=(\d+)-$/.exec(range)?.[1] ?? 0)
    const rest = file.subarray(start)
    const hold = options.hold
    if (hold === undefined) {
      return Promise.resolve(new Response(new Uint8Array(rest), range === undefined ? { status: 200 } : { status: 206, headers: { 'content-range': `bytes ${start}-${file.length - 1}/${file.length}` } }))
    }
    let sent = false
    const body = new ReadableStream<Uint8Array>({
      pull(controller): Promise<void> | undefined {
        if (!sent) {
          sent = true
          controller.enqueue(new Uint8Array(rest.subarray(0, hold)))
          return undefined
        }
        // The link stalls: nothing more until the edge gives up (stop).
        return new Promise<void>((resolve) => {
          init.signal?.addEventListener('abort', () => { controller.error(new Error('aborted')); resolve() })
        })
      },
    })
    return Promise.resolve(new Response(body, { status: 200 }))
  }
}

interface Rig {
  dir: string
  keys: { privateKey: KeyObject, publicKey: KeyObject }
  clock: ReturnType<typeof fakeClock>
  statuses: UpdateStatus[]
  versions: ({ software: string, model: string } | null)[]
  republished: number
  restarts: number
  battery: number
  healthFails: boolean
  link: boolean
  log: ReturnType<typeof silentLogger>
  updater: Updater
  /** Restart: stops the current updater and starts a new one on the same folder. */
  restart: (fetch?: DownloadFetchFn) => Promise<void>
  deliver: (event: ReturnType<typeof releaseEvent>, options?: { key?: KeyObject, jws?: string | null }) => void
  audit: () => Record<string, unknown>[]
  phases: () => string[]
}

function rig(options: { fetch?: DownloadFetchFn, battery?: number, autoRestart?: boolean } = {}): Rig {
  const dir = tempDir()
  dirs.push(dir)
  const log = silentLogger()
  const r = {
    dir, keys: generateSigningKeyPair(), clock: fakeClock(), statuses: [] as UpdateStatus[], versions: [] as Rig['versions'], republished: 0, restarts: 0,
    battery: options.battery ?? 80, healthFails: false, link: true, log,
  } as Rig
  const audit = createFileAuditLog(join(dir, 'edge', 'audit', 'commands.jsonl'))
  const make = (fetch: DownloadFetchFn): Updater => new Updater({
    pointId: 'P-01',
    dataDir: dir,
    publicKey: r.keys.publicKey,
    downloader: new ReleaseDownloader({ cloudUrl: 'http://web:3100', token: 'tok-for-tests', pointId: 'P-01', log, fetch, sleep: () => Promise.resolve(), maxAttempts: 2 }),
    clock: r.clock.now,
    emit: (status) => { r.statuses.push(status) },
    audit,
    log,
    baseVersions: () => BASE,
    battery: () => r.battery,
    health: () => ({ linkConnected: r.link, camerasOnline: 5 }),
    healthFails: () => r.healthFails,
    restart: options.autoRestart === false ? null : () => { r.restarts++; void r.restart() },
    setActiveVersions: (v) => { r.versions.push(v) },
    republish: () => { r.republished++ },
    timing: TIMING,
  } satisfies UpdaterDeps)
  let fetchFn = options.fetch ?? cloudFetch()
  r.updater = make(fetchFn)
  r.updater.start()
  r.restart = async (fetch?: DownloadFetchFn) => {
    if (fetch !== undefined) fetchFn = fetch
    await r.updater.stop()
    r.updater = make(fetchFn)
    r.updater.start()
  }
  r.deliver = (event, opts = {}) => {
    const jws = opts.jws === undefined ? signRelease(event, opts.key ?? r.keys.privateKey) : opts.jws
    r.updater.handle({ topic: 'gchub/v2/P-01/cfg/release', payload: Buffer.from(JSON.stringify(event)), userProperties: jws === null ? {} : { jws }, correlationData: null })
  }
  r.audit = () => readFileSync(join(dir, 'edge', 'audit', 'commands.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line) as Record<string, unknown>)
  r.phases = () => r.statuses.map(s => s.errorCode === null ? s.phase : `${s.phase}:${s.errorCode}`)
  return r
}

/** Consecutive repeats removed. */
const distinct = (items: string[]): string[] => items.filter((item, i) => item !== items[i - 1])
const final = (r: Rig): Promise<void> => vi.waitFor(() => expect(r.statuses.some(s => ['applied', 'rolled_back', 'failed', 'rejected'].includes(s.phase))).toBe(true), { timeout: 3000 })
const allValid = (r: Rig): void => { for (const s of r.statuses) expect(updateStatusSchema.safeParse(s).success, JSON.stringify(s)).toBe(true) }

describe('Updater: happy path', () => {
  it('runs every phase in order, installs into slot a, restarts once and applies with the new versions', async () => {
    const r = rig()
    const event = releaseEvent(r.clock)
    r.deliver(event)
    await final(r)
    expect(distinct(r.phases())).toEqual(['received', 'downloading', 'verifying', 'installing', 'health_check', 'applied'])
    // Progress: from 0, by steps of 25 %, never twice the same step (one chunk per artifact here: 0 then 50).
    expect(r.statuses.filter(s => s.phase === 'downloading').map(s => s.progressPct)).toEqual([0, 50])
    // Before the install the old versions run; from the health check on, the new ones.
    expect(r.statuses.find(s => s.phase === 'installing')).toMatchObject({ softwareVersion: 'sim-edge/0.1.0', modelVersion: 'epp-v1.3' })
    expect(r.statuses.at(-1)).toMatchObject({ phase: 'applied', releaseId: event.data.releaseId, sequence: 1, softwareVersion: 'sim-edge/0.2.0', modelVersion: 'epp-v1.4', errorCode: null })
    expect(r.restarts).toBe(1)
    expect(r.republished).toBe(1)
    expect(r.versions.at(-1)).toEqual({ software: 'sim-edge/0.2.0', model: 'epp-v1.4' })
    const state = readUpdaterState(r.dir)
    expect(state).toMatchObject({ active: { slot: 'a', sequence: 1, softwareVersion: 'sim-edge/0.2.0' }, previous: null, lastSequence: 1, pending: null, last: { phase: 'applied' } })
    expect(readFileSync(join(r.dir, 'edge/release/slots/a/epp-v1.4.onnx'))).toEqual(MODEL)
    expect(JSON.parse(readFileSync(join(r.dir, 'edge/release/slots/a/manifest.json'), 'utf8'))).toMatchObject({ releaseId: event.data.releaseId, sequence: 1 })
    expect(statSync(join(r.dir, 'edge/release/state.json')).mode & 0o777).toBe(0o600)
    expect(statSync(join(r.dir, 'edge/release')).mode & 0o777).toBe(0o700)
    expect(existsSync(join(r.dir, 'edge/release/download', event.data.releaseId))).toBe(false)
    expect(r.updater.view()).toEqual({ activeSoftware: 'sim-edge/0.2.0', activeModel: 'epp-v1.4', slot: 'a', phase: 'applied', sequence: 1 })
    expect(r.audit().map(a => [a.command, a.outcome, a.status])).toEqual([['cfg.release', 'accepted', null], ['cfg.release', 'accepted', 'ok']])
    expect(JSON.stringify(r.audit())).not.toContain('tok-for-tests')
    allValid(r)

    // A second release goes to slot b and keeps slot a as fallback.
    r.statuses.length = 0
    r.deliver(releaseEvent(r.clock, { sequence: 2 }))
    await final(r)
    expect(readUpdaterState(r.dir)).toMatchObject({ active: { slot: 'b', sequence: 2 }, previous: { slot: 'a', sequence: 1 } })
  })

  it('ignores the same sequence when the retained message comes again, also after a restart', async () => {
    const r = rig()
    const event = releaseEvent(r.clock)
    r.deliver(event)
    await final(r)
    const count = r.statuses.length
    const auditLines = r.audit().length
    r.deliver(event)
    await r.restart()
    r.deliver(event)
    await new Promise(resolve => setTimeout(resolve, 30))
    expect(r.statuses).toHaveLength(count)
    expect(r.audit()).toHaveLength(auditLines)
    expect(r.updater.view().activeSoftware).toBe('sim-edge/0.2.0')
    // After the restart the active release is read back from disk.
    expect(r.versions.at(-1)).toEqual({ software: 'sim-edge/0.2.0', model: 'epp-v1.4' })
  })
})

describe('Updater: refusals', () => {
  it('rejects a bad signature, a command-key signature and a missing signature, with the current versions', async () => {
    const r = rig()
    const other = generateSigningKeyPair()
    r.deliver(releaseEvent(r.clock), { key: other.privateKey })
    const event = releaseEvent(r.clock)
    // A command signature by the right key is not a release signature.
    r.deliver(event, { jws: signCommand({ time: event.time, data: { expiresAt: event.time, jti: 'x' } }, r.keys.privateKey) })
    r.deliver(releaseEvent(r.clock), { jws: null })
    // A body changed after the signature.
    const signed = releaseEvent(r.clock)
    const jws = signRelease(signed, r.keys.privateKey)
    r.deliver({ ...signed, data: { ...signed.data, conditions: { minBatteryPct: 0, notBefore: null }, sequence: 7 } }, { jws })
    // Unverified: no `evt/update` (a forged copy must not change the state of a real release in the cloud).
    expect(r.phases()).toEqual([])
    expect(readUpdaterState(r.dir).lastSequence).toBe(0)
    expect(r.audit()).toHaveLength(4)
    expect(r.audit().every(a => a.outcome === 'rejected' && a.verified === false && a.errorCode === 'bad_signature')).toBe(true)
    allValid(r)
  })

  it('rejects a release of another point and a foreign source', () => {
    const r = rig()
    r.deliver(releaseEvent(r.clock, { pointId: 'P-02' }))
    r.deliver(releaseEvent(r.clock, { source: 'gchub/edge/P-02' }))
    expect(r.phases()).toEqual([])
    expect(r.audit().map(a => a.errorCode)).toEqual(['wrong_point', 'bad_signature'])
    allValid(r)
  })

  it('rejects a lower sequence than the last accepted one', async () => {
    const r = rig()
    r.deliver(releaseEvent(r.clock, { sequence: 5 }))
    await final(r)
    r.statuses.length = 0
    r.deliver(releaseEvent(r.clock, { sequence: 4 }))
    expect(r.phases()).toEqual(['rejected:stale_sequence'])
    expect(readUpdaterState(r.dir).active?.sequence).toBe(5)
    allValid(r)
  })

  it('ignores an invalid message without an event, and warns', () => {
    const r = rig()
    r.updater.handle({ topic: 'gchub/v2/P-01/cfg/release', payload: Buffer.from('{"nope":1}'), userProperties: {}, correlationData: null })
    expect(r.statuses).toHaveLength(0)
    expect(r.log.warnings).toContain('invalid release message ignored')
    expect(r.audit()[0]).toMatchObject({ outcome: 'ignored', command: 'cfg.release' })
  })

  it('without the release key or cloud access ignores every release with one warning', () => {
    const dir = tempDir()
    dirs.push(dir)
    const log = silentLogger()
    const statuses: UpdateStatus[] = []
    const updater = new Updater({
      pointId: 'P-01', dataDir: dir, publicKey: null, downloader: null, clock: () => new Date(), emit: s => statuses.push(s), audit: { append() {} }, log,
      baseVersions: () => BASE, battery: () => 90, health: () => ({ linkConnected: true, camerasOnline: 1 }), healthFails: () => false, restart: null, setActiveVersions() {}, republish() {},
    })
    const clock = fakeClock()
    const keys = generateSigningKeyPair()
    for (let i = 0; i < 3; i++) {
      const event = releaseEvent(clock)
      updater.handle({ topic: 'gchub/v2/P-01/cfg/release', payload: Buffer.from(JSON.stringify(event)), userProperties: { jws: signRelease(event, keys.privateKey) }, correlationData: null })
    }
    expect(statuses).toHaveLength(0)
    expect(log.warnings.filter(w => w.startsWith('edge update is not available'))).toHaveLength(1)
    expect(log.errors).toHaveLength(0)
  })
})

describe('Updater: conditions, failures and rollback', () => {
  it('waits while the battery is low (one waiting event), then goes on', async () => {
    const r = rig({ battery: 20 })
    r.deliver(releaseEvent(r.clock, { minBatteryPct: 40 }))
    await vi.waitFor(() => expect(r.phases()).toEqual(['received', 'waiting']))
    await new Promise(resolve => setTimeout(resolve, 40))
    expect(r.phases()).toEqual(['received', 'waiting'])
    expect(r.updater.view().phase).toBe('waiting')
    r.battery = 60
    await final(r)
    expect(r.phases().at(-1)).toBe('applied')
    expect(r.phases().filter(p => p === 'waiting')).toHaveLength(1)
    allValid(r)
  })

  it('waits until notBefore on the edge clock', async () => {
    const r = rig()
    r.deliver(releaseEvent(r.clock, { notBefore: new Date(r.clock.now().getTime() + 60_000).toISOString() }))
    await vi.waitFor(() => expect(r.phases()).toEqual(['received', 'waiting']))
    r.clock.advance(61_000)
    await final(r)
    expect(r.phases().at(-1)).toBe('applied')
  })

  it('rolls back when the health check fails: old versions active, rolled_back, a second restart', async () => {
    const r = rig()
    r.healthFails = true
    const event = releaseEvent(r.clock)
    r.deliver(event)
    await final(r)
    expect(r.phases().slice(-3)).toEqual(['installing', 'health_check', 'rolled_back:health_check_failed'])
    // The health check reports the new versions; the rollback reports the old ones again.
    expect(r.statuses.at(-2)).toMatchObject({ softwareVersion: 'sim-edge/0.2.0', modelVersion: 'epp-v1.4' })
    expect(r.statuses.at(-1)).toMatchObject({ releaseId: event.data.releaseId, softwareVersion: 'sim-edge/0.1.0', modelVersion: 'epp-v1.3' })
    expect(readUpdaterState(r.dir)).toMatchObject({ active: null, previous: null, lastSequence: 1, pending: null, last: { phase: 'rolled_back', errorCode: 'health_check_failed' } })
    expect(r.versions.at(-1)).toBeNull()
    await vi.waitFor(() => expect(r.restarts).toBe(2))
    expect(r.republished).toBe(1)
    expect(r.audit().at(-1)).toMatchObject({ outcome: 'accepted', status: 'failed', errorCode: 'health_check_failed' })
    allValid(r)
  })

  it('rolls back after the window when the link never comes up', async () => {
    const r = rig()
    r.link = false
    r.deliver(releaseEvent(r.clock))
    await final(r)
    expect(r.phases().at(-1)).toBe('rolled_back:health_check_failed')
  })

  it('fails with hash_mismatch when the artifact is not the one of the release, and keeps the versions', async () => {
    const r = rig()
    r.deliver(releaseEvent(r.clock, { modelSha: 'a'.repeat(64) }))
    await final(r)
    expect(r.phases().at(-1)).toBe('failed:hash_mismatch')
    expect(r.statuses.at(-1)).toMatchObject({ softwareVersion: 'sim-edge/0.1.0' })
    expect(readUpdaterState(r.dir)).toMatchObject({ active: null, pending: null, last: { phase: 'failed', errorCode: 'hash_mismatch' } })
    expect(r.restarts).toBe(0)
    allValid(r)
  })

  it('fails with download_failed when the cloud does not have the artifact (404)', async () => {
    const r = rig({ fetch: () => Promise.resolve(new Response(null, { status: 404 })) })
    r.deliver(releaseEvent(r.clock))
    await final(r)
    expect(r.phases()).toEqual(['received', 'downloading', 'failed:download_failed'])
    allValid(r)
  })

  it('resumes a download after a restart in the middle, with a Range request', async () => {
    const served: string[] = []
    const r = rig({ fetch: cloudFetch({ hold: 2500, served }) })
    r.deliver(releaseEvent(r.clock))
    await vi.waitFor(() => expect(existsSync(join(r.dir, 'edge/release/download'))).toBe(true))
    await vi.waitFor(() => {
      const [id] = readdirSync(join(r.dir, 'edge/release/download'))
      expect(statSync(join(r.dir, 'edge/release/download', id ?? '', 'sim-edge-0.2.0.tar.part')).size).toBe(2500)
    })
    expect(readUpdaterState(r.dir).pending?.phase).toBe('downloading')
    await r.restart(cloudFetch({ served }))
    await final(r)
    expect(served).toEqual(['sim-edge-0.2.0.tar', 'sim-edge-0.2.0.tar bytes=2500-', 'epp-v1.4.onnx'])
    expect(r.phases().at(-1)).toBe('applied')
    // The new run announces the download again with the progress it found on disk.
    expect(r.statuses.filter(s => s.phase === 'downloading')[1]?.progressPct).toBe(25)
    allValid(r)
  })

  it('runs the health check in place when there is no supervisor', async () => {
    const r = rig({ autoRestart: false })
    r.deliver(releaseEvent(r.clock))
    await final(r)
    expect(r.phases().slice(-2)).toEqual(['health_check', 'applied'])
    expect(r.restarts).toBe(0)
  })
})

describe('EdgeAgent with the update component', () => {
  it('routes cfg/release, sends valid evt/update events and reports the new versions in state', async () => {
    const dir = tempDir()
    dirs.push(dir)
    const link = new FakeLink()
    const clock = fakeClock()
    const keys = generateSigningKeyPair()
    const log = silentLogger()
    const agent = new EdgeAgent({
      pointId: 'P-01', link, simulation: makeSimulation(), findings: new FakeFindings(), dataDir: dir, publicKey: generateSigningKeyPair().publicKey, replayGuard: new ReplayGuard(),
      clock: clock.now, referenceNow: () => clock.now().getTime(), uploader: null, log,
      release: { publicKey: keys.publicKey, downloader: new ReleaseDownloader({ cloudUrl: 'http://web:3100', token: 't', pointId: 'P-01', log, fetch: cloudFetch() }), restart: null, timing: TIMING },
    })
    agent.start({ intervals: false })
    link.connect()
    await vi.waitFor(() => expect(link.events('state')).toHaveLength(1))
    expect(link.events('state')[0]?.data).toMatchObject({ softwareVersion: 'sim-edge/0.1.0' })
    const event = releaseEvent(clock)
    link.deliver('gchub/v2/P-01/cfg/release', JSON.stringify(event), { jws: signRelease(event, keys.privateKey) })
    // Another point's topic is not for this edge.
    link.deliver('gchub/v2/P-02/cfg/release', JSON.stringify(event), { jws: signRelease(event, keys.privateKey) })
    await vi.waitFor(() => expect(link.events('update').map(e => e.data.phase)).toContain('applied'), { timeout: 3000 })
    expect(distinct(link.events('update').map(e => e.data.phase as string))).toEqual(['received', 'downloading', 'verifying', 'installing', 'health_check', 'applied'])
    const update = link.published.find(p => p.topic === 'gchub/v2/P-01/evt/update')
    expect(update?.options).toMatchObject({ qos: 1, retain: false })
    expect(link.events('state').at(-1)?.data).toMatchObject({ softwareVersion: 'sim-edge/0.2.0', modelVersion: 'epp-v1.4' })
    expect(agent.releaseView()).toMatchObject({ slot: 'a', phase: 'applied' })
    expectAllValid(link)
    await agent.stop()
  })
})

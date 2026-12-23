import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { generateSigningKeyPair, ReplayGuard } from '@gchub/edge-contract'
import { DeliveryTracker } from '../faults/reconciliation.ts'
import { EdgeAgent, writeTamperedCopy } from './agent.ts'
import { EdgeChaos } from './chaos.ts'
import { EvidenceUploader } from './uploader.ts'
import type { EvidenceFileKind } from './uploader.ts'
import { expectAllValid, FakeFindings, FakeLink, makeFinding, makeSimulation, silentLogger, tempDir } from './test-support.ts'

const dirs: string[] = []
afterEach(() => {
  vi.useRealTimers()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

interface Rig {
  agent: EdgeAgent
  link: FakeLink
  findings: FakeFindings
  chaos: EdgeChaos
  delivery: DeliveryTracker
  uploads: { findingId: string, kind: string, path: string, sha256: string, bytes: number }[]
  dir: string
}

function rig(options: { dir?: string, resume?: boolean, delivery?: DeliveryTracker, chaos?: EdgeChaos, findings?: FakeFindings } = {}): Rig {
  const dir = options.dir ?? tempDir()
  if (options.dir === undefined) dirs.push(dir)
  const link = new FakeLink()
  const findings = options.findings ?? new FakeFindings()
  const chaos = options.chaos ?? new EdgeChaos()
  const delivery = options.delivery ?? new DeliveryTracker()
  const uploads: Rig['uploads'] = []
  const uploader = {
    enqueue: (job: Rig['uploads'][number]) => { uploads.push(job) },
    runDue: () => Promise.resolve(),
    start() {},
    stop() {},
  } as unknown as EvidenceUploader
  const keys = generateSigningKeyPair()
  const agent = new EdgeAgent({
    pointId: 'P-01', link, simulation: makeSimulation(), findings, dataDir: dir, publicKey: keys.publicKey, replayGuard: new ReplayGuard(),
    clock: chaos.now, uploader, log: silentLogger(), chaos, delivery, resume: options.resume === true,
  })
  agent.start({ intervals: false })
  return { agent, link, findings, chaos, delivery, uploads, dir }
}

const settle = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 25))

describe('clock_skew', () => {
  it('moves the capture time and the telemetry by the offset', async () => {
    const r = rig()
    r.chaos.clockOffsetMs = 300_000
    r.link.connect()
    r.findings.emit(makeFinding())
    r.agent.sendTelemetry()
    await vi.waitFor(() => expect(r.link.events('finding')).toHaveLength(1))
    const captured = Date.parse(String(r.link.events('finding')[0]?.data.capturedAt))
    expect(captured - Date.now()).toBeGreaterThan(290_000)
    expect(captured - Date.now()).toBeLessThan(310_000)
    const tel = r.link.events('tel')[0]?.data as { clockOffsetMs: number }
    expect(tel.clockOffsetMs).toBeGreaterThan(290_000)
    expectAllValid(r.link)
  })
})

describe('duplicate_events', () => {
  it('sends each finding event twice with the same id and seq, and counts the copies', async () => {
    const r = rig()
    r.chaos.duplicate = true
    r.link.connect()
    await settle()
    const before = r.link.events('finding').length
    r.findings.emit(makeFinding())
    await vi.waitFor(() => expect(r.link.events('finding')).toHaveLength(before + 2))
    const [a, b] = r.link.events('finding').slice(-2)
    expect(a?.id).toBe(b?.id)
    expect(a?.seq).toBe(b?.seq)
    expect(r.chaos.duplicatesSent).toBeGreaterThan(0)
    expect(r.delivery.snapshot().duplicates).toBe(r.chaos.duplicatesSent)
    // State and telemetry are not duplicated.
    expect(new Set(r.link.events('state').map(e => e.id)).size).toBe(r.link.events('state').length)
  })
})

describe('delayed_events', () => {
  it('holds finding events until the delay passed, and lets telemetry through', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'Date'] })
    const r = rig()
    r.link.connect()
    await vi.advanceTimersByTimeAsync(50)
    r.chaos.holdMs = 5000
    r.findings.emit(makeFinding())
    r.agent.sendTelemetry()
    await vi.advanceTimersByTimeAsync(100)
    expect(r.link.events('finding')).toHaveLength(0)
    expect(r.link.events('tel')).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(5000)
    expect(r.link.events('finding')).toHaveLength(1)
    // The capture time is the time of the event, not of the send: the delay shows in the latency.
    const event = r.link.events('finding')[0]
    expect(Date.parse(event?.sentat ?? '') - Date.parse(event?.time ?? '')).toBeGreaterThanOrEqual(5000)
    expect(r.delivery.snapshot().records.size).toBe(1)
  })
})

describe('out_of_order_events', () => {
  it('piles events up for the window and sends them newest first', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'Date'] })
    const r = rig()
    r.link.connect()
    await vi.advanceTimersByTimeAsync(50)
    r.chaos.reorderWindowMs = 4000
    const first = makeFinding()
    const second = makeFinding()
    r.findings.emit(first)
    await vi.advanceTimersByTimeAsync(1000)
    r.findings.emit(second)
    await vi.advanceTimersByTimeAsync(100)
    expect(r.link.events('finding')).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(4000)
    const seqs = r.link.events('finding').map(e => e.seq)
    expect(seqs).toHaveLength(2)
    expect(seqs[0]).toBeGreaterThan(seqs[1] as number)
    expect(r.delivery.snapshot().outOfOrder).toBeGreaterThan(0)
  })
})

describe('battery_low and no_sun', () => {
  it('overrides the battery level and the solar power', async () => {
    const r = rig()
    r.link.connect()
    r.chaos.batteryPct = 12
    r.chaos.noSun = true
    r.agent.sendTelemetry()
    await vi.waitFor(() => expect(r.link.events('tel')).toHaveLength(1))
    expect(r.link.events('tel')[0]?.data).toMatchObject({ batteryPct: 12, solarW: 0 })
    expectAllValid(r.link)
  })
})

describe('evidence_tamper', () => {
  it('writes a copy with exactly one byte changed and keeps the original', () => {
    const dir = tempDir()
    dirs.push(dir)
    const source = join(dir, 'clip.mp4')
    const bytes = Buffer.from(Array.from({ length: 100 }, (_, i) => i))
    writeFileSync(source, bytes)
    const copy = writeTamperedCopy(source, join(dir, 'tampered'), 'x-clip')
    const changed = readFileSync(copy)
    expect(changed).toHaveLength(bytes.length)
    expect([...changed].filter((b, i) => b !== bytes[i])).toHaveLength(1)
    expect(readFileSync(source).equals(bytes)).toBe(true)
  })

  it('publishes the true hash in the manifest and uploads the altered copy, once per credit', async () => {
    const r = rig()
    r.link.connect()
    const first = makeFinding()
    const second = makeFinding()
    const dir = join(r.dir, 'files')
    mkdirSync(dir)
    for (const f of [first, second]) {
      writeFileSync(join(dir, `${f.id}.mp4`), Buffer.from('0123456789abcdef'.repeat(10)))
      r.findings.paths.set(`${f.id}/clip`, join(dir, `${f.id}.mp4`))
    }
    r.chaos.tamper = { kinds: new Set<EvidenceFileKind>(['clip']), remaining: 1 }
    r.findings.emit({ ...first, evidence: { thumbnail: false, clip: true } })
    r.findings.emit({ ...second, evidence: { thumbnail: false, clip: true } })
    await vi.waitFor(() => expect(r.uploads).toHaveLength(2))
    const [a, b] = r.uploads
    expect(a?.path).not.toBe(join(dir, `${first.id}.mp4`))
    expect(readFileSync(a?.path ?? '').equals(readFileSync(join(dir, `${first.id}.mp4`)))).toBe(false)
    expect(b?.path).toBe(join(dir, `${second.id}.mp4`))
    // The manifest has the hash of the original file.
    const manifests = r.link.events('evidence').map(e => (e.data as { files: { sha256: string }[] }).files[0]?.sha256)
    expect(manifests[0]).toBe(a?.sha256)
    expect(r.chaos.filesTampered).toBe(1)
    expect(r.chaos.tamper?.remaining).toBe(0)
  })
})

describe('malformed_message and stream health', () => {
  it('publishRaw sends the payload as it is, and refuses without a link', async () => {
    const r = rig()
    expect(await r.agent.publishRaw('finding', 'x')).toBe('refused')
    r.link.connect()
    expect(await r.agent.publishRaw('finding', '{"bad":true}')).toBe('sent')
    const raw = r.link.published.find(p => p.payload === '{"bad":true}')
    expect(raw?.topic).toBe('gchub/v2/P-01/evt/finding')
    expect(raw?.options.qos).toBe(1)
  })

  it('reports a degraded stream once and clears it', async () => {
    const r = rig()
    r.link.connect()
    r.agent.reportStreamHealth('P-01-PTZ-1', 'low_fps')
    r.agent.reportStreamHealth('P-01-PTZ-1', 'low_fps')
    r.agent.reportStreamHealth('P-01-PTZ-1', null)
    await vi.waitFor(() => expect(r.link.events('health')).toHaveLength(2))
    expect(r.link.events('health').map(e => e.data)).toMatchObject([
      { cameraId: 'P-01-PTZ-1', status: 'degraded', reason: 'low_fps' },
      { cameraId: 'P-01-PTZ-1', status: 'ok', reason: null },
    ])
    expectAllValid(r.link)
  })
})

describe('restart and resume', () => {
  it('a crash does not publish the offline state; the next agent resumes unacknowledged findings with the same capture time', async () => {
    const delivery = new DeliveryTracker()
    const chaos = new EdgeChaos()
    const a = rig({ delivery, chaos })
    a.link.connect()
    await settle()
    const finding = makeFinding()
    a.findings.emit(finding)
    await vi.waitFor(() => expect(a.link.events('finding')).toHaveLength(1))
    expect(delivery.resume(finding.id)?.openAcked).toBe(true)
    const capturedAt = String(a.link.events('finding')[0]?.data.capturedAt)

    const states = a.link.events('state').length
    await a.agent.stop({ crash: true })
    expect(a.link.events('state')).toHaveLength(states)

    // A finding that appears while the edge is down: only the tracker sees it.
    const during = makeFinding()
    delivery.generated(during.id)
    const store = new FakeFindings()
    store.list = () => [during, finding]
    const b = rig({ dir: a.dir, delivery, chaos, resume: true, findings: store })
    b.link.connect()
    await vi.waitFor(() => expect(b.link.events('finding')).toHaveLength(1))
    await settle()
    // Only the finding the cloud never acknowledged is sent, and the one that was acknowledged is not repeated.
    const sent = b.link.events('finding').map(e => (e.data as { findingId: string }).findingId)
    expect(sent).toEqual([during.id])
    expect(b.agent.bootId).not.toBe(a.agent.bootId)
    expect(b.agent.outbox.lastSeq).toBeGreaterThan(a.agent.outbox.lastSeq)
    // The finding of the first run keeps its capture time when it changes after the restart.
    store.emit({ ...finding, status: 'closed' })
    await vi.waitFor(() => expect(b.link.events('finding')).toHaveLength(2))
    expect((b.link.events('finding')[1]?.data as { capturedAt: string, status: string })).toMatchObject({ capturedAt, status: 'closed' })
  })
})

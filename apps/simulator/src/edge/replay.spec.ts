import { randomUUID } from 'node:crypto'
import { rmSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { generateSigningKeyPair, makeEvent, MESSAGE_TYPES, ReplayGuard, signCommand } from '@gchub/edge-contract'
import { EdgeAgent } from './agent.ts'
import { UnskewedReplayGuard } from './replay.ts'
import { expectAllValid, FakeFindings, FakeLink, fakeClock, makeSimulation, silentLogger, tempDir } from './test-support.ts'
import type { EvidenceUploader } from './uploader.ts'

const dirs: string[] = []
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })

describe('UnskewedReplayGuard', () => {
  it('purges with its own clock and ignores the clock of the caller', () => {
    let now = 1_000
    const guard = new UnskewedReplayGuard(() => now)
    expect(guard.check('a', 5_000, 1_000)).toBe('new')
    // The caller clock jumped ahead past the expiry: the entry must stay.
    expect(guard.check('a', 5_000, 9_000)).toBe('replayed')
    now = 5_001
    expect(guard.check('a', 5_000, 0)).toBe('new')
  })

  it('stays bounded and fails closed like the contract guard', () => {
    const guard = new UnskewedReplayGuard(() => 0, 2)
    expect(guard.check('a', 10, 0)).toBe('new')
    expect(guard.check('b', 10, 0)).toBe('new')
    expect(guard.check('c', 10, 0)).toBe('full')
  })
})

describe('clock_skew fault and the replay memory', () => {
  function setup(guard: ReplayGuard, real: ReturnType<typeof fakeClock>, skew: { ms: number }) {
    const dir = tempDir()
    dirs.push(dir)
    const link = new FakeLink()
    const cloud = generateSigningKeyPair()
    const uploader = { enqueue() {}, runDue: () => Promise.resolve(), start() {}, stop() {} } as unknown as EvidenceUploader
    const agent = new EdgeAgent({
      pointId: 'P-01', link, simulation: makeSimulation(), findings: new FakeFindings(), dataDir: dir, publicKey: cloud.publicKey,
      replayGuard: guard, clock: () => new Date(real.now().getTime() + skew.ms), uploader, log: silentLogger(),
    })
    agent.start({ intervals: false })
    link.connect()
    const send = (jti: string, ttlMs: number): void => {
      const time = real.now()
      const event = makeEvent({
        type: MESSAGE_TYPES.ptzReq,
        source: 'gchub/cloud',
        time: time.toISOString(),
        seq: 1,
        data: {
          issuedBy: { sub: 'user-123', name: 'Test User' },
          reason: 'inspection',
          expiresAt: new Date(time.getTime() + ttlMs).toISOString(),
          jti,
          cameraId: 'P-01-PTZ-1',
          action: 'move',
          panDelta: 10,
          tiltDelta: 0,
        },
      })
      link.deliver('gchub/v2/P-01/cmd/ptz/req', JSON.stringify(event), { jws: signCommand(event, cloud.privateKey) })
    }
    const codes = (): (string | null)[] => link.events('cmd_res').map(e => `${String(e.data.status)}:${String(e.data.errorCode)}`)
    return { link, send, codes, agent }
  }

  it('rejects a replay after the fault stops, even if the skewed clock passed the memory expiry', async () => {
    const real = fakeClock()
    // The fault starts after the edge booted (the edge refuses commands issued before its boot time).
    const skew = { ms: 0 }
    const t = setup(new UnskewedReplayGuard(() => real.now().getTime()), real, skew)
    skew.ms = 200_000
    const a = randomUUID()
    t.send(a, 300_000)
    await vi.waitFor(() => expect(t.codes()).toEqual(['ok:null']))
    // 140 s later the skewed clock (+200 s) is past the memory expiry of `a` (expiry + 30 s) but the real one is not.
    real.advance(140_000)
    t.send(randomUUID(), 300_000)
    await vi.waitFor(() => expect(t.codes()).toHaveLength(2))
    // The fault stops. `a` is still valid for 160 s by the real clock.
    skew.ms = 0
    t.send(a, 300_000)
    await vi.waitFor(() => expect(t.codes()).toHaveLength(3))
    expect(t.codes()[1]).toBe('ok:null')
    expect(t.codes()[2]).toBe('rejected:replayed')
    expectAllValid(t.link)
  })
})

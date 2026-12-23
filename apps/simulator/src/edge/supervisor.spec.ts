import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DeliveryTracker } from '../faults/reconciliation.ts'
import type { SimContext } from '../runtime/context.ts'
import { EdgeChaos } from './chaos.ts'
import type { EdgeHandle, StartEdgeDeps } from './index.ts'
import { EdgeSupervisor } from './supervisor.ts'
import { makeSimulation, silentLogger, tempDir } from './test-support.ts'

const dirs: string[] = []
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }) })

function setup() {
  const started: { deps: StartEdgeDeps }[] = []
  const closed: (boolean | undefined)[] = []
  const handleFor = (n: number): EdgeHandle => ({
    agent: { bootId: `boot-${n}`, linkLatencyMs: () => 7, outbox: { length: 2, dropped: 1 } } as unknown as EdgeHandle['agent'],
    close: options => { closed.push(options?.crash); return Promise.resolve() },
  })
  const testDir = tempDir()
  dirs.push(testDir)
  const ctx = { simulation: makeSimulation(), log: silentLogger(), config: { dataDir: testDir, edge: { point: 'P-01' } } } as unknown as SimContext
  for (const name of ['expired', 'wrong-point', 'unknown-ca']) {
    mkdirSync(join(testDir, name), { recursive: true })
    writeFileSync(join(testDir, name, 'client.crt'), 'x')
  }
  const supervisor = new EdgeSupervisor({
    ctx,
    delivery: new DeliveryTracker(),
    chaos: new EdgeChaos(),
    testIdentityDir: testDir,
    start: (_ctx, deps) => { started.push({ deps }); return handleFor(started.length) },
  })
  return { supervisor, started, closed, testDir }
}

describe('EdgeSupervisor', () => {
  it('begins with the point identity and shares the chaos and the tracker with every agent', () => {
    const { supervisor, started } = setup()
    supervisor.begin()
    supervisor.begin()
    expect(started).toHaveLength(1)
    expect(started[0]?.deps).toMatchObject({ chaos: supervisor.chaos, resume: false })
    expect(started[0]?.deps.identityDir).toBeUndefined()
    expect(supervisor).toMatchObject({ running: true, identity: 'point', restarts: 0 })
    expect(supervisor.bootId()).toBe('boot-1')
    expect(supervisor.outboxLength()).toBe(2)
  })

  it('stop(crash) then start gives a new agent with resume on, and counts the restart', async () => {
    const { supervisor, started, closed } = setup()
    supervisor.begin()
    await supervisor.stop({ crash: true })
    expect(supervisor.running).toBe(false)
    expect(supervisor.bootId()).toBeNull()
    expect(await supervisor.publishRaw('x')).toBe('edge_down')
    await supervisor.start()
    expect(closed).toEqual([true])
    expect(started[1]?.deps.resume).toBe(true)
    expect(supervisor.restarts).toBe(1)
    expect(supervisor.bootId()).toBe('boot-2')
    // Starting twice does nothing.
    await supervisor.start()
    expect(started).toHaveLength(2)
  })

  it('does not wait forever for an agent that cannot stop (a pending acknowledgement of the broker)', async () => {
    const started: StartEdgeDeps[] = []
    let closeCalls = 0
    const ctx = { simulation: makeSimulation(), log: silentLogger(), config: { edge: { point: 'P-01' } } } as unknown as SimContext
    const supervisor = new EdgeSupervisor({
      ctx,
      delivery: new DeliveryTracker(),
      chaos: new EdgeChaos(),
      closeTimeoutMs: 20,
      testIdentityDir: tempDir(),
      start: (_ctx, deps) => {
        started.push(deps)
        return { agent: { bootId: 'x' } as unknown as EdgeHandle['agent'], close: () => { closeCalls++; return new Promise<void>(() => {}) } }
      },
    })
    supervisor.begin()
    await supervisor.stop({ crash: false })
    expect(closeCalls).toBe(1)
    expect(supervisor.running).toBe(false)
    await supervisor.start()
    expect(supervisor.running).toBe(true)
    expect(started).toHaveLength(2)
  })

  it('useIdentity restarts with the test folder and null restores the point identity', async () => {
    const { supervisor, started, testDir, closed } = setup()
    supervisor.begin()
    expect(supervisor.identityAvailable('expired')).toBe(true)
    await supervisor.useIdentity('wrong-point')
    expect(started[1]?.deps.identityDir).toBe(join(testDir, 'wrong-point'))
    expect(supervisor.identity).toBe('wrong-point')
    await supervisor.useIdentity('wrong-point')
    expect(started).toHaveLength(2)
    await supervisor.useIdentity(null)
    expect(started[2]?.deps.identityDir).toBeUndefined()
    // The identity change is a clean stop.
    expect(closed).toEqual([undefined, undefined])
  })

  it('restartForRelease restarts cleanly with resume on, hands every agent the restart hook, and skips a stopped edge', async () => {
    const { supervisor, started, closed } = setup()
    supervisor.begin()
    expect(typeof started[0]?.deps.restart).toBe('function')
    await supervisor.restartForRelease()
    expect(closed).toEqual([undefined])
    expect(started[1]?.deps.resume).toBe(true)
    expect(supervisor.restarts).toBe(1)
    expect(supervisor.bootId()).toBe('boot-2')
    // The hook of the agent goes through the same serial path.
    started[1]?.deps.restart?.()
    await vi.waitFor(() => expect(started).toHaveLength(3))
    await supervisor.stop({ crash: false })
    await supervisor.restartForRelease()
    expect(started).toHaveLength(3)
    expect(supervisor.running).toBe(false)
  })

  it('reports the release state from disk while the edge is stopped', async () => {
    const { supervisor } = setup()
    expect(supervisor.release()).toEqual({ activeSoftware: 'sim-edge/0.1.0', activeModel: 'sim-ground-truth-1', slot: null, phase: null, sequence: null })
    await supervisor.close()
  })

  it('reports a missing test identity and does nothing after close', async () => {
    const { supervisor, started, testDir } = setup()
    rmSync(join(testDir, 'expired'), { recursive: true })
    expect(supervisor.identityAvailable('expired')).toBe(false)
    supervisor.begin()
    await supervisor.close()
    await supervisor.start()
    await supervisor.useIdentity('unknown-ca')
    expect(started).toHaveLength(1)
    expect(supervisor.running).toBe(false)
  })
})

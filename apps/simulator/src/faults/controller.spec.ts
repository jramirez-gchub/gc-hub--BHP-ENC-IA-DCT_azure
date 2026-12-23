import { afterEach, describe, expect, it } from 'vitest'
import { FaultController, paramsSchema } from './controller.ts'
import { CATALOG } from './catalog.ts'
import { FaultError, FAULT_IDS } from './types.ts'
import { FakeToxiproxy, makeEnv } from './test-support.ts'
import type { Rig } from './test-support.ts'

const toxi: FakeToxiproxy[] = []
afterEach(async () => { for (const t of toxi.splice(0)) await t.close() })

async function withLink(): Promise<{ rig: Rig, proxy: FakeToxiproxy, faults: FaultController }> {
  const proxy = new FakeToxiproxy()
  await proxy.listen()
  toxi.push(proxy)
  const rig = makeEnv(proxy.link())
  return { rig, proxy, faults: new FaultController(rig.env) }
}

const code = async (promise: Promise<unknown>): Promise<string> => {
  try {
    await promise
  }
  catch (error) {
    if (error instanceof FaultError) return error.code
    throw error
  }
  return 'none'
}

describe('catalog', () => {
  it('has every fault of the plan once, with Spanish texts and a strict schema', () => {
    expect(CATALOG.map(d => d.id).sort()).toEqual([...FAULT_IDS].sort())
    for (const def of CATALOG) {
      expect(def.label.length).toBeGreaterThan(3)
      expect(def.expect.length).toBeGreaterThan(10)
      const schema = paramsSchema(def)
      expect(schema.safeParse({ unknownField: 1 }).success).toBe(false)
    }
  })
})

describe('params validation', () => {
  it('applies defaults, rejects unknown fields, out of range values and wrong types', () => {
    const { faults } = { faults: new FaultController(makeEnv().env) }
    expect(faults.validate('link_latency', {}).params).toEqual({ latencyMs: 800, jitterMs: 100, durationSec: 120 })
    expect(() => faults.validate('link_latency', { latencyMs: 10_001 })).toThrow(FaultError)
    expect(() => faults.validate('link_latency', { latencyMs: -1 })).toThrow(FaultError)
    expect(() => faults.validate('link_latency', { latencyMs: 1.5 })).toThrow(FaultError)
    expect(() => faults.validate('link_latency', { latencyMs: '5' })).toThrow(FaultError)
    expect(() => faults.validate('link_latency', { evil: 1 })).toThrow(FaultError)
    expect(() => faults.validate('link_down', { durationSec: 0 })).toThrow(FaultError)
    expect(() => faults.validate('link_down', { durationSec: 3601 })).toThrow(FaultError)
    expect(() => faults.validate('camera_down', {})).toThrow(FaultError)
    expect(() => faults.validate('camera_down', { cameraId: '../x' })).toThrow(FaultError)
    expect(() => faults.validate('evidence_tamper', { kind: 'all' })).toThrow(FaultError)
    expect(() => faults.validate('clock_skew', { offsetSec: 4000 })).toThrow(FaultError)
    expect(faults.validate('clock_skew', { offsetSec: -90 }).params.offsetSec).toBe(-90)
    expect(() => faults.validate('nope', {})).toThrow(FaultError)
    expect(() => faults.validate('__proto__', {})).toThrow(FaultError)
  })
})

describe('lifecycle', () => {
  it('starts, lists, stops, and ends by itself at the duration (fake clock)', async () => {
    const rig = makeEnv()
    const faults = new FaultController(rig.env)
    const started = await faults.start('clock_skew', { offsetSec: 120, durationSec: 30 })
    expect(started?.remainingSec).toBe(30)
    expect(rig.edge.chaos.clockOffsetMs).toBe(120_000)
    rig.clock.now += 10_000
    await faults.tick()
    expect(faults.active()[0]?.remainingSec).toBe(20)
    rig.clock.now += 20_000
    await faults.tick()
    expect(faults.active()).toEqual([])
    expect(rig.edge.chaos.clockOffsetMs).toBe(0)
    expect(faults.history().map(h => h.event)).toEqual(['expired', 'started'])
  })

  it('a fault without a duration runs until it is stopped; a second start is a conflict', async () => {
    const rig = makeEnv()
    const faults = new FaultController(rig.env)
    // `duplicate_events` has a default duration; override with the maximum and stop by hand.
    await faults.start('duplicate_events', { durationSec: 3600 })
    expect(rig.edge.chaos.duplicate).toBe(true)
    expect(await code(faults.start('duplicate_events', {}))).toBe('conflict')
    await faults.stop('duplicate_events')
    expect(rig.edge.chaos.duplicate).toBe(false)
    expect(await code(faults.stop('duplicate_events'))).toBe('not_found')
    expect(await code(faults.stop('nope'))).toBe('not_found')
  })

  it('stopAll ends every fault and reports how many', async () => {
    const rig = makeEnv()
    const faults = new FaultController(rig.env)
    await faults.start('duplicate_events', {})
    await faults.start('battery_low', { batteryPct: 9 })
    expect(rig.edge.chaos.batteryPct).toBe(9)
    expect(await faults.stopAll()).toBe(2)
    expect(faults.active()).toEqual([])
    expect(rig.edge.chaos.batteryPct).toBeNull()
    expect(await faults.stopAll()).toBe(0)
  })

  it('a start that throws leaves nothing active and undoes what it did', async () => {
    const { rig, faults } = await withLink()
    await toxi[0]?.close()
    expect(await code(faults.start('link_down', {}))).toBe('unavailable')
    expect(faults.active()).toEqual([])
    expect(rig.edge.calls).toEqual([])
  })

  it('reports unavailable faults and refuses to start them', async () => {
    const rig = makeEnv()
    const faults = new FaultController(rig.env)
    const link = faults.catalog().find(f => f.id === 'link_down')
    expect(link).toMatchObject({ available: false })
    expect(link?.unavailableReason).toContain('SIM_LINK_URL')
    expect(await code(faults.start('link_down', {}))).toBe('unavailable')
    rig.edge.available.delete('expired')
    expect(await code(faults.start('cert_expired', {}))).toBe('unavailable')
  })
})

describe('camera faults (world side)', () => {
  it('camera_down stops the feed and makes the ONVIF device unreachable; stop restores both', async () => {
    const rig = makeEnv()
    const faults = new FaultController(rig.env)
    await faults.start('camera_down', { cameraId: 'p01-ptz1' })
    expect(rig.modes.get('p01-ptz1')).toEqual({ kind: 'down' })
    expect(rig.device.options.get('p01-ptz1')).toEqual({ unreachable: true })
    await faults.stop('camera_down', { cameraId: 'p01-ptz1' })
    expect(rig.modes.get('p01-ptz1')).toEqual({ kind: 'normal' })
    expect(rig.device.options.get('p01-ptz1')).toEqual({ unreachable: false })
  })

  it('works per camera: two cameras at once, and a stop without a camera is a conflict', async () => {
    const rig = makeEnv()
    const faults = new FaultController(rig.env)
    await faults.start('camera_down', { cameraId: 'p01-ptz1' })
    await faults.start('camera_down', { cameraId: 'p01-ptz2' })
    expect(await code(faults.start('camera_down', { cameraId: 'p01-ptz2' }))).toBe('conflict')
    expect(await code(faults.stop('camera_down'))).toBe('conflict')
    await faults.stop('camera_down', { cameraId: 'p01-ptz2' })
    expect(faults.active().map(a => a.params.cameraId)).toEqual(['p01-ptz1'])
  })

  it('refuses a camera that is not in the world (404)', async () => {
    const faults = new FaultController(makeEnv().env)
    expect(await code(faults.start('camera_down', { cameraId: 'p09-ptz1' }))).toBe('not_found')
    expect(faults.active()).toEqual([])
  })

  it('video_freeze and low_fps set the feed mode and tell the edge stream monitor; they exclude each other', async () => {
    const rig = makeEnv()
    const faults = new FaultController(rig.env)
    await faults.start('video_freeze', { cameraId: 'p01-ptz1' })
    expect(rig.modes.get('p01-ptz1')).toEqual({ kind: 'freeze' })
    expect(rig.edge.stream).toEqual([['p01-ptz1', 'low_fps']])
    expect(await code(faults.start('low_fps', { cameraId: 'p01-ptz1' }))).toBe('conflict')
    await faults.stop('video_freeze', { cameraId: 'p01-ptz1' })
    expect(rig.edge.stream.at(-1)).toEqual(['p01-ptz1', null])
    await faults.start('low_fps', { cameraId: 'p01-ptz1', fps: 3 })
    expect(rig.modes.get('p01-ptz1')).toEqual({ kind: 'slow', divisor: 5 })
  })

  it.each([['camera_tamper', 'tamper'], ['image_dark', 'tooDark'], ['image_blurry', 'tooBlurry']] as const)('%s sets and clears the ONVIF condition', async (id, field) => {
    const rig = makeEnv()
    const faults = new FaultController(rig.env)
    await faults.start(id, { cameraId: 'p01-ptz3' })
    expect(rig.device.conditions.get('p01-ptz3')).toEqual({ [field]: true })
    await faults.stop(id, { cameraId: 'p01-ptz3' })
    expect(rig.device.conditions.get('p01-ptz3')).toEqual({ [field]: false })
  })
})

describe('edge faults', () => {
  it('edge_restart stops the agent (crash by default) and starts it at the end', async () => {
    const rig = makeEnv()
    const faults = new FaultController(rig.env)
    await faults.start('edge_restart', { durationSec: 20 })
    expect(rig.edge.calls).toEqual(['stop:crash'])
    rig.clock.now += 20_000
    await faults.tick()
    expect(rig.edge.calls).toEqual(['stop:crash', 'start'])
    await faults.start('edge_restart', { mode: 'clean' })
    expect(rig.edge.calls.at(-1)).toBe('stop:clean')
  })

  it('switches: duplicates, reorder window, delay, battery, no sun', async () => {
    const rig = makeEnv()
    const faults = new FaultController(rig.env)
    await faults.start('out_of_order_events', { windowSec: 6 })
    await faults.start('delayed_events', { delaySec: 45 })
    await faults.start('no_sun', { drainPctPerMin: 7 })
    await faults.start('update_health_fails', {})
    expect(rig.edge.chaos).toMatchObject({ reorderWindowMs: 6000, holdMs: 45_000, noSun: true, drainPctPerMin: 7, updateHealthFails: true })
    await faults.stopAll()
    expect(rig.edge.chaos).toMatchObject({ reorderWindowMs: 0, holdMs: 0, noSun: false, drainPctPerMin: 0, updateHealthFails: false })
  })

  it('malformed_message is instant: it publishes an invalid and an oversize payload and records the result', async () => {
    const rig = makeEnv()
    const faults = new FaultController(rig.env)
    expect(await faults.start('malformed_message', {})).toBeNull()
    expect(faults.active()).toEqual([])
    expect(rig.edge.raw).toHaveLength(2)
    expect(() => JSON.parse(rig.edge.raw[0] ?? '')).not.toThrow()
    expect((rig.edge.raw[1] ?? '').length).toBeGreaterThan(65_536)
    expect(faults.history()[0]).toMatchObject({ id: 'malformed_message', event: 'started' })
    expect(faults.history()[0]?.detail).toContain('sent')
  })

  it('evidence_tamper arms the credits and ends by itself when they are used', async () => {
    const rig = makeEnv()
    const faults = new FaultController(rig.env)
    await faults.start('evidence_tamper', { kind: 'both', count: 2 })
    expect(rig.edge.chaos.tamper?.kinds).toEqual(new Set(['thumbnail', 'clip']))
    expect(faults.active()[0]?.detail).toContain('Quedan 2')
    rig.edge.chaos.takeTamper('clip')
    rig.edge.chaos.takeTamper('thumbnail')
    expect(rig.edge.chaos.takeTamper('clip')).toBe(false)
    await faults.tick()
    expect(faults.active()).toEqual([])
    expect(rig.edge.chaos.tamper).toBeNull()
  })
})

describe('identity faults', () => {
  it.each([['cert_expired', 'expired'], ['cert_wrong_point', 'wrong-point'], ['cert_unknown_ca', 'unknown-ca']] as const)('%s reconnects with the test identity and restores the point identity', async (id, name) => {
    const rig = makeEnv()
    const faults = new FaultController(rig.env)
    await faults.start(id, {})
    expect(rig.edge.identity).toBe(name)
    await faults.stop(id)
    expect(rig.edge.identity).toBe('point')
  })

  it('two identity faults, or an identity fault and a restart, conflict', async () => {
    const rig = makeEnv()
    const faults = new FaultController(rig.env)
    await faults.start('cert_expired', {})
    expect(await code(faults.start('cert_wrong_point', {}))).toBe('conflict')
    expect(await code(faults.start('edge_restart', {}))).toBe('conflict')
  })
})

describe('link faults (fake Toxiproxy API)', () => {
  it('link_down disables every proxy and stop enables them again', async () => {
    const { proxy, faults } = await withLink()
    await faults.start('link_down', { durationSec: 150 })
    expect([...proxy.proxies.values()].map(p => p.enabled)).toEqual([false, false, false])
    await faults.stop('link_down')
    expect([...proxy.proxies.values()].map(p => p.enabled)).toEqual([true, true, true])
  })

  it('mqtt_only_down disables the broker proxy only; it conflicts with link_down', async () => {
    const { proxy, faults } = await withLink()
    await faults.start('mqtt_only_down', {})
    expect([...proxy.proxies.values()].map(p => [p.name, p.enabled])).toEqual([['mqtt', false], ['web', true], ['relay', true]])
    expect(await code(faults.start('link_down', {}))).toBe('conflict')
    await faults.stop('mqtt_only_down')
    expect(proxy.proxies.get('mqtt')?.enabled).toBe(true)
  })

  it('latency, bandwidth, reset and slow close add named toxics in both directions and stop removes only their own', async () => {
    const { proxy, faults } = await withLink()
    await faults.start('link_latency', { latencyMs: 500, jitterMs: 50 })
    await faults.start('link_bandwidth', { rateKBps: 8 })
    const toxics = proxy.proxies.get('mqtt')?.toxics ?? []
    expect(toxics.map(t => t.name).sort()).toEqual(['sim-link_bandwidth-downstream', 'sim-link_bandwidth-upstream', 'sim-link_latency-downstream', 'sim-link_latency-upstream'])
    expect(toxics.find(t => t.name === 'sim-link_latency-upstream')).toMatchObject({ type: 'latency', stream: 'upstream', attributes: { latency: 500, jitter: 50 } })
    expect(toxics.find(t => t.name === 'sim-link_bandwidth-downstream')).toMatchObject({ type: 'bandwidth', attributes: { rate: 8 } })
    await faults.stop('link_latency')
    expect(proxy.proxies.get('web')?.toxics.map(t => t.name).sort()).toEqual(['sim-link_bandwidth-downstream', 'sim-link_bandwidth-upstream'])
    await faults.start('link_reset', {})
    await faults.start('link_slow_close', { delayMs: 2000 })
    expect(proxy.proxies.get('relay')?.toxics.map(t => t.type).sort()).toEqual(['bandwidth', 'bandwidth', 'reset_peer', 'reset_peer', 'slow_close', 'slow_close'])
    await faults.stopAll()
    expect([...proxy.proxies.values()].every(p => p.toxics.length === 0 && p.enabled)).toBe(true)
  })

  it('stopping a latency toxic does not re-enable a proxy that link_down disabled', async () => {
    const { proxy, faults } = await withLink()
    await faults.start('link_latency', {})
    await faults.start('link_down', {})
    await faults.stop('link_latency')
    expect(proxy.proxies.get('mqtt')?.enabled).toBe(false)
  })

  it('a proxy that does not exist (make sim has no web or relay) is skipped for mqtt_only_down', async () => {
    const proxy = new FakeToxiproxy(['mqtt'])
    await proxy.listen()
    toxi.push(proxy)
    const faults = new FaultController(makeEnv(proxy.link()).env)
    await faults.start('link_down', {})
    expect(proxy.proxies.get('mqtt')?.enabled).toBe(false)
    expect((await faults.linkState()).proxies.map(p => p.name)).toEqual(['mqtt'])
  })

  it('resetAll (boot cleanup) enables every proxy and removes only the sim-* toxics', async () => {
    const proxy = new FakeToxiproxy()
    await proxy.listen()
    toxi.push(proxy)
    proxy.proxies.get('mqtt')!.enabled = false
    proxy.proxies.get('web')!.toxics.push({ name: 'sim-link_latency-upstream', type: 'latency', stream: 'upstream', toxicity: 1, attributes: {} }, { name: 'other-tool', type: 'latency', stream: 'upstream', toxicity: 1, attributes: {} })
    await proxy.link().resetAll()
    expect([...proxy.proxies.values()].every(p => p.enabled)).toBe(true)
    expect(proxy.proxies.get('web')?.toxics.map(t => t.name)).toEqual(['other-tool'])
  })

  it('the state shows the proxies and the edge', async () => {
    const { faults } = await withLink()
    const link = await faults.linkState()
    expect(link).toMatchObject({ configured: true, reachable: true })
    expect(link.proxies.map(p => p.name)).toEqual(['mqtt', 'web', 'relay'])
    expect(faults.edgeState()).toMatchObject({ enabled: true, running: true, identity: 'point', queued: 3, mqttLatencyMs: 12, release: { activeSoftware: 'sim-edge/0.1.0', slot: null, phase: null } })
  })
})

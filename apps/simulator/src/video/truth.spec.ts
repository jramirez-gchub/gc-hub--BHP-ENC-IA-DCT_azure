import { request } from 'node:http'
import type { IncomingMessage } from 'node:http'
import { afterEach, describe, expect, it } from 'vitest'
import { loadConfig } from '../config.ts'
import { createLogger } from '../runtime/context.ts'
import type { SimContext } from '../runtime/context.ts'
import { CameraFeeds } from '../runtime/feeds.ts'
import { Simulation } from '../runtime/simulation.ts'
import { minimalScenario, testCamera } from '../testing/fixtures.ts'
import { readFrameCode } from './frame-code.ts'
import { startRawServer } from './raw-server.ts'
import type { RawServer } from './raw-server.ts'
import { TruthRecorder } from './truth.ts'
import type { TruthFrame } from './truth.ts'

const RAW = 'test-raw-token-0123456789-abcdefghij'
const TRUTH = 'test-truth-token-0123456789-abcdefgh'
const W = 640
const H = 360
const FRAME = W * H * 4
/** Actor id of the person: large on purpose, so it cannot be confused with a track alias in the JSON. */
const ACTOR = 3737

let server: RawServer | undefined
const open: IncomingMessage[] = []

function scenario(): ReturnType<typeof minimalScenario> {
  return minimalScenario({
    cameras: [
      // Fixed: every limit holds one pose.
      testCamera({ id: 'fix', x: 0, y: 0, height: 3, pan: 0, tilt: 8, hfov: 60, limits: { panMin: 0, panMax: 0, tiltMin: 8, tiltMax: 8, hfovMin: 60, hfovMax: 60 } }),
      testCamera({ id: 'ptz', x: 0, y: 0, height: 3, pan: 0, tilt: 8 }),
    ],
    persons: [{ id: ACTOR, route: { points: [[0, 12], [1, 12]], loop: true }, speed: 0.5, helmet: false, phone: true }],
    zones: [
      { id: 'exe', contractId: 'Z-P01-EXE', kind: 'exclusion', polygon: [[-3, 8], [3, 8], [3, 16], [-3, 16]] },
      { id: 'cru', kind: 'no_phone', circle: { x: 6, y: 20, radius: 3, sides: 8 } },
      { id: 'pas', kind: 'transit', polygon: [[-8, 2], [-6, 2], [-6, 10], [-8, 10]] },
    ],
  })
}

async function setup(truthToken: string | null = TRUTH, recorder?: TruthRecorder): Promise<{ ctx: SimContext, server: RawServer }> {
  const env: Record<string, string> = {
    SIM_CONTROL_TOKEN: 'c'.repeat(30), SIM_RAW_TOKEN: RAW, SIM_WIDTH: String(W), SIM_HEIGHT: String(H),
  }
  if (truthToken !== null) env.SIM_TRUTH_TOKEN = truthToken
  const config = loadConfig(env)
  config.raw.port = 0
  const simulation = new Simulation({ scenario: scenario(), seed: 1 })
  const feeds = new CameraFeeds(simulation, { width: W, height: H })
  const ctx: SimContext = { config, simulation, feeds, log: createLogger(() => {}) }
  server = await startRawServer(ctx, undefined, recorder)
  return { ctx, server }
}

function get(port: number, path: string, token: string | null): Promise<IncomingMessage> {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path, headers: token ? { authorization: `Bearer ${token}` } : {} }, res => {
      open.push(res)
      resolve(res)
    })
    req.on('error', reject)
    req.end()
  })
}

async function body(res: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = []
  for await (const chunk of res) chunks.push(chunk as Buffer)
  return Buffer.concat(chunks).toString('utf8')
}

async function getJson(port: number, path: string): Promise<{ status: number, text: string, headers: IncomingMessage['headers'] }> {
  const res = await get(port, path, TRUTH)
  return { status: res.statusCode ?? 0, text: await body(res), headers: res.headers }
}

const until = async (check: () => boolean): Promise<void> => {
  for (let i = 0; i < 300 && !check(); i++) await new Promise(r => setTimeout(r, 10))
  expect(check()).toBe(true)
}

/** Opens a coded stream of `camera` and collects its frames. */
async function codedStream(ctx: SimContext, port: number, camera = 'fix'): Promise<{ res: IncomingMessage, frames: Buffer[] }> {
  const res = await get(port, `/raw/${camera}?code=1`, RAW)
  expect(res.statusCode).toBe(200)
  let pending = Buffer.alloc(0)
  const frames: Buffer[] = []
  res.on('data', (chunk: Buffer) => {
    pending = Buffer.concat([pending, chunk])
    while (pending.length >= FRAME) {
      frames.push(pending.subarray(0, FRAME))
      pending = pending.subarray(FRAME)
    }
  })
  await until(() => ctx.feeds.subscriberCount(camera) >= 2)
  return { res, frames }
}

afterEach(async () => {
  for (const res of open.splice(0)) res.destroy()
  await server?.close()
  server = undefined
})

describe('truth routes: feature switch and access', () => {
  it('without SIM_TRUTH_TOKEN: /truth and ?code=1 answer 404 and nothing subscribes', async () => {
    const { server: s, ctx } = await setup(null)
    expect((await get(s.port, '/truth/fix?tick=1', TRUTH)).statusCode).toBe(404)
    expect((await get(s.port, '/truth/fix/zones', TRUTH)).statusCode).toBe(404)
    expect((await get(s.port, '/truth/fix/latest', TRUTH)).statusCode).toBe(404)
    expect((await get(s.port, '/raw/fix?code=1', RAW)).statusCode).toBe(404)
    expect(ctx.feeds.subscriberCount('fix')).toBe(0)
    // The plain stream still works.
    expect((await get(s.port, '/raw/fix', RAW)).statusCode).toBe(200)
  })

  it('answers 401 without a token, with a wrong token, with the raw token on /truth and with the truth token on /raw', async () => {
    const { server: s, ctx } = await setup()
    for (const path of ['/truth/fix?tick=1', '/truth/fix/zones', '/truth/fix/latest']) {
      expect((await get(s.port, path, null)).statusCode).toBe(401)
      expect((await get(s.port, path, 'wrong')).statusCode).toBe(401)
      expect((await get(s.port, path, RAW)).statusCode).toBe(401)
      expect((await get(s.port, path, `${TRUTH}x`)).statusCode).toBe(401)
    }
    expect((await get(s.port, '/raw/fix', TRUTH)).statusCode).toBe(401)
    expect((await get(s.port, '/raw/fix?code=1', TRUTH)).statusCode).toBe(401)
    expect(ctx.feeds.subscriberCount('fix')).toBe(0)
  })

  it('answers 404 for an unknown camera and for a tick that is not kept; 400 for a bad tick or query', async () => {
    const { server: s } = await setup()
    expect((await get(s.port, '/truth/p99-none?tick=1', TRUTH)).statusCode).toBe(404)
    expect((await get(s.port, '/truth/p99-none/zones', TRUTH)).statusCode).toBe(404)
    // No coded stream of the camera: nothing is kept.
    expect((await get(s.port, '/truth/fix?tick=1', TRUTH)).statusCode).toBe(404)
    for (const q of ['', '?tick=', '?tick=-1', '?tick=65536', '?tick=1.5', '?tick=01', '?tick=1e3', '?tick=abc', '?tick=1&tick=2', '?tick=1&x=1', '?x=1']) {
      expect((await get(s.port, `/truth/fix${q}`, TRUTH)).statusCode, q).toBe(400)
    }
    expect((await get(s.port, '/truth/fix/zones?x=1', TRUTH)).statusCode).toBe(400)
    expect((await get(s.port, '/truth/fix/latest?x=1', TRUTH)).statusCode).toBe(400)
    expect((await get(s.port, '/truth/fix/latest?tick=1', TRUTH)).statusCode).toBe(400)
    expect((await get(s.port, '/truth/p99-none/latest', TRUTH)).statusCode).toBe(404)
    expect((await get(s.port, '/raw/fix?code=2', RAW)).statusCode).toBe(400)
    expect((await get(s.port, '/raw/fix?code=1&code=1', RAW)).statusCode).toBe(400)
  })
})

describe('coded stream and truth', () => {
  it('sends the frame code of the render tick and serves the truth of that tick', async () => {
    const { server: s, ctx } = await setup()
    const { frames } = await codedStream(ctx, s.port)
    for (let i = 1; i <= 4; i++) {
      ctx.simulation.stepOnce()
      await until(() => frames.length >= i)
    }
    const ticks = frames.map(f => readFrameCode(new Uint8Array(f.buffer, f.byteOffset, f.length), W, H))
    expect(ticks).toEqual([1, 2, 3, 4])

    const tracks = new Set<number>()
    for (const tick of ticks) {
      const r = await getJson(s.port, `/truth/fix?tick=${tick}`)
      expect(r.status).toBe(200)
      expect(r.headers['cache-control']).toBe('no-store')
      expect(r.headers['content-type']).toBe('application/json')
      const t = JSON.parse(r.text) as TruthFrame
      expect(t.cameraId).toBe('fix')
      expect(t.tick).toBe(tick)
      expect(t.frame).toEqual({ width: W, height: H })
      expect(t.persons).toHaveLength(1)
      const p = t.persons[0]
      if (p === undefined) throw new Error('no person')
      const world = ctx.simulation.world
      const person = world.persons.find(q => q.id === ACTOR)
      expect({ helmet: p.helmet, vest: p.vest, phone: p.phone }).toEqual({ helmet: person?.helmet, vest: person?.vest, phone: person?.phone })
      expect(p.visiblePx).toBeGreaterThan(50)
      // Ground position: the person of the world, rounded to 0.1 m.
      // The world moved on after the render: compare with a tolerance of the step of the person.
      expect(Math.abs(p.ground[0] - (person?.x ?? NaN))).toBeLessThan(0.3)
      expect(Math.abs(p.ground[1] - (person?.y ?? NaN))).toBeLessThan(0.3)
      expect(p.ground.every(v => Math.abs(v * 10 - Math.round(v * 10)) < 1e-9)).toBe(true)
      const [x, y, w, h] = p.box
      expect(x).toBeGreaterThanOrEqual(0)
      expect(y).toBeGreaterThanOrEqual(0)
      expect(x + w).toBeLessThanOrEqual(1)
      expect(y + h).toBeLessThanOrEqual(1)
      expect(w).toBeGreaterThan(0)
      expect(h).toBeGreaterThan(w)
      // The head sits in the top part of the person box.
      expect(p.head).not.toBeNull()
      const [hx, hy, hw, hh] = p.head ?? [0, 0, 0, 0]
      expect(hy).toBeLessThan(y + h / 3)
      expect(hx + hw / 2).toBeGreaterThan(x)
      expect(hx + hw / 2).toBeLessThan(x + w)
      expect(hh).toBeLessThan(h / 2)
      tracks.add(p.track)
      // Privacy: no actor id, no `id` key.
      expect(r.text).not.toContain(String(ACTOR))
      expect(r.text).not.toMatch(/"id"/)
    }
    expect([...tracks]).toEqual([1])
  })

  it('a repeated frame (freeze) keeps the code and the truth of its render tick', async () => {
    const { server: s, ctx } = await setup()
    const { frames } = await codedStream(ctx, s.port)
    ctx.simulation.stepOnce()
    await until(() => frames.length >= 1)
    ctx.feeds.setMode('fix', { kind: 'freeze' })
    ctx.simulation.stepOnce()
    await until(() => frames.length >= 2)
    ctx.simulation.stepOnce()
    await until(() => frames.length >= 3)
    const ticks = frames.map(f => readFrameCode(new Uint8Array(f.buffer, f.byteOffset, f.length), W, H))
    expect(ticks).toEqual([1, 1, 1])
    expect((await getJson(s.port, '/truth/fix?tick=1')).status).toBe(200)
    // Ticks 2 and 3 were not rendered: no truth.
    expect((await getJson(s.port, '/truth/fix?tick=2')).status).toBe(404)
  })

  it('the plain stream stays byte-identical to the feed frame while a coded stream is open', async () => {
    const { server: s, ctx } = await setup()
    const plain = await get(s.port, '/raw/fix', RAW)
    const received: Buffer[] = []
    plain.on('data', (chunk: Buffer) => received.push(chunk))
    const { frames } = await codedStream(ctx, s.port)
    await until(() => ctx.feeds.subscriberCount('fix') === 3)
    const expected: Buffer[] = []
    const off = ctx.feeds.subscribe('fix', target => { expected.push(Buffer.from(target.rgba)) })
    for (let i = 1; i <= 2; i++) {
      ctx.simulation.stepOnce()
      await until(() => frames.length >= i && Buffer.concat(received).length >= i * FRAME)
    }
    off()
    const all = Buffer.concat(received)
    expect(all.length).toBe(2 * FRAME)
    expect(all.equals(Buffer.concat(expected))).toBe(true)
    // The plain stream has no code; the coded one differs from it.
    expect(readFrameCode(new Uint8Array(all.buffer, all.byteOffset, FRAME), W, H)).toBeNull()
    expect(frames[0]?.equals(all.subarray(0, FRAME))).toBe(false)
  })

  it('a reset clears the history and the track aliases', async () => {
    const recorder = new TruthRecorder()
    const { server: s, ctx } = await setup(TRUTH, recorder)
    const { frames } = await codedStream(ctx, s.port)
    ctx.simulation.stepOnce()
    ctx.simulation.stepOnce()
    await until(() => frames.length >= 1)
    expect((await getJson(s.port, '/truth/fix?tick=2')).status).toBe(200)
    expect(recorder.trackCount('fix')).toBe(1)
    ctx.simulation.reset()
    expect(recorder.size('fix')).toBe(0)
    expect(recorder.trackCount('fix')).toBe(0)
    expect((await getJson(s.port, '/truth/fix?tick=2')).status).toBe(404)
    ctx.simulation.stepOnce()
    expect(recorder.size('fix')).toBe(1)
    const t = JSON.parse((await getJson(s.port, '/truth/fix?tick=1')).text) as TruthFrame
    expect(t.persons[0]?.track).toBe(1)
  })

  it('keeps a bounded history: the oldest frames are dropped', async () => {
    const recorder = new TruthRecorder({ maxFrames: 5 })
    const { server: s, ctx } = await setup(TRUTH, recorder)
    const { frames } = await codedStream(ctx, s.port)
    for (let i = 1; i <= 12; i++) ctx.simulation.stepOnce()
    await until(() => frames.length >= 1)
    expect(recorder.size('fix')).toBe(5)
    expect((await getJson(s.port, '/truth/fix?tick=7')).status).toBe(404)
    expect((await getJson(s.port, '/truth/fix?tick=8')).status).toBe(200)
    expect((await getJson(s.port, '/truth/fix?tick=12')).status).toBe(200)
  })

  it('stops recording when the last coded stream closes and clears the history after the grace period', async () => {
    const recorder = new TruthRecorder({ graceMs: 50 })
    const { server: s, ctx } = await setup(TRUTH, recorder)
    const { res, frames } = await codedStream(ctx, s.port)
    ctx.simulation.stepOnce()
    await until(() => frames.length >= 1)
    res.destroy()
    await until(() => ctx.feeds.subscriberCount('fix') === 0)
    expect(recorder.size('fix')).toBe(1)
    await until(() => recorder.size('fix') === 0)
  })

  it('counts a coded stream as a raw stream', async () => {
    const { server: s, ctx } = await setup()
    await codedStream(ctx, s.port)
    for (let i = 1; i < 20; i++) expect((await get(s.port, '/raw/fix', RAW)).statusCode).toBe(200)
    expect((await get(s.port, '/raw/fix?code=1', RAW)).statusCode).toBe(503)
  })
})

describe('latest route', () => {
  it('answers 204 until a frame is rendered, then 200 with the newest frame (no actor id)', async () => {
    const { server: s, ctx } = await setup()
    const first = await get(s.port, '/truth/fix/latest', TRUTH)
    expect(first.statusCode).toBe(204)
    expect(first.headers['cache-control']).toBe('no-store')
    expect(await body(first)).toBe('')
    // The first call started the recording: the camera is rendered now.
    await until(() => ctx.feeds.subscriberCount('fix') === 1)
    ctx.simulation.stepOnce()
    ctx.simulation.stepOnce()
    const r = await getJson(s.port, '/truth/fix/latest')
    expect(r.status).toBe(200)
    expect(r.headers['content-type']).toBe('application/json')
    const t = JSON.parse(r.text) as TruthFrame
    expect(t.cameraId).toBe('fix')
    expect(t.tick).toBe(2)
    expect(t.persons).toHaveLength(1)
    expect(t.persons[0]?.ground).toHaveLength(2)
    expect(r.text).not.toContain(String(ACTOR))
    ctx.simulation.stepOnce()
    expect((JSON.parse((await getJson(s.port, '/truth/fix/latest')).text) as TruthFrame).tick).toBe(3)
    expect((await get(s.port, '/truth/fix/latest', TRUTH)).statusCode).toBe(200)
  })

  it('the lease keeps the camera subscribed, is renewed by each call and ends after the lease time', async () => {
    const recorder = new TruthRecorder({ latestLeaseMs: 300, graceMs: 20 })
    const { server: s, ctx } = await setup(TRUTH, recorder)
    await get(s.port, '/truth/fix/latest', TRUTH)
    expect(ctx.feeds.subscriberCount('fix')).toBe(1)
    // Renew twice, each time before the lease ends: the total time is over the lease time.
    for (let i = 0; i < 2; i++) {
      await new Promise(r => setTimeout(r, 200))
      expect(ctx.feeds.subscriberCount('fix')).toBe(1)
      await get(s.port, '/truth/fix/latest', TRUTH)
    }
    expect(ctx.feeds.subscriberCount('fix')).toBe(1)
    await until(() => ctx.feeds.subscriberCount('fix') === 0)
    await until(() => recorder.latest('fix') === undefined)
    // A new call starts it again.
    await get(s.port, '/truth/fix/latest', TRUTH)
    expect(ctx.feeds.subscriberCount('fix')).toBe(1)
  })

  it('a coded stream and a lease on the same camera do not break each other', async () => {
    const recorder = new TruthRecorder({ latestLeaseMs: 300, graceMs: 20 })
    const { server: s, ctx } = await setup(TRUTH, recorder)
    await get(s.port, '/truth/fix/latest', TRUTH)
    const { res, frames } = await codedStream(ctx, s.port)
    // The coded stream closes first: the lease still records.
    res.destroy()
    await until(() => ctx.feeds.subscriberCount('fix') === 1)
    await new Promise(r => setTimeout(r, 60))
    ctx.simulation.stepOnce()
    expect(recorder.latest('fix')?.tick).toBe(1)
    expect(frames.length).toBeLessThanOrEqual(1)
    await new Promise(r => setTimeout(r, 400))
    expect(ctx.feeds.subscriberCount('fix')).toBe(0)
    // The lease ends first while a coded stream is open: the stream still records.
    const second = await codedStream(ctx, s.port)
    await get(s.port, '/truth/fix/latest', TRUTH)
    await new Promise(r => setTimeout(r, 400))
    expect(ctx.feeds.subscriberCount('fix')).toBe(2)
    ctx.simulation.stepOnce()
    await until(() => second.frames.length >= 1)
    expect(recorder.latest('fix')?.tick).toBe(2)
    second.res.destroy()
    await until(() => ctx.feeds.subscriberCount('fix') === 0)
  })
})

describe('zones route', () => {
  it('returns the exclusion and no_phone zones of a fixed camera in normalized image coordinates', async () => {
    const { server: s } = await setup()
    const r = await getJson(s.port, '/truth/fix/zones')
    expect(r.status).toBe(200)
    expect(r.headers['cache-control']).toBe('no-store')
    const z = JSON.parse(r.text) as { cameraId: string, frame: unknown, zones: { id: string, contractId: string | null, kind: string, polygon: number[][] }[] }
    expect(z.cameraId).toBe('fix')
    expect(z.frame).toEqual({ width: W, height: H })
    expect(z.zones.map(zone => [zone.id, zone.contractId, zone.kind])).toEqual([['exe', 'Z-P01-EXE', 'exclusion'], ['cru', null, 'no_phone']])
    const exe = z.zones[0]
    if (exe === undefined) throw new Error('no zone')
    expect(exe.polygon.length).toBeGreaterThan(4)
    for (const [x, y] of exe.polygon) {
      expect(x).toBeGreaterThanOrEqual(0)
      expect(x).toBeLessThanOrEqual(1)
      expect(y).toBeGreaterThanOrEqual(0)
      expect(y).toBeLessThanOrEqual(1)
    }
    // The zone is straight ahead of the camera, below the horizon: centered and in the lower part of the image.
    const xs = exe.polygon.map(p => p[0] ?? 0), ys = exe.polygon.map(p => p[1] ?? 0)
    expect((Math.min(...xs) + Math.max(...xs)) / 2).toBeCloseTo(0.5, 2)
    expect(Math.min(...ys)).toBeGreaterThan(0.5)
  })

  it('answers 404 for a PTZ camera', async () => {
    const { server: s } = await setup()
    expect((await getJson(s.port, '/truth/ptz/zones')).status).toBe(404)
  })
})

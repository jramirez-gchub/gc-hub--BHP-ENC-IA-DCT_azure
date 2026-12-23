import { request } from 'node:http'
import type { IncomingMessage } from 'node:http'
import { afterEach, describe, expect, it } from 'vitest'
import { loadConfig } from '../config.ts'
import { createLogger } from '../runtime/context.ts'
import type { SimContext } from '../runtime/context.ts'
import { CameraFeeds } from '../runtime/feeds.ts'
import { Simulation } from '../runtime/simulation.ts'
import { p01 } from '../testing/fixtures.ts'
import { MAX_RAW_STREAMS, startRawServer } from './raw-server.ts'
import type { RawServer } from './raw-server.ts'

const TOKEN = 'test-token-0123456789-abcdefghij'
const W = 160
const H = 90
const FRAME = W * H * 4

let server: RawServer | undefined
const open: IncomingMessage[] = []

async function setup(): Promise<{ ctx: SimContext, server: RawServer }> {
  const config = loadConfig({
    SIM_CONTROL_TOKEN: 'c'.repeat(30), SIM_RAW_TOKEN: TOKEN, SIM_RAW_PORT: '8710', SIM_WIDTH: String(W), SIM_HEIGHT: String(H),
  })
  config.raw.port = 0
  const simulation = new Simulation({ scenario: p01(), seed: 1 })
  const feeds = new CameraFeeds(simulation, { width: W, height: H })
  const ctx: SimContext = { config, simulation, feeds, log: createLogger(() => {}) }
  server = await startRawServer(ctx)
  return { ctx, server }
}

function get(port: number, path: string, token: string | null = TOKEN): Promise<IncomingMessage> {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path, headers: token ? { authorization: `Bearer ${token}` } : {} }, res => {
      open.push(res)
      resolve(res)
    })
    req.on('error', reject)
    req.end()
  })
}

const until = async (check: () => boolean): Promise<void> => {
  for (let i = 0; i < 200 && !check(); i++) await new Promise(r => setTimeout(r, 10))
  expect(check()).toBe(true)
}

afterEach(async () => {
  for (const res of open.splice(0)) res.destroy()
  await server?.close()
  server = undefined
})

describe('raw server', () => {
  it('answers 401 without the token and with a wrong token', async () => {
    const { server: s, ctx } = await setup()
    expect((await get(s.port, '/raw/p01-ptz1', null)).statusCode).toBe(401)
    expect((await get(s.port, '/raw/p01-ptz1', 'wrong')).statusCode).toBe(401)
    expect((await get(s.port, '/raw/p01-ptz1', `${TOKEN}x`)).statusCode).toBe(401)
    expect(ctx.feeds.subscriberCount('p01-ptz1')).toBe(0)
  })

  it('answers 404 for an unknown camera and for other paths', async () => {
    const { server: s } = await setup()
    expect((await get(s.port, '/raw/p99-none')).statusCode).toBe(404)
    expect((await get(s.port, '/')).statusCode).toBe(404)
    expect((await get(s.port, '/raw/../etc/passwd')).statusCode).toBe(404)
  })

  it('streams whole RGBA frames and unsubscribes on disconnect', async () => {
    const { server: s, ctx } = await setup()
    const res = await get(s.port, '/raw/p01-ptz1')
    expect(res.statusCode).toBe(200)
    expect(res.headers['content-type']).toBe('application/octet-stream')
    let received = 0
    res.on('data', (chunk: Buffer) => { received += chunk.length })
    await until(() => ctx.feeds.subscriberCount('p01-ptz1') === 1)
    for (let i = 1; i <= 3; i++) {
      ctx.simulation.stepOnce()
      await until(() => received >= i * FRAME)
    }
    expect(received).toBe(3 * FRAME)
    res.destroy()
    await until(() => ctx.feeds.subscriberCount('p01-ptz1') === 0)
    expect(ctx.feeds.activeCameras()).toEqual([])
  })

  it('drops frames while the socket is backed up instead of buffering', async () => {
    const { server: s, ctx } = await setup()
    const res = await get(s.port, '/raw/p01-ptz1')
    res.pause()
    await until(() => ctx.feeds.subscriberCount('p01-ptz1') === 1)
    for (let i = 0; i < 200; i++) ctx.simulation.stepOnce()
    let received = 0
    res.on('data', (chunk: Buffer) => { received += chunk.length })
    res.resume()
    await new Promise(r => setTimeout(r, 200))
    expect(received).toBeLessThan(40 * FRAME)
  })

  it('refuses the stream over the limit', async () => {
    const { server: s, ctx } = await setup()
    for (let i = 0; i < MAX_RAW_STREAMS; i++) expect((await get(s.port, '/raw/p01-pan1')).statusCode).toBe(200)
    expect((await get(s.port, '/raw/p01-pan1')).statusCode).toBe(503)
    expect(ctx.feeds.subscriberCount('p01-pan1')).toBe(MAX_RAW_STREAMS)
  })

  it('camera_down: ends the open streams of the camera, refuses it with 503 while down, and serves it again after', async () => {
    const { server: s, ctx } = await setup()
    const live = await get(s.port, '/raw/p01-ptz1')
    const other = await get(s.port, '/raw/p01-pan1')
    expect(live.statusCode).toBe(200)
    let closed = false
    live.on('close', () => { closed = true })
    live.resume()
    other.resume()
    ctx.feeds.setMode('p01-ptz1', { kind: 'down' })
    await until(() => closed)
    expect(ctx.feeds.subscriberCount('p01-ptz1')).toBe(0)
    expect((await get(s.port, '/raw/p01-ptz1')).statusCode).toBe(503)
    // Another camera is not touched.
    expect(other.destroyed).toBe(false)
    expect((await get(s.port, '/raw/p01-pan1')).statusCode).toBe(200)
    ctx.feeds.setMode('p01-ptz1', { kind: 'normal' })
    expect((await get(s.port, '/raw/p01-ptz1')).statusCode).toBe(200)
  })
})

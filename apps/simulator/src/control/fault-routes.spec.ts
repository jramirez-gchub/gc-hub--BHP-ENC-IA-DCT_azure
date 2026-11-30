import { request } from 'node:http'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { SimConfig } from '../config.ts'
import { DeliveryTracker } from '../faults/reconciliation.ts'
import { FaultController } from '../faults/controller.ts'
import { FakeToxiproxy, makeEnv } from '../faults/test-support.ts'
import type { Rig } from '../faults/test-support.ts'
import { ScriptRunner } from '../faults/scripts.ts'
import type { Script } from '../faults/scripts.ts'
import { makeFinding, silentLogger } from '../edge/test-support.ts'
import type { Finding, FindingsStore, SimContext } from '../runtime/context.ts'
import { CameraFeeds } from '../runtime/feeds.ts'
import { p01Demo } from '../testing/fixtures.ts'
import { startControlServer } from './server.ts'
import type { ControlServer } from './server.ts'

const TOKEN = 'test-token-0123456789-abcdefghij'
let server: ControlServer
let rig: Rig
let toxi: FakeToxiproxy
let ctx: SimContext
const findings: Finding[] = []

const SCRIPT: Script = { id: 'prueba', title: 'Prueba', description: 'x', scenario: 'p01-demo-guiado', steps: [{ at: 1, fault: 'duplicate_events', params: {} }], expect: ['nota'] }

function call(method: string, path: string, options: { headers?: Record<string, string>, body?: unknown } = {}): Promise<{ status: number, json: () => any }> { // eslint-disable-line @typescript-eslint/no-explicit-any
  return new Promise((resolve, reject) => {
    const payload = options.body === undefined ? undefined : JSON.stringify(options.body)
    const headers: Record<string, string> = { Host: `127.0.0.1:${server.port}`, ...options.headers }
    if (payload !== undefined) headers['Content-Length'] = String(Buffer.byteLength(payload))
    const req = request({ host: '127.0.0.1', port: server.port, method, path, headers }, res => {
      const chunks: Buffer[] = []
      res.on('data', (c: Buffer) => chunks.push(c))
      res.on('end', () => resolve({ status: res.statusCode ?? 0, json: () => JSON.parse(Buffer.concat(chunks).toString('utf8')) }))
    })
    req.on('error', reject)
    if (payload !== undefined) req.write(payload)
    req.end()
  })
}

const authed = { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' }
const get = (path: string) => call('GET', path, { headers: authed })
const post = (path: string, body: unknown = {}, headers = authed) => call('POST', path, { body, headers })

beforeEach(async () => {
  toxi = new FakeToxiproxy()
  await toxi.listen()
  rig = makeEnv(toxi.link())
  const faults = new FaultController(rig.env)
  const simulation = rig.env.simulation as unknown as import('../runtime/simulation.ts').Simulation
  const store: FindingsStore = { list: () => findings, get: () => undefined, evidencePath: () => null, onChange: () => () => {} }
  const delivery = new DeliveryTracker()
  const scripts = new ScriptRunner({ simulation, faults, scripts: () => [SCRIPT], loadScenario: () => Promise.resolve(p01Demo()), log: silentLogger() })
  const config = {
    scenarioPath: '', seed: 1, width: 64, height: 36, dataDir: '/tmp',
    control: { host: '127.0.0.1', port: 0, token: TOKEN, auth: 'token' }, raw: { host: '127.0.0.1', port: 0, token: TOKEN }, video: false, detector: false, ffmpegPath: 'ffmpeg',
  } as SimConfig
  ctx = { config, simulation, feeds: new CameraFeeds(simulation, { width: 64, height: 36 }), log: silentLogger(), faults, scripts, delivery, edge: rig.edge, findings: store }
  server = await startControlServer(ctx)
})

afterEach(async () => {
  await server.close()
  await toxi.close()
  findings.length = 0
})

describe('fault routes', () => {
  it('require authentication, a JSON body on writes, and the same Host and Origin rules', async () => {
    expect((await call('GET', '/api/faults')).status).toBe(401)
    expect((await call('POST', '/api/faults/link_down/start', { body: {}, headers: { 'Content-Type': 'application/json' } })).status).toBe(401)
    expect((await call('GET', '/api/reconciliation')).status).toBe(401)
    expect((await call('GET', '/api/guiones')).status).toBe(401)
    expect((await call('POST', '/api/faults/link_down/start', { headers: { Authorization: `Bearer ${TOKEN}` }, body: undefined })).status).toBe(415)
    expect((await call('POST', '/api/faults/link_down/start', { body: {}, headers: { ...authed, Origin: 'http://evil.example' } })).status).toBe(403)
    expect((await call('GET', '/api/faults', { headers: { ...authed, Host: 'evil.example' } })).status).toBe(421)
  })

  it('GET /api/faults gives the catalog, the active faults, the link and the edge', async () => {
    const r = await get('/api/faults')
    expect(r.status).toBe(200)
    const body = r.json()
    expect(body.catalog).toHaveLength(25)
    expect(body.catalog.find((f: { id: string }) => f.id === 'link_down')).toMatchObject({ group: 'link', available: true })
    expect(body.active).toEqual([])
    expect(body.link.proxies.map((p: { name: string }) => p.name)).toEqual(['mqtt', 'web', 'relay'])
    expect(body.edge).toMatchObject({ enabled: true, running: true })
  })

  it('starts and stops a fault, and lists it while it is active', async () => {
    const started = await post('/api/faults/link_down/start', { durationSec: 150 })
    expect(started.status).toBe(200)
    expect(started.json().fault).toMatchObject({ id: 'link_down', remainingSec: 150 })
    expect(toxi.proxies.get('mqtt')?.enabled).toBe(false)
    expect((await get('/api/faults')).json().active).toHaveLength(1)
    expect((await post('/api/faults/link_down/stop')).status).toBe(200)
    expect(toxi.proxies.get('mqtt')?.enabled).toBe(true)
  })

  it('validation: 400 for bad parameters, 404 for an unknown fault or camera, 409 for a repeat or a conflict', async () => {
    expect((await post('/api/faults/link_latency/start', { latencyMs: 99999 })).status).toBe(400)
    expect((await post('/api/faults/link_latency/start', { unknown: 1 })).status).toBe(400)
    expect((await post('/api/faults/nope/start')).status).toBe(404)
    expect((await post('/api/faults/BAD%20ID/start')).status).toBe(400)
    expect((await post('/api/faults/camera_down/start', { cameraId: 'p09-x' })).status).toBe(404)
    expect((await post('/api/faults/link_down/start')).status).toBe(200)
    expect((await post('/api/faults/link_down/start')).status).toBe(409)
    expect((await post('/api/faults/mqtt_only_down/start')).status).toBe(409)
    expect((await post('/api/faults/link_reset/stop')).status).toBe(404)
    expect((await call('GET', '/api/faults/link_down/start', { headers: authed })).status).toBe(405)
  })

  it('answers 409 unavailable when the link controller is gone, without leaving a fault active', async () => {
    await toxi.close()
    const r = await post('/api/faults/link_down/start')
    expect(r.status).toBe(409)
    expect(r.json().error.code).toBe('unavailable')
    expect((await get('/api/faults')).json().link).toMatchObject({ configured: true, reachable: false })
    expect((await get('/api/faults')).json().active).toEqual([])
  })

  it('stop-all stops everything and rejects a body with fields', async () => {
    await post('/api/faults/duplicate_events/start')
    await post('/api/faults/battery_low/start')
    expect((await post('/api/faults/stop-all', { x: 1 })).status).toBe(400)
    const r = await post('/api/faults/stop-all')
    expect(r.json()).toEqual({ stopped: 2 })
  })

  it('never puts the link token in a reply', async () => {
    const text = JSON.stringify((await get('/api/faults')).json())
    expect(text).not.toContain('toxiproxy-test-token')
  })
})

describe('script routes', () => {
  it('lists scripts with their steps and notes, starts one, and stops it', async () => {
    const list = (await get('/api/guiones')).json()
    expect(list.scripts[0]).toMatchObject({ id: 'prueba', scenario: 'p01-demo-guiado', steps: [{ at: 1, kind: 'fault', name: 'duplicate_events' }], expect: ['nota'] })
    expect(list.status.state).toBe('idle')
    expect((await post('/api/guiones/nada/start')).status).toBe(404)
    expect((await post('/api/guiones/BAD%20ID/start')).status).toBe(400)
    const started = await post('/api/guiones/prueba/start')
    expect(started.status).toBe(200)
    expect(started.json().status).toMatchObject({ state: 'running', scriptId: 'prueba' })
    const stopped = await post('/api/guiones/stop')
    expect(stopped.json().status.state).toBe('stopped')
  })
})

describe('reconciliation route', () => {
  it('joins the findings store with the delivery records', async () => {
    const f = makeFinding()
    findings.push(f)
    ctx.delivery?.generated(f.id)
    ctx.delivery?.acked(f.id, 'open')
    const r = await get('/api/reconciliation')
    expect(r.status).toBe(200)
    expect(r.json().totals).toMatchObject({ generated: 1, delivered: 1, pending: 0 })
    expect(r.json().findings[0]).toMatchObject({ findingId: f.id, delivered: true })
    // No person identifier: only the documented fields.
    expect(Object.keys(r.json().findings[0]).sort()).toEqual(['acknowledgedAt', 'cameraId', 'capturedAt', 'delaySec', 'delivered', 'evidence', 'findingId', 'generatedAt', 'late', 'sentAt', 'type'])
  })

  it('is 409 without the simulated edge', async () => {
    delete ctx.delivery
    expect((await get('/api/reconciliation')).status).toBe(409)
  })
})

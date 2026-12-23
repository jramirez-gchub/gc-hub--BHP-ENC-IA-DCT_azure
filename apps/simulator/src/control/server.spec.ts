import { request } from 'node:http'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { SimConfig } from '../config.ts'
import type { Finding, FindingsStore, SimContext } from '../runtime/context.ts'
import { CameraFeeds } from '../runtime/feeds.ts'
import { Simulation } from '../runtime/simulation.ts'
import { p01, testCamera } from '../testing/fixtures.ts'
import { TICK_HZ } from '../world/types.ts'
import { startControlServer } from './server.ts'
import type { ControlServer } from './server.ts'
import { STATIC_FILES, CONSOLE_DIR } from './static.ts'
import { existsSync } from 'node:fs'

const TOKEN = 'test-token-0123456789-abcdefghij'

/** Parsed JSON of a reply. The specs read it freely. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any

interface Reply { status: number, headers: Record<string, string | string[] | undefined>, body: Buffer, json: () => Json }

let server: ControlServer
let sim: Simulation
let tmp: string
let store: FakeStore | undefined

class FakeStore implements FindingsStore {
  readonly listeners = new Set<(f: Finding) => void>()
  readonly finding: Finding
  readonly files: Record<string, string>
  constructor(finding: Finding, files: Record<string, string>) {
    this.finding = finding
    this.files = files
  }
  list() { return [this.finding] }
  get(id: string) { return id === this.finding.id ? this.finding : undefined }
  evidencePath(id: string, kind: 'thumbnail' | 'clip') { return id === this.finding.id ? (this.files[kind] ?? null) : null }
  onChange(listener: (f: Finding) => void) { this.listeners.add(listener); return () => { this.listeners.delete(listener) } }
}

const FINDING_ID = '3f1c2a52-6f1e-4b8e-9f42-2f3c6a1d0a11'

function makeFinding(): Finding {
  return {
    id: FINDING_ID, type: 'sin_casco', severity: 'critico', point: 'P-01', cameraId: 'p01-ptz1', zoneId: null,
    capturedAt: '2026-11-12T08:00:09-03:00', tick: 135, status: 'open', closedAtTick: null,
    boxes: [{ kind: 'person', bbox: [1, 2, 3, 4] }], frame: { width: 1280, height: 720 },
    evidence: { thumbnail: true, clip: true },
  }
}

function config(): SimConfig {
  return {
    scenarioPath: '', seed: 1, width: 64, height: 36, dataDir: tmp,
    control: { host: '127.0.0.1', port: 0, token: TOKEN, auth: 'token' },
    raw: { host: '127.0.0.1', port: 0, token: TOKEN }, video: false, detector: false, ffmpegPath: 'ffmpeg',
  }
}

function call(method: string, path: string, options: { headers?: Record<string, string>, body?: unknown, raw?: string, host?: string } = {}): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const payload = options.raw ?? (options.body === undefined ? undefined : JSON.stringify(options.body))
    const headers: Record<string, string> = { Host: options.host ?? `127.0.0.1:${server.port}`, ...options.headers }
    if (payload !== undefined) headers['Content-Length'] = String(Buffer.byteLength(payload))
    const req = request({ host: '127.0.0.1', port: server.port, method, path, headers }, res => {
      const chunks: Buffer[] = []
      res.on('data', (c: Buffer) => chunks.push(c))
      res.on('end', () => {
        const body = Buffer.concat(chunks)
        resolve({ status: res.statusCode ?? 0, headers: res.headers, body, json: () => JSON.parse(body.toString('utf8')) })
      })
    })
    req.on('error', reject)
    if (payload !== undefined) req.write(payload)
    req.end()
  })
}

const bearer = { Authorization: `Bearer ${TOKEN}` }
const JSON_TYPE = { 'Content-Type': 'application/json' }
const authed = { ...bearer, ...JSON_TYPE }
const post = (path: string, body: unknown = {}, headers: Record<string, string> = authed) => call('POST', path, { body, headers })

function worldOf() { return sim.world }
function ticks(n: number) { for (let i = 0; i < n; i++) sim.stepOnce() }

beforeEach(async () => {
  tmp = mkdtempSync(join(tmpdir(), 'sim-control-'))
  sim = new Simulation({ scenario: p01(), seed: 1 })
  const feeds = new CameraFeeds(sim, { width: 64, height: 36 })
  const ctx: SimContext = {
    config: config(), simulation: sim, feeds, log: { info() {}, warn() {}, error() {} },
    ...(store ? { findings: store } : {}),
  }
  server = await startControlServer(ctx)
})

afterEach(async () => {
  await server.close()
  sim.dispose()
  rmSync(tmp, { recursive: true, force: true })
  store = undefined
})

describe('authentication', () => {
  it('returns 401 without credentials', async () => {
    const r = await call('GET', '/api/state')
    expect(r.status).toBe(401)
    expect(r.json().error.code).toBe('unauthorized')
    expect(r.headers['cache-control']).toBe('no-store')
  })

  it('accepts a bearer token', async () => {
    const r = await call('GET', '/api/state', { headers: bearer })
    expect(r.status).toBe(200)
    const state = r.json()
    expect(state.running).toBe(false)
    expect(state.world.cameras).toHaveLength(5)
    expect(state.scenario.id).toBe('p01-turno-normal')
  })

  it('rejects a wrong bearer token', async () => {
    const r = await call('GET', '/api/state', { headers: { Authorization: 'Bearer nope' } })
    expect(r.status).toBe(401)
  })

  it('login sets an HttpOnly SameSite=Strict cookie that authenticates', async () => {
    const login = await call('POST', '/api/login', { body: { token: TOKEN }, headers: JSON_TYPE })
    expect(login.status).toBe(200)
    const cookie = String(login.headers['set-cookie']?.[0])
    expect(cookie).toMatch(/HttpOnly/)
    expect(cookie).toMatch(/SameSite=Strict/)
    expect(cookie).toMatch(/Path=\//)
    expect(cookie).not.toContain(TOKEN)
    const pair = cookie.split(';')[0] as string
    expect((await call('GET', '/api/state', { headers: { Cookie: pair } })).status).toBe(200)
    expect((await call('GET', '/api/state', { headers: { Cookie: 'sim_session=abc' } })).status).toBe(401)
    const out = await call('POST', '/api/logout', { body: {}, headers: { ...JSON_TYPE, Cookie: pair } })
    expect(String(out.headers['set-cookie']?.[0])).toMatch(/Max-Age=0/)
    // Logout revokes the session on the server: the old cookie does not work any more.
    expect((await call('GET', '/api/state', { headers: { Cookie: pair } })).status).toBe(401)
    // A new login gives a different session id.
    const again = await call('POST', '/api/login', { body: { token: TOKEN }, headers: JSON_TYPE })
    const pair2 = String(again.headers['set-cookie']?.[0]).split(';')[0] as string
    expect(pair2).not.toBe(pair)
    expect((await call('GET', '/api/state', { headers: { Cookie: pair2 } })).status).toBe(200)
  })

  it('rejects a wrong login token and limits the attempts', async () => {
    for (let i = 0; i < 5; i++) {
      const r = await call('POST', '/api/login', { body: { token: 'wrong' }, headers: JSON_TYPE })
      expect(r.status).toBe(401)
    }
    const blocked = await call('POST', '/api/login', { body: { token: TOKEN }, headers: JSON_TYPE })
    expect(blocked.status).toBe(429)
    expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0)
  })
})

describe('request hardening', () => {
  it('returns 421 for a bad Host', async () => {
    const r = await call('GET', '/api/state', { headers: bearer, host: 'evil.example' })
    expect(r.status).toBe(421)
    expect((await call('GET', '/', { host: `evil.example:${server.port}` })).status).toBe(421)
    expect((await call('GET', '/', { host: `localhost:${server.port}` })).status).toBe(200)
  })

  it('rejects cross-site and cross-origin writes', async () => {
    const extras: Record<string, string>[] = [{ 'Sec-Fetch-Site': 'cross-site' }, { 'Sec-Fetch-Site': 'same-site' }, { Origin: 'http://evil.example' }]
    for (const extra of extras) {
      const r = await call('POST', '/api/sim/start', { body: {}, headers: { ...authed, ...extra } })
      expect(r.status).toBe(403)
    }
    expect(sim.running).toBe(false)
    const same = await call('POST', '/api/sim/pause', { body: {}, headers: { ...authed, 'Sec-Fetch-Site': 'same-origin', Origin: `http://127.0.0.1:${server.port}` } })
    expect(same.status).toBe(200)
  })

  it('requires a JSON content type on writes', async () => {
    const r = await call('POST', '/api/sim/pause', { raw: '{}', headers: { ...bearer, 'Content-Type': 'text/plain' } })
    expect(r.status).toBe(415)
  })

  it('rejects invalid JSON and oversized bodies', async () => {
    expect((await call('POST', '/api/look', { raw: '{nope', headers: authed })).status).toBe(400)
    const big = await call('POST', '/api/look', { raw: JSON.stringify({ name: 'day', pad: 'x'.repeat(70_000) }), headers: authed })
    expect(big.status).toBe(413)
  })

  it('sends the security headers', async () => {
    const r = await call('GET', '/')
    expect(r.status).toBe(200)
    expect(String(r.headers['content-security-policy'])).toContain("script-src 'self'")
    expect(String(r.headers['content-security-policy'])).toContain("frame-ancestors 'none'")
    expect(r.headers['x-content-type-options']).toBe('nosniff')
  })

  it('serves only files of the allow-list', async () => {
    expect((await call('GET', '/../package.json')).status).toBe(404)
    expect((await call('GET', '/%2e%2e/package.json')).status).toBe(404)
    expect((await call('GET', '/js/../../package.json')).status).toBe(404)
    expect((await call('GET', '/package.json')).status).toBe(404)
    expect((await call('GET', '/js/nope.js')).status).toBe(404)
    for (const path of STATIC_FILES.keys()) expect((await call('GET', path)).status, path).toBe(200)
  })

  it('every allow-list entry exists on disk', () => {
    for (const { file } of STATIC_FILES.values()) expect(existsSync(join(CONSOLE_DIR, file)), file).toBe(true)
  })
})

describe('validation', () => {
  it('returns 400 for an unknown field', async () => {
    const r = await post('/api/look', { name: 'night', extra: 1 })
    expect(r.status).toBe(400)
    expect(r.json().error.code).toBe('invalid_request')
  })

  it('returns 400 for numbers out of range', async () => {
    expect((await post('/api/cameras/p01-ptz1/ptz', { mode: 'continuous', panVel: 2, timeoutSec: 1 })).status).toBe(400)
    expect((await post('/api/persons/1/goto', { x: 99999, y: 0 })).status).toBe(400)
    expect((await post('/api/look', { name: 'dust', visibilityM: 1 })).status).toBe(400)
    expect((await call('GET', '/api/cameras/p01-ptz1/frame.rgba?w=5000', { headers: bearer })).status).toBe(400)
    expect((await call('GET', '/api/cameras/p01-ptz1/frame.rgba?w=300&h=3', { headers: bearer })).status).toBe(400)
  })

  it('maps world errors to 404 and 409', async () => {
    expect((await post('/api/persons/999/flag', { flag: 'helmet', value: false })).status).toBe(404)
    expect((await post('/api/cameras/nope/ptz', { mode: 'stop' })).status).toBe(404)
    expect((await call('DELETE', '/api/cameras/nope', { body: {}, headers: authed })).status).toBe(404)
    const dup = { ...testCamera({ id: 'p01-pan1' }) }
    expect((await post('/api/cameras', dup)).status).toBe(409)
    expect((await call('GET', '/api/nope', { headers: bearer })).status).toBe(404)
    expect((await call('GET', '/api/sim/start', { headers: bearer })).status).toBe(405)
  })
})

describe('simulation and cameras', () => {
  it('steps only while paused and resets', async () => {
    const r = await post('/api/sim/step')
    expect(r.status).toBe(200)
    expect(r.json().world.tick).toBe(1)
    expect((await post('/api/sim/reset')).json().world.tick).toBe(0)
    expect((await post('/api/sim/start')).json().running).toBe(true)
    expect((await post('/api/sim/step')).status).toBe(409)
    expect((await post('/api/sim/pause')).json().running).toBe(false)
  })

  it('lists and loads scenarios', async () => {
    const list = (await call('GET', '/api/scenarios', { headers: bearer })).json()
    expect(list.scenarios.map((s: { id: string }) => s.id)).toContain('p01-turno-normal')
    ticks(3)
    expect((await post('/api/scenario', { id: 'p01-turno-normal' })).json().world.tick).toBe(0)
    expect((await post('/api/scenario', { id: 'nope' })).status).toBe(404)
    expect((await post('/api/scenario', { id: '../x' })).status).toBe(400)
  })

  it('PTZ continuous moves the camera after ticks and stop stops it', async () => {
    const before = worldOf().getCamera('p01-ptz1')?.pan ?? 0
    const r = await post('/api/cameras/p01-ptz1/ptz', { mode: 'continuous', panVel: 0.5, timeoutSec: 5 })
    expect(r.status).toBe(200)
    ticks(TICK_HZ)
    const moved = worldOf().getCamera('p01-ptz1')?.pan ?? 0
    expect(moved).not.toBe(before)
    expect((await post('/api/cameras/p01-ptz1/ptz', { mode: 'stop' })).status).toBe(200)
    ticks(TICK_HZ)
    expect(worldOf().getCamera('p01-ptz1')?.pan).toBe(moved)
    expect((await post('/api/cameras/p01-ptz1/ptz', { mode: 'absolute', pan: before, hfov: 40 })).status).toBe(200)
    expect(worldOf().getCamera('p01-ptz1')?.motion?.kind).toBe('absolute')
  })

  it('adds, moves and removes a camera', async () => {
    expect((await post('/api/cameras', testCamera({ id: 'extra', x: 5, y: 10 }))).status).toBe(200)
    expect(worldOf().getCamera('extra')?.x).toBe(5)
    const patch = await call('PATCH', '/api/cameras/extra', { body: { x: 20, y: 30, pan: 10 }, headers: authed })
    expect(patch.status).toBe(200)
    expect(worldOf().getCamera('extra')).toMatchObject({ x: 20, y: 30, pan: 10 })
    expect((await call('PATCH', '/api/cameras/extra', { body: { id: 'other' }, headers: authed })).status).toBe(400)
    expect((await call('DELETE', '/api/cameras/extra', { body: {}, headers: authed })).status).toBe(200)
    expect(worldOf().getCamera('extra')).toBeUndefined()
  })

  it('answers frame.rgba with w*h*4 bytes and the size headers', async () => {
    const r = await call('GET', '/api/cameras/p01-ptz1/frame.rgba?w=160', { headers: bearer })
    expect(r.status).toBe(200)
    expect(r.headers['x-frame-width']).toBe('160')
    expect(r.headers['x-frame-height']).toBe('90')
    expect(r.body.length).toBe(160 * 90 * 4)
    const big = await call('GET', '/api/cameras/p01-pan1/frame.rgba?w=960', { headers: bearer })
    expect(big.body.length).toBe(960 * 540 * 4)
    expect((await call('GET', '/api/cameras/nope/frame.rgba?w=160', { headers: bearer })).status).toBe(404)
  })

  it('answers the free view', async () => {
    const q = 'x=0&y=-10&height=30&pan=0&tilt=35&hfov=70&w=200'
    const r = await call('GET', `/api/view.rgba?${q}`, { headers: bearer })
    expect(r.status).toBe(200)
    // The width snaps up to a fixed set (320 here), so the cache of render targets stays bounded.
    expect(r.headers['x-frame-width']).toBe('320')
    expect(r.body.length).toBe(320 * 180 * 4)
    expect(r.headers['x-frame-height']).toBe('180')
    expect((await call('GET', '/api/view.rgba?x=0&y=0&height=30&pan=0&tilt=35&hfov=70&w=200&z=1', { headers: bearer })).status).toBe(400)
    expect((await call('GET', '/api/view.rgba?x=0&y=0', { headers: bearer })).status).toBe(400)
  })
})

describe('actors and ambient', () => {
  it('sets a person flag', async () => {
    const id = worldOf().persons[0]?.id ?? 1
    expect((await post(`/api/persons/${id}/flag`, { flag: 'helmet', value: false })).status).toBe(200)
    expect(worldOf().persons.find(p => p.id === id)?.helmet).toBe(false)
  })

  it('sends a person to a point and to a zone, and a vehicle to a point', async () => {
    const person = worldOf().persons[0]
    const vehicle = worldOf().vehicles[0]
    expect((await post(`/api/persons/${person?.id}/goto`, { x: 10, y: 20 })).status).toBe(200)
    expect(person?.goal).toEqual([10, 20])
    const zone = worldOf().zones.find(z => z.id === 'excavadora')
    expect((await post(`/api/persons/${person?.id}/enter-zone`, { zoneId: 'excavadora' })).status).toBe(200)
    const goal = worldOf().persons.find(p => p.id === person?.id)?.goal
    expect(zone).toBeDefined()
    expect(goal).not.toBeNull()
    expect((await post(`/api/persons/${person?.id}/enter-zone`, { zoneId: 'nope' })).status).toBe(404)
    expect((await post(`/api/vehicles/${vehicle?.id}/goto`, { x: 0, y: 40 })).status).toBe(200)
    expect(worldOf().vehicles[0]?.goal).toEqual([0, 40])
  })

  it('changes the look', async () => {
    expect((await post('/api/look', { name: 'dust', visibilityM: 70 })).status).toBe(200)
    expect(worldOf().look).toMatchObject({ name: 'dust', visibilityM: 70 })
  })
})

describe('events', () => {
  it('delivers a state event over SSE and refuses without credentials', async () => {
    expect((await call('GET', '/api/events')).status).toBe(401)
    const text = await new Promise<string>((resolve, reject) => {
      const req = request({ host: '127.0.0.1', port: server.port, path: '/api/events', headers: { Host: `127.0.0.1:${server.port}`, ...bearer } }, res => {
        expect(res.headers['content-type']).toContain('text/event-stream')
        let acc = ''
        res.on('data', (c: Buffer) => {
          acc += c.toString('utf8')
          if (acc.includes('event: state') && acc.endsWith('\n\n')) { req.destroy(); resolve(acc) }
        })
      })
      req.on('error', e => { if ((e as NodeJS.ErrnoException).code !== 'ECONNRESET') reject(e) })
      req.end()
    })
    const data = /data: (.*)\n/.exec(text)?.[1] ?? '{}'
    expect(JSON.parse(data).world.point).toBe('P-01')
  })
})

describe('findings', () => {
  it('returns an empty list without a store', async () => {
    const r = await call('GET', '/api/findings', { headers: bearer })
    expect(r.json()).toEqual({ findings: [] })
    expect((await call('GET', `/api/findings/${FINDING_ID}/clip`, { headers: bearer })).status).toBe(404)
  })

  describe('with a store', () => {
    const clipBytes = Buffer.from('0123456789abcdefghij')
    beforeEach(async () => {
      await server.close()
      const dir = mkdtempSync(join(tmpdir(), 'sim-evidence-'))
      writeFileSync(join(dir, 'clip.mp4'), clipBytes)
      writeFileSync(join(dir, 'thumb.jpg'), Buffer.from([0xff, 0xd8, 0xff, 0xd9]))
      store = new FakeStore(makeFinding(), { clip: join(dir, 'clip.mp4'), thumbnail: join(dir, 'thumb.jpg') })
      const feeds = new CameraFeeds(sim, { width: 64, height: 36 })
      server = await startControlServer({ config: config(), simulation: sim, feeds, log: { info() {}, warn() {}, error() {} }, findings: store })
    })

    it('lists findings and serves the thumbnail', async () => {
      const list = (await call('GET', '/api/findings', { headers: bearer })).json()
      expect(list.findings[0].id).toBe(FINDING_ID)
      const t = await call('GET', `/api/findings/${FINDING_ID}/thumbnail`, { headers: bearer })
      expect(t.status).toBe(200)
      expect(t.headers['content-type']).toBe('image/jpeg')
      expect(t.body.length).toBe(4)
    })

    it('serves the clip with Range support', async () => {
      const full = await call('GET', `/api/findings/${FINDING_ID}/clip`, { headers: bearer })
      expect(full.status).toBe(200)
      expect(full.headers['content-type']).toBe('video/mp4')
      expect(full.headers['accept-ranges']).toBe('bytes')
      expect(full.body.equals(clipBytes)).toBe(true)
      const part = await call('GET', `/api/findings/${FINDING_ID}/clip`, { headers: { ...bearer, Range: 'bytes=5-9' } })
      expect(part.status).toBe(206)
      expect(part.headers['content-range']).toBe('bytes 5-9/20')
      expect(part.body.toString()).toBe('56789')
      const tail = await call('GET', `/api/findings/${FINDING_ID}/clip`, { headers: { ...bearer, Range: 'bytes=-4' } })
      expect(tail.body.toString()).toBe('ghij')
      const open = await call('GET', `/api/findings/${FINDING_ID}/clip`, { headers: { ...bearer, Range: 'bytes=15-' } })
      expect(open.body.toString()).toBe('fghij')
      const bad = await call('GET', `/api/findings/${FINDING_ID}/clip`, { headers: { ...bearer, Range: 'bytes=50-60' } })
      expect(bad.status).toBe(416)
    })

    it('returns 404 for an unknown finding and 400 for a bad id', async () => {
      expect((await call('GET', '/api/findings/0f1c2a52-6f1e-4b8e-9f42-2f3c6a1d0a99/clip', { headers: bearer })).status).toBe(404)
      expect((await call('GET', '/api/findings/not-a-uuid/clip', { headers: bearer })).status).toBe(400)
    })
  })
})

describe('local mode without token (SIM_CONTROL_AUTH=off)', () => {
  let open: Awaited<ReturnType<typeof startControlServer>>
  let openSim: Simulation
  const req = (method: string, path: string, headers: Record<string, string> = {}, body?: unknown): Promise<{ status: number, text: string }> =>
    new Promise((resolve, reject) => {
      const payload = body === undefined ? undefined : JSON.stringify(body)
      const r = request({ host: '127.0.0.1', port: open.port, method, path, headers: { Host: `127.0.0.1:${open.port}`, ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': String(Buffer.byteLength(payload)) } : {}), ...headers } }, (res) => {
        let text = ''
        res.on('data', (chunk: Buffer) => { text += chunk.toString() })
        res.on('end', () => resolve({ status: res.statusCode ?? 0, text }))
      })
      r.on('error', reject)
      r.end(payload)
    })

  beforeEach(async () => {
    openSim = new Simulation({ scenario: p01(), seed: 1 })
    const feeds = new CameraFeeds(openSim, { width: 64, height: 36 })
    const cfg = config()
    open = await startControlServer({ config: { ...cfg, control: { ...cfg.control, auth: 'off' } }, simulation: openSim, feeds, log: { info() {}, warn() {}, error() {} } })
  })
  afterEach(async () => { await open.close() })

  it('serves the API without credentials and says so in the state', async () => {
    const state = await req('GET', '/api/state')
    expect(state.status).toBe(200)
    expect((JSON.parse(state.text) as { authRequired: boolean }).authRequired).toBe(false)
    expect((await req('POST', '/api/sim/pause', {}, {})).status).toBe(200)
  })

  it('keeps the Host allow-list and the cross-site checks', async () => {
    expect((await req('GET', '/api/state', { Host: 'evil.example:8700' })).status).toBe(421)
    expect((await req('GET', '/api/state', { 'Sec-Fetch-Site': 'cross-site' })).status).toBe(403)
    expect((await req('POST', '/api/sim/pause', { Origin: 'http://evil.example' }, {})).status).toBe(403)
    expect((await req('POST', '/api/sim/pause', { 'Content-Type': 'text/plain' }, {})).status).toBe(415)
  })
})

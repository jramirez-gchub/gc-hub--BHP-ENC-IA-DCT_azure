import { randomUUID } from 'node:crypto'
import { request } from 'node:http'
import { rmSync } from 'node:fs'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { SitePointInfo, SiteView } from '../runtime/context.ts'
import type { OperatingPoint } from '../site/point.ts'
import { makePoint, quietLog, siteConfig } from '../site/test-support.ts'
import { startControlServer } from './server.ts'
import type { ControlServer } from './server.ts'

const TOKEN = 'test-token-test-token-test-token'
const bearer = { Authorization: `Bearer ${TOKEN}` }
const authed = { ...bearer, 'Content-Type': 'application/json' }

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any
interface Reply { status: number, body: Buffer, json: () => Json }

let server: ControlServer
let points: OperatingPoint[] = []
const KNOWN = randomUUID()
const BUSY = randomUUID()
const config = siteConfig()

function call(method: string, path: string, options: { headers?: Record<string, string>, body?: unknown } = {}): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const payload = options.body === undefined ? undefined : JSON.stringify(options.body)
    const headers: Record<string, string> = { Host: `127.0.0.1:${server.port}`, ...options.headers }
    if (payload !== undefined) headers['Content-Length'] = String(Buffer.byteLength(payload))
    const req = request({ host: '127.0.0.1', port: server.port, method, path, headers }, res => {
      const chunks: Buffer[] = []
      res.on('data', (c: Buffer) => chunks.push(c))
      res.on('end', () => {
        const body = Buffer.concat(chunks)
        resolve({ status: res.statusCode ?? 0, body, json: () => JSON.parse(body.toString('utf8')) })
      })
    })
    req.on('error', reject)
    if (payload !== undefined) req.write(payload)
    req.end()
  })
}

beforeAll(async () => {
  points = [await makePoint('P-01', { config }), await makePoint('P-02', { config })]
  const infos: SitePointInfo[] = [
    ...points.map(p => ({ pointId: p.pointId, name: p.name, front: p.name, activation: 'operating' as const, world: true, edge: false })),
    { pointId: 'P-05', name: 'Frente Oeste', front: 'Plataforma 2', activation: 'not_activated', world: false, edge: true },
  ]
  const site: SiteView = {
    points: () => infos,
    context: id => points.find(p => p.pointId === id)?.ctx,
    defaultPoint: () => 'P-01',
    evidenceTruth: id => Promise.resolve(id === KNOWN ? { findingId: id, pointId: 'P-02', source: 'history' } : id === BUSY ? 'busy' : null),
  }
  server = await startControlServer(site, { config: { ...config, control: { ...config.control, port: 0 } }, log: quietLog() })
})

afterAll(async () => {
  await server.close()
  for (const p of points) await p.close()
  rmSync(config.dataDir, { recursive: true, force: true })
})

describe('control API of the site', () => {
  it('lists the points with their activation and whether a world runs', async () => {
    const r = await call('GET', '/api/points', { headers: bearer })
    expect(r.status).toBe(200)
    expect(r.json()).toEqual({
      defaultPoint: 'P-01',
      points: [
        expect.objectContaining({ pointId: 'P-01', activation: 'operating', world: true }),
        expect.objectContaining({ pointId: 'P-02', activation: 'operating', world: true }),
        expect.objectContaining({ pointId: 'P-05', activation: 'not_activated', world: false }),
      ],
    })
  })

  it('keeps the same rules: no token, no data', async () => {
    expect((await call('GET', '/api/points')).status).toBe(401)
    expect((await call('GET', `/api/truth/evidence/${KNOWN}`)).status).toBe(401)
    expect((await call('GET', '/api/state?point=P-02')).status).toBe(401)
  })

  it('selects the world with ?point=, and the first operating point without it', async () => {
    const plain = await call('GET', '/api/state', { headers: bearer })
    expect(plain.json()).toMatchObject({ pointId: 'P-01', scenario: { point: 'P-01' } })
    const second = await call('GET', '/api/state?point=P-02', { headers: bearer })
    expect(second.json()).toMatchObject({ pointId: 'P-02', scenario: { point: 'P-02' } })
    expect(second.json().world.cameras.map((c: { id: string }) => c.id)).toContain('p02-pan1')
    expect((await call('GET', '/api/state?point=P-05', { headers: bearer })).status).toBe(404)
    expect((await call('GET', '/api/state?point=P-5', { headers: bearer })).status).toBe(400)
    expect((await call('GET', '/api/state?point=P-02&x=1', { headers: bearer })).status).toBe(200)
  })

  it('acts only on the selected world, and the strict queries still accept the point', async () => {
    const p2 = points[1]!
    const person = p2.simulation.world.persons[0]!
    const before = JSON.stringify(points[0]!.simulation.world.snapshot().persons)
    const r = await call('POST', `/api/persons/${person.id}/flag?point=P-02`, { headers: authed, body: { flag: 'vest', value: false } })
    expect(r.status).toBe(200)
    expect(p2.simulation.world.persons[0]?.vest).toBe(false)
    expect(JSON.stringify(points[0]!.simulation.world.snapshot().persons)).toBe(before)
    const frame = await call('GET', '/api/cameras/p02-ptz1/frame.rgba?w=160&point=P-02', { headers: bearer })
    expect(frame.status).toBe(200)
    expect(frame.body.length).toBe(160 * 90 * 4)
    // A camera of another point is not in this world.
    expect((await call('GET', '/api/cameras/p02-ptz1/frame.rgba?w=160', { headers: bearer })).status).toBe(404)
    const scenarios = (await call('GET', '/api/scenarios?point=P-01', { headers: bearer })).json()
    expect(scenarios.scenarios.every((s: { point: string }) => s.point === 'P-01')).toBe(true)
    expect((await call('POST', '/api/scenario?point=P-02', { headers: authed, body: { id: 'p01-turno-normal' } })).status).toBe(404)
  })

  it('gives the truth of a known finding and 404 for an unknown or invalid id', async () => {
    const r = await call('GET', `/api/truth/evidence/${KNOWN}`, { headers: bearer })
    expect(r.status).toBe(200)
    expect(r.json()).toMatchObject({ findingId: KNOWN, pointId: 'P-02' })
    expect((await call('GET', `/api/truth/evidence/${randomUUID()}`, { headers: bearer })).status).toBe(404)
    expect((await call('GET', '/api/truth/evidence/not-a-uuid', { headers: bearer })).status).toBe(400)
    // The truth draws a frame: it shares the bounded render slots and answers 503 when they are full.
    expect((await call('GET', `/api/truth/evidence/${BUSY}`, { headers: bearer })).status).toBe(503)
    expect((await call('POST', `/api/truth/evidence/${KNOWN}`, { headers: authed, body: {} })).status).toBe(405)
  })
})

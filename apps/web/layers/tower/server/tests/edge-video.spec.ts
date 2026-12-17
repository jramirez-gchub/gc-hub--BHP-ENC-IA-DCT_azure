// Sim mode, Fase 6 (ADR 0019): live video through the media relay, PTZ, snapshots and zone delivery.
// A fake broker plays the edge (it verifies the signature of every command and answers), a fake relay plays
// MediaMTX. The machine endpoints (relay hook, snapshot upload) have their own authentication tests here.
import { createHash, randomUUID } from 'node:crypto'
import { rm } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import type { CommandName, VerifyResult } from '@gchub/edge-contract'
import { buildTopic, edgeSource, generateSigningKeyPair, LIVE_PATH, makeEvent, MESSAGE_TYPES, parseTopic, PUBLISH_TOKEN, verifyCommand } from '@gchub/edge-contract'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { authFor, createHandlerApp, request } from '~~/server/tests/harness'
import type { TestFetch, TestUser } from '~~/server/tests/harness'
import { testRuntimeConfig } from '~~/server/tests/runtime-config'
import type { LiveSession, MlacState, PointDetail, PtzState } from '../../shared/tower'
import type { ZonesResponse } from '../../shared/tower-config'
import type { EdgeIngestion } from '../edge/runtime'
import { videoSessionCount } from '../edge/video'
import { setTowerPersistence } from '../persistence/port'
import type { TowerStore } from '../store/store'
import { towerState } from '../utils/tower-data'
import type { FakeBroker, PublishedMessage } from './edge-helpers'
import { deliver, edgeEvent, enableSimMode, fakeBroker, startTestIngestion, stateData, TEST_UPLOAD_TOKEN } from './edge-helpers'
import { USERS } from './handlers.cases'
import { recordingPersistence } from './persistence-doubles'
import { resetTowerState, resetTowerStore, writableTowerState } from './state'

const API_DIR = fileURLToPath(new URL('../api', import.meta.url))
/** Test values only. Not secrets of any environment. */
const RELAY_SECRET = 'test-relay-hook-secret-0123456789abcdef'
const RELAY_URL = 'http://media-relay.test.invalid:8889'
const OFFER = 'v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\na=recvonly\r\n'
const ANSWER = 'v=0\r\no=- 3 4 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\nm=video 8190 UDP/TLS/RTP/SAVPF 96\r\na=sendonly\r\n'
const JPEG = Buffer.from([0xFF, 0xD8, 0xFF, 0xE0, ...Array.from({ length: 300 }, (_, i) => i % 256), 0xFF, 0xD9])
const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')
const keys = generateSigningKeyPair()

type Cmd = CommandName | 'mlac'

const RES_TYPES: Record<Cmd, string> = {
  'mlac': MESSAGE_TYPES.mlacRes,
  'ptz': MESSAGE_TYPES.ptzRes,
  'live.start': MESSAGE_TYPES.liveStartRes,
  'live.stop': MESSAGE_TYPES.liveStopRes,
  'snapshot': MESSAGE_TYPES.snapshotRes,
  'config.apply': MESSAGE_TYPES.configApplyRes,
}

type Answer = { status: 'ok' | 'rejected' | 'failed', errorCode: string | null, result: unknown } | null
type Behavior = (data: Record<string, unknown>) => Answer
const ok = (result: unknown): Answer => ({ status: 'ok', errorCode: null, result })
const MLAC_IDLE = {
  state: 'idle', stage: null, stageDone: 0, stageTotal: 0, elapsedSec: 0, points: 5, message: null,
  requirements: [{ id: 'cameras', ok: true }, { id: 'gpu_matcher', ok: true }],
}
const DEFAULTS: Record<Cmd, Behavior> = {
  'mlac': () => ok(MLAC_IDLE),
  'ptz': () => ok({ position: { pan: -146, tilt: -9, zoom: 12 } }),
  'live.start': data => ok({ sessionId: data.sessionId }),
  'live.stop': data => ok({ sessionId: data.sessionId }),
  'snapshot': () => ok({ thumbnail: { sha256: sha(JPEG), bytes: JPEG.byteLength }, capturedAt: new Date().toISOString(), anonymized: true }),
  'config.apply': () => null,
}

let fetch: TestFetch
let ds: TowerStore
let broker: FakeBroker
let ingestion: EdgeIngestion
let evidenceDir: string
let behavior: Partial<Record<Cmd, Behavior>>
let verdicts: VerifyResult[]
let resSeq = 1000
const relay = { calls: [] as { method: string, url: string, auth: string }[], ready: true, down: false, redirect: false }

beforeAll(async () => {
  vi.spyOn(console, 'info').mockImplementation(() => undefined)
  evidenceDir = await enableSimMode()
  Object.assign(testRuntimeConfig.tower.edge, { relayWhepUrl: RELAY_URL, relayHookSecret: RELAY_SECRET, liveSessionSeconds: 300 })
  fetch = (await createHandlerApp(API_DIR)).fetch
  ds = await resetTowerStore(null)
  broker = fakeBroker()
  broker.onPublish = message => fakeEdge(message)
  ingestion = await startTestIngestion(broker, {
    signingKeyPem: keys.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    relayFetch: async (url, init) => {
      const method = init.method ?? 'GET'
      relay.calls.push({ method, url, auth: new Headers(init.headers).get('authorization') ?? '' })
      if (relay.down) throw new TypeError('fetch failed')
      if (relay.redirect) return new Response(null, { status: 307, headers: { location: 'http://attacker.test.invalid/steal' } })
      if (method === 'DELETE') return new Response(null, { status: 200 })
      if (!relay.ready) return new Response('no stream is available on path', { status: 404 })
      const id = /\/live\/([0-9a-f-]{36})\/whep$/.exec(new URL(url).pathname)?.[1]
      return new Response(ANSWER, { status: 201, headers: { 'content-type': 'application/sdp', 'location': `/live/${id}/whep/${randomUUID()}` } })
    },
  })
})

afterAll(async () => {
  await ingestion.stop()
  await rm(evidenceDir, { recursive: true, force: true })
})

beforeEach(async () => {
  resetTowerState()
  ds = await resetTowerStore(null)
  behavior = {}
  verdicts = []
  broker.published.length = 0
  broker.online = true
  Object.assign(relay, { calls: [], ready: true, down: false, redirect: false })
  testRuntimeConfig.tower.edge.liveSessionSeconds = 300
  // P-01 reports from the edge, with its 4 cameras online.
  await deliver(ingestion, broker, 'state', edgeEvent('state', stateData()))
})

afterEach(() => {
  vi.useRealTimers()
  testRuntimeConfig.tower.edge.enabled = true
  testRuntimeConfig.tower.edge.relayHookSecret = RELAY_SECRET
})

/** The fake edge: verifies the command like the real edge does, then answers (or stays silent). */
function fakeEdge(message: PublishedMessage): void {
  const topic = parseTopic(message.topic)
  if (topic?.kind !== 'cmd_req' || !topic.command) return
  const name = topic.command as Cmd
  const event = JSON.parse(message.payload) as { id: string, time: string, data: Record<string, unknown> & { expiresAt: string, jti: string } }
  verdicts.push(verifyCommand(event, message.options.userProperties?.jws ?? '', keys.publicKey, { now: Date.now() }))
  const answer = (behavior[name] ?? DEFAULTS[name])(event.data)
  if (!answer) return
  const response = makeEvent({ type: RES_TYPES[name], source: edgeSource(topic.pointId), seq: ++resSeq, data: { requestId: event.id, completedAt: new Date().toISOString(), ...answer } })
  broker.handlers().onMessage(buildTopic(topic.pointId, 'cmd_res', name), Buffer.from(JSON.stringify(response)))
}

const commands = (name: Cmd) => broker.published
  .filter(m => parseTopic(m.topic)?.kind === 'cmd_req' && parseTopic(m.topic)?.command === name)
  .map(m => ({ ...m, event: JSON.parse(m.payload) as { id: string, data: Record<string, unknown> } }))

/** Runs a request while fake timers move, until it ends. */
/** True when the ring has at least one "denied" entry of `action` and never two in the same minute. */
function deniedMinutes(action: string): boolean {
  const minutes = towerState().audit.filter(e => e.action === action && e.result === 'denied').map(e => e.at.slice(0, 16))
  return minutes.length > 0 && new Set(minutes).size === minutes.length
}

async function withClock<T>(work: Promise<T>, stepMs = 500, maxSteps = 120): Promise<T> {
  let done = false
  void work.finally(() => { done = true }).catch(() => undefined)
  for (let i = 0; i < maxSteps && !done; i++) await vi.advanceTimersByTimeAsync(stepMs)
  return work
}

async function openLive(as: TestUser = USERS.analyst, cameraId = 'P-01-PTZ-1') {
  const res = await request(fetch, { as, method: 'POST', path: `/api/tower/cameras/${cameraId}/live-session` })
  return { res, session: res.json as LiveSession }
}

async function whep(as: TestUser | null, cameraId: string, sessionId: string, body = OFFER, contentType = 'application/sdp') {
  const url = new URL(`/api/tower/cameras/${cameraId}/live/whep`, testRuntimeConfig.public.appOrigin)
  url.searchParams.set('session', sessionId)
  const res = await fetch(new Request(url, { method: 'POST', headers: { 'content-type': contentType, 'content-length': String(Buffer.byteLength(body)) }, body }), as ? { auth: authFor(as) } : {})
  return { status: res.status, type: res.headers.get('content-type') ?? '', text: await res.text() }
}

async function hook(body: Record<string, unknown>, credential: string | null = `mediamtx:${RELAY_SECRET}`) {
  const headers = new Headers({ 'content-type': 'application/json' })
  if (credential !== null) headers.set('authorization', `Basic ${Buffer.from(credential).toString('base64')}`)
  const res = await fetch(new Request(new URL('/api/edge/v1/relay/auth', testRuntimeConfig.public.appOrigin), { method: 'POST', headers, body: JSON.stringify(body) }))
  return { status: res.status, json: res.status === 200 ? await res.json() as { expireAt: string } : null }
}

const hookBody = (overrides: Record<string, unknown>) => ({ user: '', password: '', token: '', ip: '172.18.0.5', action: 'publish', path: 'live/x', protocol: 'rtsp', id: randomUUID(), query: '', ...overrides })

describe('live session in sim mode', () => {
  it('sends a signed live.start with the user, the relay path and a token, and answers a WebRTC session', async () => {
    const { res, session } = await openLive()
    expect(res.status).toBe(200)
    expect(session).toMatchObject({ transport: 'webrtc', streamUrl: `/api/tower/cameras/P-01-PTZ-1/live/whep?session=${session.sessionId}` })
    const [start] = commands('live.start')
    expect(verdicts).toEqual([{ ok: true, jti: start!.event.data.jti }])
    expect(start!.options).toMatchObject({ qos: 1, retain: false, messageExpirySeconds: 10, responseTopic: 'gchub/v2/P-01/cmd/live.start/res' })
    expect(start!.event.data).toMatchObject({
      cameraId: 'P-01-PTZ-1',
      sessionId: session.sessionId,
      publishPath: `live/${session.sessionId}`,
      issuedBy: { sub: USERS.analyst.sub, name: USERS.analyst.name },
      sessionExpiresAt: session.expiresAt,
    })
    expect(start!.event.data.publishPath).toMatch(LIVE_PATH)
    expect(start!.event.data.publishToken).toMatch(PUBLISH_TOKEN)
    // Short expiry of the command itself.
    expect(Date.parse(start!.event.data.expiresAt as string) - Date.now()).toBeLessThanOrEqual(30_000)
    expect(towerState().audit.find(e => e.action === 'live_session_start')?.user.sub).toBe(USERS.analyst.sub)
    // The response never carries the token.
    expect(res.text).not.toContain(start!.event.data.publishToken as string)
  })

  it('answers 409 with the reason when the camera has no video or the point has no link', async () => {
    await deliver(ingestion, broker, 'state', edgeEvent('state', stateData([{ cameraId: 'P-01-PTZ-1', online: false }, { cameraId: 'P-01-PAN-1', online: true }])))
    const camera = await openLive()
    expect(camera.res.status).toBe(409)
    expect(camera.res.json).toMatchObject({ data: { reason: 'Cámara sin video' } })
    await deliver(ingestion, broker, 'state', edgeEvent('state', { online: false, reason: 'connection_lost' }, { seq: 0 }))
    const point = await openLive(USERS.analyst, 'P-01-PAN-1')
    expect(point.res.status).toBe(409)
    expect(point.res.json).toMatchObject({ data: { reason: 'El punto no tiene enlace' } })
    expect(commands('live.start')).toHaveLength(0)
  })

  it('maps the answers of the edge: 409 camera offline, 502 refused signature (security log), 504 no answer, 503 no broker', async () => {
    behavior['live.start'] = () => ({ status: 'rejected', errorCode: 'camera_offline', result: null })
    expect((await openLive()).res.status).toBe(409)
    const log = vi.mocked(console.info)
    log.mockClear()
    behavior['live.start'] = () => ({ status: 'rejected', errorCode: 'bad_signature', result: null })
    expect((await openLive()).res.status).toBe(502)
    expect(log.mock.calls.map(c => String(c[0])).some(line => line.includes('"type":"security"') && line.includes('edge_command_refused'))).toBe(true)
    behavior['live.start'] = () => null
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    expect((await withClock(openLive())).res.status).toBe(504)
    vi.useRealTimers()
    broker.online = false
    expect((await openLive()).res.status).toBe(503)
    // A failed start leaves no session and writes a "denied" audit entry: one per user, action and minute in the ring
    // (real clock: the 4 refusals can cross a minute).
    expect(videoSessionCount()).toBe(0)
    expect(towerState().liveSessions.size).toBe(0)
    expect(deniedMinutes('live_session_end')).toBe(true)
  })
})

describe('replayed commands', () => {
  it('logs a security event when the edge refuses a command that nobody waits for (a replay)', async () => {
    const log = vi.mocked(console.info)
    log.mockClear()
    const response = makeEvent({ type: MESSAGE_TYPES.ptzRes, source: edgeSource('P-01'), seq: ++resSeq, data: { requestId: randomUUID(), status: 'rejected', errorCode: 'replayed', completedAt: new Date().toISOString(), result: null } })
    broker.handlers().onMessage(buildTopic('P-01', 'cmd_res', 'ptz'), Buffer.from(JSON.stringify(response)))
    await ingestion.idle()
    const line = log.mock.calls.map(c => String(c[0])).find(l => l.includes('edge_command_refused'))
    expect(line).toContain('"type":"security"')
    expect(line).toContain('"errorCode":"replayed"')
  })
})

describe('WHEP endpoint', () => {
  it('forwards the offer to the relay of the configuration with the read token and returns the answer', async () => {
    const { session } = await openLive()
    const res = await whep(USERS.analyst, 'P-01-PTZ-1', session.sessionId)
    expect(res).toMatchObject({ status: 201, type: 'application/sdp', text: ANSWER })
    expect(relay.calls).toEqual([{ method: 'POST', url: `${RELAY_URL}/live/${session.sessionId}/whep`, auth: expect.stringMatching(/^Bearer [\w-]{43}$/) }])
    // The read token is not the publish token of the edge.
    expect(relay.calls[0]!.auth).not.toContain(commands('live.start')[0]!.event.data.publishToken as string)
    // One reader per session.
    expect((await whep(USERS.analyst, 'P-01-PTZ-1', session.sessionId)).status).toBe(409)
  })

  it('accepts only one of two concurrent offers of the same session', async () => {
    const { session } = await openLive()
    const both = await Promise.all([whep(USERS.analyst, 'P-01-PTZ-1', session.sessionId), whep(USERS.analyst, 'P-01-PTZ-1', session.sessionId)])
    expect(both.map(r => r.status).sort()).toEqual([201, 409])
    expect(relay.calls.filter(c => c.method === 'POST')).toHaveLength(1)
  })

  it('counts the bytes while it reads the offer: a body longer than its Content-Length stops at the SDP limit (413)', async () => {
    const { session } = await openLive()
    const url = new URL(`/api/tower/cameras/P-01-PTZ-1/live/whep`, testRuntimeConfig.public.appOrigin)
    url.searchParams.set('session', session.sessionId)
    const body = `${OFFER}${'a=x\r\n'.repeat(10_000)}`
    const res = await fetch(new Request(url, { method: 'POST', headers: { 'content-type': 'application/sdp', 'content-length': '100' }, body }), { auth: authFor(USERS.analyst) })
    expect(res.status).toBe(413)
    expect(relay.calls).toHaveLength(0)
  })

  it('needs a numeric Content-Length (no chunked body)', async () => {
    const { session } = await openLive()
    const url = new URL(`/api/tower/cameras/P-01-PTZ-1/live/whep`, testRuntimeConfig.public.appOrigin)
    url.searchParams.set('session', session.sessionId)
    const stream = new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode(OFFER)); c.close() } })
    const res = await fetch(new Request(url, { method: 'POST', headers: { 'content-type': 'application/sdp' }, body: stream, duplex: 'half' } as RequestInit), { auth: authFor(USERS.analyst) })
    expect(res.status).toBe(411)
  })

  it('answers 401 without a session, 404 for the session of another user or camera, 415 and 400 for a bad body', async () => {
    const { session } = await openLive()
    expect((await whep(null, 'P-01-PTZ-1', session.sessionId)).status).toBe(401)
    expect((await whep(USERS.admin, 'P-01-PTZ-1', session.sessionId)).status).toBe(404)
    expect((await whep(USERS.analyst, 'P-01-PTZ-2', session.sessionId)).status).toBe(404)
    expect((await whep(USERS.analyst, 'P-01-PTZ-1', randomUUID())).status).toBe(404)
    expect((await whep(USERS.analyst, 'P-01-PTZ-1', session.sessionId, OFFER, 'application/json')).status).toBe(415)
    expect((await whep(USERS.analyst, 'P-01-PTZ-1', session.sessionId, '<script>')).status).toBe(400)
    expect((await whep(USERS.analyst, 'P-01-PTZ-1', session.sessionId, `${OFFER}a=x:${'\u0000'}\r\n`)).status).toBe(400)
    expect((await whep(USERS.viewer, 'P-01-PTZ-1', session.sessionId)).status).toBe(403)
    expect(relay.calls).toHaveLength(0)
  })

  it('never follows a redirect of the relay with the read token: 502 and one call only', async () => {
    const { session } = await openLive()
    relay.redirect = true
    expect((await whep(USERS.analyst, 'P-01-PTZ-1', session.sessionId)).status).toBe(502)
    expect(relay.calls.map(c => new URL(c.url).host)).toEqual(['media-relay.test.invalid:8889'])
  })

  it('waits for the publisher of the edge, then answers 504; 502 when the relay is down', async () => {
    const { session } = await openLive()
    relay.ready = false
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    expect((await withClock(whep(USERS.analyst, 'P-01-PTZ-1', session.sessionId), 250)).status).toBe(504)
    vi.useRealTimers()
    expect(relay.calls.length).toBeGreaterThan(5)
    relay.down = true
    expect((await whep(USERS.analyst, 'P-01-PTZ-1', session.sessionId)).status).toBe(502)
  })
})

describe('end of a live session', () => {
  it('on close: deletes the relay reader, sends a signed live.stop with the user and the hook denies the path', async () => {
    const { session } = await openLive()
    const token = commands('live.start')[0]!.event.data.publishToken as string
    expect((await hook(hookBody({ user: 'P-01', password: token, path: `live/${session.sessionId}` }))).status).toBe(200)
    await whep(USERS.analyst, 'P-01-PTZ-1', session.sessionId)
    const res = await request(fetch, { as: USERS.analyst, method: 'DELETE', path: '/api/tower/cameras/P-01-PTZ-1/live-session' })
    expect(res.status).toBe(204)
    expect(relay.calls.at(-1)).toMatchObject({ method: 'DELETE', url: expect.stringMatching(new RegExp(`^${RELAY_URL}/live/${session.sessionId}/whep/[0-9a-f-]{36}$`)) })
    const [stop] = commands('live.stop')
    expect(stop!.event.data).toMatchObject({ cameraId: 'P-01-PTZ-1', sessionId: session.sessionId, issuedBy: { sub: USERS.analyst.sub } })
    expect(verdicts.every(v => v.ok)).toBe(true)
    expect((await hook(hookBody({ user: 'P-01', password: token, path: `live/${session.sessionId}` }))).status).toBe(403)
    expect((await whep(USERS.analyst, 'P-01-PTZ-1', session.sessionId)).status).toBe(404)
    expect(towerState().audit.filter(e => e.action === 'live_session_end').map(e => [e.user.sub, e.result])).toEqual([[USERS.analyst.sub, 'ok']])
  })

  it('a close without a session of the caller is idempotent (204), keeps the session of another user and writes no audit (D-TC-01)', async () => {
    const { session } = await openLive()
    // The admin has no session on this camera: the session of the analyst stays.
    expect((await request(fetch, { as: USERS.admin, method: 'DELETE', path: '/api/tower/cameras/P-01-PTZ-1/live-session' })).status).toBe(204)
    // The analyst has no session on another camera.
    expect((await request(fetch, { as: USERS.analyst, method: 'DELETE', path: '/api/tower/cameras/P-01-PTZ-2/live-session' })).status).toBe(204)
    expect(commands('live.stop')).toHaveLength(0)
    expect(towerState().liveSessions.has(session.sessionId)).toBe(true)
    expect(towerState().audit.some(e => e.action === 'live_session_end')).toBe(false)
  })

  it('a new session of the same user and camera replaces the old one and stops it on the edge', async () => {
    const first = await openLive()
    const second = await openLive()
    expect(second.res.status).toBe(200)
    await vi.waitFor(() => expect(commands('live.stop').map(c => c.event.data.sessionId)).toEqual([first.session.sessionId]))
    expect((await whep(USERS.analyst, 'P-01-PTZ-1', first.session.sessionId)).status).toBe(404)
  })

  it('expires by itself: the session, the WHEP endpoint and the hook end, and live.stop goes to the edge', async () => {
    testRuntimeConfig.tower.edge.liveSessionSeconds = 20
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const { session } = await withClock(openLive())
    expect(Date.parse(session.expiresAt) - Date.now()).toBeLessThanOrEqual(20_000)
    const token = commands('live.start')[0]!.event.data.publishToken as string
    const allowed = await hook(hookBody({ user: 'P-01', password: token, path: `live/${session.sessionId}` }))
    expect(allowed.json?.expireAt).toBe(session.expiresAt)
    await vi.advanceTimersByTimeAsync(21_000)
    await withClock(vi.waitFor(() => expect(commands('live.stop')).toHaveLength(1)))
    vi.useRealTimers()
    expect(towerState().liveSessions.size).toBe(0)
    expect(videoSessionCount()).toBe(0)
    expect((await whep(USERS.analyst, 'P-01-PTZ-1', session.sessionId)).status).toBe(404)
    expect((await hook(hookBody({ user: 'P-01', password: token, path: `live/${session.sessionId}` }))).status).toBe(403)
  })
})

describe('POST /api/edge/v1/relay/auth (machine endpoint of the relay)', () => {
  it('answers 401 without the relay credential or with a wrong one, also with a user session, and 404 when off', async () => {
    expect((await hook(hookBody({}), null)).status).toBe(401)
    expect((await hook(hookBody({}), `mediamtx:${RELAY_SECRET}x`)).status).toBe(401)
    expect((await hook(hookBody({}), `other:${RELAY_SECRET}`)).status).toBe(401)
    expect((await hook(hookBody({}), 'mediamtx')).status).toBe(401)
    const withSession = await fetch(new Request(new URL('/api/edge/v1/relay/auth', testRuntimeConfig.public.appOrigin), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(hookBody({})) }), { auth: authFor(USERS.admin) })
    expect(withSession.status).toBe(401)
    testRuntimeConfig.tower.edge.relayHookSecret = ''
    expect((await hook(hookBody({}))).status).toBe(404)
    testRuntimeConfig.tower.edge.relayHookSecret = RELAY_SECRET
    testRuntimeConfig.tower.edge.enabled = false
    expect((await hook(hookBody({}))).status).toBe(404)
  })

  it('reads the body with a byte counter: 413 over 16 KiB, 400 for a body that is not JSON', async () => {
    const big = await hook(hookBody({ userAgent: 'x'.repeat(20_000) }))
    expect(big.status).toBe(413)
    const headers = new Headers({ 'content-type': 'application/json', 'authorization': `Basic ${Buffer.from(`mediamtx:${RELAY_SECRET}`).toString('base64')}` })
    const notJson = await fetch(new Request(new URL('/api/edge/v1/relay/auth', testRuntimeConfig.public.appOrigin), { method: 'POST', headers, body: '{not json' }))
    expect(notJson.status).toBe(400)
    // A generic message: no Zod issue and no value of the body in the answer.
    expect(await notJson.text()).not.toContain('not json')
  })

  it('allows only the edge of the point with the session token to publish, and only the app read token to read', async () => {
    const { session } = await openLive()
    const path = `live/${session.sessionId}`
    const token = commands('live.start')[0]!.event.data.publishToken as string
    const publisher = randomUUID()
    // RTSP clients try without a credential first: 401 asks for one.
    expect((await hook(hookBody({ path }))).status).toBe(401)
    expect((await hook(hookBody({ user: 'P-01', password: `${token}x`, path }))).status).toBe(403)
    expect((await hook(hookBody({ user: 'P-02', password: token, path }))).status).toBe(403)
    expect((await hook(hookBody({ user: 'P-01', password: token, path, protocol: 'webrtc' }))).status).toBe(403)
    expect((await hook(hookBody({ user: 'P-01', password: token, path: `live/${randomUUID()}` }))).status).toBe(403)
    const allowed = await hook(hookBody({ user: 'P-01', password: token, path, id: publisher }))
    expect(allowed).toEqual({ status: 200, json: { expireAt: session.expiresAt } })
    // The same publisher may ask again. Another one may not use the token.
    expect((await hook(hookBody({ user: 'P-01', password: token, path, id: publisher }))).status).toBe(200)
    expect((await hook(hookBody({ user: 'P-01', password: token, path, id: randomUUID() }))).status).toBe(403)
    // Read: only with the read token of the app, only over WebRTC.
    await whep(USERS.analyst, 'P-01-PTZ-1', session.sessionId)
    const readToken = relay.calls[0]!.auth.replace('Bearer ', '')
    expect((await hook(hookBody({ action: 'read', protocol: 'webrtc', token: readToken, path }))).status).toBe(200)
    expect((await hook(hookBody({ action: 'read', protocol: 'webrtc', token, path }))).status).toBe(403)
    expect((await hook(hookBody({ action: 'read', protocol: 'rtsp', token: readToken, path }))).status).toBe(403)
    expect((await hook(hookBody({ action: 'read', protocol: 'webrtc', user: 'viewer', password: readToken, path }))).status).toBe(403)
    for (const action of ['api', 'metrics', 'pprof', 'playback']) {
      expect((await hook(hookBody({ action, user: 'P-01', password: token, token: readToken, path }))).status, action).toBe(403)
    }
    // Every decision is logged by its name, never with a credential.
    const lines = vi.mocked(console.info).mock.calls.map(c => String(c[0]))
    expect(lines.some(l => l.includes('"action":"relay_access_allowed"') && l.includes('"relayAction":"publish"'))).toBe(true)
    expect(lines.some(l => l.includes('"type":"security"') && l.includes('"action":"relay_access_denied"'))).toBe(true)
    expect(lines.some(l => l.includes(token) || l.includes(readToken))).toBe(false)
  })

  it('answers 400 to a body with an unknown field or a bad type, without any decision', async () => {
    expect((await hook({ ...hookBody({}), extra: 1 })).status).toBe(400)
    expect((await hook({ ...hookBody({}), action: 'delete' })).status).toBe(400)
    expect((await hook({ ...hookBody({}), user: 'u'.repeat(300) })).status).toBe(400)
  })
})

describe('snapshots', () => {
  async function upload(requestId: string, body: Buffer = JPEG, init: { token?: string | null, sha256?: string, pointId?: string, contentType?: string } = {}) {
    const headers = new Headers({
      'content-type': init.contentType ?? 'image/jpeg',
      'content-length': String(body.byteLength),
      'x-content-sha256': init.sha256 ?? sha(body),
      'x-point-id': init.pointId ?? 'P-01',
    })
    if (init.token !== null) headers.set('authorization', `Bearer ${init.token ?? TEST_UPLOAD_TOKEN}`)
    const res = await fetch(new Request(new URL(`/api/edge/v1/snapshots/${requestId}`, testRuntimeConfig.public.appOrigin), { method: 'PUT', headers, body: new Uint8Array(body) }))
    return res.status
  }

  it('sends a signed snapshot command per online camera and stores the JPEG that matches the response', async () => {
    await ingestion.snapshotTick()
    const sent = commands('snapshot')
    expect(sent.map(c => c.event.data.cameraId).sort()).toEqual(['P-01-PAN-1', 'P-01-PAN-2', 'P-01-PTZ-1', 'P-01-PTZ-2', 'P-01-PTZ-3'])
    expect(verdicts.every(v => v.ok)).toBe(true)
    expect(sent[0]!.event.data.issuedBy).toEqual({ sub: 'system:snapshot', name: 'Snapshot periódico' })
    const top = sent.find(c => c.event.data.cameraId === 'P-01-PAN-1')!
    expect(await upload(top.event.id)).toBe(201)
    // One upload per response.
    expect(await upload(top.event.id)).toBe(404)
    const image = await request(fetch, { as: USERS.viewer, path: '/api/tower/cameras/P-01-PAN-1/snapshot' })
    expect(image.headers.get('content-type')).toBe('image/jpeg')
    expect(image.headers.get('cache-control')).toBe('private, no-store')
    // A camera without a snapshot yet: 404, and the UI shows "Sin imagen".
    expect((await request(fetch, { as: USERS.viewer, path: '/api/tower/cameras/P-01-PTZ-1/snapshot' })).status).toBe(404)
    // Out of the point scope: 404, as before.
    const scoped: TestUser = { sub: 'u-test-p03-snap', name: 'Usuario de prueba P-03', roles: ['viewer'] }
    writableTowerState().scopes.set(scoped.sub, ['P-03'])
    expect((await request(fetch, { as: scoped, path: '/api/tower/cameras/P-01-PAN-1/snapshot' })).status).toBe(404)
    const detail = (await request(fetch, { as: USERS.viewer, path: '/api/tower/points/P-01' })).json as PointDetail
    expect(detail.cameras.find(c => c.id === 'P-01-PAN-1')!.snapshot?.url).toBe('/api/tower/cameras/P-01-PAN-1/snapshot')
    expect(detail.cameras.find(c => c.id === 'P-01-PTZ-1')!.snapshot).toBeNull()
    expect((await request(fetch, { as: USERS.viewer, path: '/api/tower/points' })).json).toMatchObject({ items: expect.arrayContaining([expect.objectContaining({ id: 'P-01', lastSnapshot: expect.objectContaining({ cameraId: 'P-01-PAN-1', stale: false }) })]) })
  })

  it('sends no command for an offline camera or a point without link', async () => {
    await deliver(ingestion, broker, 'state', edgeEvent('state', stateData([{ cameraId: 'P-01-PAN-1', online: false }, { cameraId: 'P-01-PAN-2', online: false }, { cameraId: 'P-01-PTZ-1', online: true }, { cameraId: 'P-01-PTZ-2', online: false }, { cameraId: 'P-01-PTZ-3', online: false }])))
    await ingestion.snapshotTick()
    expect(commands('snapshot').map(c => c.event.data.cameraId)).toEqual(['P-01-PTZ-1'])
    await deliver(ingestion, broker, 'state', edgeEvent('state', { online: false, reason: 'connection_lost' }, { seq: 0 }))
    await ingestion.snapshotTick()
    expect(commands('snapshot')).toHaveLength(1)
  })

  it('gives the expectation back when the commit fails: the retry of the edge is stored (not 404)', async () => {
    await ingestion.snapshotTick()
    const panoramic = commands('snapshot').find(c => c.event.data.cameraId === 'P-01-PAN-1')!
    const persistence = recordingPersistence()
    setTowerPersistence(persistence)
    persistence.fail = true
    expect(await upload(panoramic.event.id)).toBe(503)
    expect(ds.snapshots.has('P-01-PAN-1')).toBe(false)
    persistence.fail = false
    expect(await upload(panoramic.event.id)).toBe(201)
    expect(ds.snapshots.has('P-01-PAN-1')).toBe(true)
    expect(persistence.changes().filter(c => c.kind === 'snapshot.stored')).toHaveLength(1)
    // Stored once: a third upload of the same response gets 404 again.
    expect(await upload(panoramic.event.id)).toBe(404)
  })

  it('answers 401 without the upload token, 404 for an unknown request or point, 422 for another file, 400 and 415', async () => {
    await ingestion.snapshotTick()
    const id = commands('snapshot')[0]!.event.id
    expect(await upload(id, JPEG, { token: null })).toBe(401)
    expect(await upload(id, JPEG, { token: 'wrong-token-0123456789abcdef0123456789' })).toBe(401)
    expect(await upload(randomUUID())).toBe(404)
    expect(await upload(id, JPEG, { pointId: 'P-02' })).toBe(404)
    expect(await upload('not-a-uuid')).toBe(400)
    expect(await upload(id, JPEG, { contentType: 'video/mp4' })).toBe(415)
    expect(await upload(id, JPEG, { contentType: 'image/png' })).toBe(400)
    const other = Buffer.from(JPEG)
    other[10] = 7
    expect(await upload(id, other)).toBe(422)
    expect((await request(fetch, { as: USERS.viewer, path: '/api/tower/cameras/P-01-PTZ-1/snapshot' })).status).toBe(404)
  })
})

describe('PTZ in sim mode', () => {
  const lock = '/api/tower/cameras/P-01-PTZ-1/ptz/lock'
  const command = (body: unknown, as: TestUser = USERS.analyst) => request(fetch, { as, method: 'POST', path: '/api/tower/cameras/P-01-PTZ-1/ptz/command', body })

  it('sends a signed ptz command and shows the position the edge read back', async () => {
    // Taking the control reads the real position: a move of 0°.
    behavior.ptz = () => ok({ position: { pan: 170.04, tilt: -12.26, zoom: 3 } })
    const locked = await request(fetch, { as: USERS.analyst, method: 'POST', path: lock })
    expect(locked.status).toBe(200)
    expect((locked.json as PtzState).position).toEqual({ panDeg: 170, tiltDeg: -12.3, zoom: 3 })
    behavior.ptz = DEFAULTS.ptz
    const res = await command({ action: 'move', panDelta: 10, tiltDelta: 0 })
    expect(res.status).toBe(200)
    expect((res.json as PtzState).position).toEqual({ panDeg: 214, tiltDeg: -9, zoom: 12 })
    const [read, sent] = commands('ptz')
    expect(read!.event.data).toMatchObject({ action: 'move', panDelta: 0, tiltDelta: 0 })
    expect(sent!.event.data).toMatchObject({ cameraId: 'P-01-PTZ-1', action: 'move', panDelta: 10, tiltDelta: 0, issuedBy: { sub: USERS.analyst.sub, name: USERS.analyst.name } })
    expect(verdicts).toEqual([{ ok: true, jti: read!.event.data.jti }, { ok: true, jti: sent!.event.data.jti }])
    expect(towerState().audit.find(e => e.action === 'ptz_move')?.result).toBe('ok')
    // The point detail shows the same position.
    const detail = (await request(fetch, { as: USERS.analyst, path: '/api/tower/points/P-01' })).json as PointDetail
    expect(detail.cameras.find(c => c.id === 'P-01-PTZ-1')?.ptz?.position).toEqual({ panDeg: 214, tiltDeg: -9, zoom: 12 })
  })

  it('refuses the lock of a camera without video or of a point without link (409), and takes no lock', async () => {
    await deliver(ingestion, broker, 'state', edgeEvent('state', stateData([{ cameraId: 'P-01-PTZ-1', online: false }])))
    const offlineCamera = await request(fetch, { as: USERS.analyst, method: 'POST', path: lock })
    expect(offlineCamera.status).toBe(409)
    expect(JSON.stringify(offlineCamera.json)).toContain('Cámara sin video')
    await deliver(ingestion, broker, 'state', edgeEvent('state', { online: false, reason: 'connection_lost' }, { seq: 0 }))
    expect((await request(fetch, { as: USERS.analyst, method: 'POST', path: lock })).status).toBe(409)
    expect(towerState().ptzLocks.size).toBe(0)
    // Two refused locks: one "denied" entry per minute in the ring (each one has its log line).
    expect(towerState().audit.filter(e => e.action === 'ptz_lock').every(e => e.result === 'denied')).toBe(true)
    expect(deniedMinutes('ptz_lock')).toBe(true)
    expect(commands('ptz')).toHaveLength(0)
  })

  it('answers 409 to a PTZ lock or command on a panoramic camera and sends nothing to the edge', async () => {
    const pan = '/api/tower/cameras/P-01-PAN-1/ptz'
    const locked = await request(fetch, { as: USERS.analyst, method: 'POST', path: `${pan}/lock` })
    expect(locked.status).toBe(409)
    expect(locked.json).toEqual({ statusCode: 409, statusMessage: 'Action not available', stack: [], data: { reason: 'Esta cámara no tiene control PTZ.' } })
    const moved = await request(fetch, { as: USERS.analyst, method: 'POST', path: `${pan}/command`, body: { action: 'move', panDelta: 10, tiltDelta: 0 } })
    expect(moved.status).toBe(409)
    expect((await request(fetch, { as: USERS.analyst, method: 'DELETE', path: `${pan}/lock` })).status).toBe(409)
    expect(towerState().ptzLocks.size).toBe(0)
    expect(commands('ptz')).toHaveLength(0)
    // Live video and snapshot stay allowed for a panoramic camera.
    expect((await openLive(USERS.analyst, 'P-01-PAN-1')).res.status).toBe(200)
  })

  it('keeps the lock rules: 409 without control, 423 for another user, and no command goes out', async () => {
    expect((await command({ action: 'home' })).status).toBe(409)
    await request(fetch, { as: USERS.analyst, method: 'POST', path: lock })
    expect((await command({ action: 'home' }, USERS.admin)).status).toBe(423)
    // Only the position read of the lock went out.
    expect(commands('ptz')).toHaveLength(1)
  })

  it('maps the edge errors and audits the refused move: 409, 502 for a replay, 504 without answer', async () => {
    await request(fetch, { as: USERS.analyst, method: 'POST', path: lock })
    behavior.ptz = () => ({ status: 'rejected', errorCode: 'camera_offline', result: null })
    expect((await command({ action: 'zoom', zoomDelta: 1 })).status).toBe(409)
    behavior.ptz = () => ({ status: 'rejected', errorCode: 'replayed', result: null })
    expect((await command({ action: 'zoom', zoomDelta: 1 })).status).toBe(502)
    behavior.ptz = () => ({ status: 'rejected', errorCode: 'unsupported', result: null })
    const preset = await command({ action: 'preset', presetId: 1 })
    expect(preset.status).toBe(409)
    behavior.ptz = () => null
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    expect((await withClock(command({ action: 'home' }))).status).toBe(504)
    vi.useRealTimers()
    // One "denied" entry per action and minute: zoom (twice), preset and home.
    expect(new Set(towerState().audit.filter(e => e.action.startsWith('ptz_') && e.result === 'denied').map(e => e.action))).toEqual(new Set(['ptz_home', 'ptz_preset', 'ptz_zoom']))
    for (const action of ['ptz_home', 'ptz_preset', 'ptz_zoom']) expect(deniedMinutes(action)).toBe(true)
  })

  it('sends the camera home when the user releases the control', async () => {
    await request(fetch, { as: USERS.analyst, method: 'POST', path: lock })
    await command({ action: 'move', panDelta: 20 })
    behavior.ptz = data => ok({ position: data.action === 'home' ? { pan: -146, tilt: -9, zoom: 12 } : { pan: 0, tilt: 0, zoom: 1 } })
    const res = await request(fetch, { as: USERS.analyst, method: 'DELETE', path: lock })
    expect(res.status).toBe(200)
    expect(commands('ptz').map(c => c.event.data.action)).toEqual(['move', 'move', 'home'])
    expect((res.json as PtzState)).toMatchObject({ lockedBy: null, position: { panDeg: 214 } })
  })
})

describe('calibration (MLAC) on a live edge', () => {
  const path = '/api/tower/cameras/P-01-PTZ-1/mlac'
  const read = () => request(fetch, { as: USERS.admin, path })
  const act = (action: 'start' | 'cancel', cameraId = 'P-01-PTZ-1') => request(fetch, { as: USERS.admin, method: 'POST', path: `/api/tower/cameras/${cameraId}/mlac`, body: { action } })

  it('answers the state of the edge (200) and serves concurrent and repeated reads with one command', async () => {
    const [first, second] = await Promise.all([read(), read()])
    expect([first.status, second.status]).toEqual([200, 200])
    expect(first.json as MlacState).toMatchObject({ state: 'idle', points: 5 })
    expect((await read()).status).toBe(200)
    expect(commands('mlac')).toHaveLength(1)
  })

  it('starts (200) after a fresh read of the requirements, and audits it', async () => {
    await read()
    broker.published.length = 0
    expect((await act('start')).status).toBe(200)
    // The cached state does not count for a start.
    expect(commands('mlac').map(c => c.event.data.action)).toEqual(['status', 'start'])
    expect(towerState().audit.find(e => e.action === 'mlac_start')?.result).toBe('ok')
    // The start dropped it: the next read asks the edge.
    await read()
    expect(commands('mlac')).toHaveLength(3)
  })

  it('does not start with a failed requirement (409) and names it', async () => {
    behavior.mlac = () => ok({ ...MLAC_IDLE, requirements: [{ id: 'gpu_matcher', ok: false }] })
    const res = await act('start')
    expect(res.status).toBe(409)
    expect(JSON.stringify(res.json)).toContain('No se puede calibrar')
    expect(commands('mlac').map(c => c.event.data.action)).toEqual(['status'])
    expect(towerState().audit.some(e => e.action === 'mlac_start' && e.result === 'denied')).toBe(true)
  })

  it('answers 409 when the edge is busy', async () => {
    behavior.mlac = () => ({ status: 'rejected', errorCode: 'busy', result: null })
    expect((await act('cancel')).status).toBe(409)
  })

  it('audits the refusal on a camera without PTZ', async () => {
    expect((await act('start', 'P-01-PAN-1')).status).toBe(409)
    expect(towerState().audit.some(e => e.action === 'mlac_start' && e.result === 'denied')).toBe(true)
    expect(commands('mlac')).toHaveLength(0)
  })

  it('gives no PTZ control while the edge holds the camera (409, no lock)', async () => {
    behavior.ptz = () => ({ status: 'rejected', errorCode: 'busy', result: null })
    const res = await request(fetch, { as: USERS.analyst, method: 'POST', path: '/api/tower/cameras/P-01-PTZ-1/ptz/lock' })
    expect(res.status).toBe(409)
    expect(JSON.stringify(res.json)).toContain('calibración')
    expect(towerState().ptzLocks.size).toBe(0)
  })
})

describe('zone delivery', () => {
  const ZONE = { name: 'Acceso principal', kind: 'restricted', polygon: [[-20, 10], [5, 12], [6, -4], [-18, -6]], activeEventTypeIds: ['no_helmet'], schedule: 'always' }

  async function publishDraft() {
    const zoneId = ds.currentZones('P-01')[0]!.id
    expect((await request(fetch, { as: USERS.admin, method: 'PUT', path: `/api/tower/zones/${zoneId}`, body: ZONE })).status).toBe(200)
    const res = await request(fetch, { as: USERS.admin, method: 'POST', path: '/api/tower/zones/publish', body: { pointId: 'P-01', reason: 'Prueba de entrega al borde' } })
    expect(res.status).toBe(200)
    return res.json as ZonesResponse
  }

  const zonesMessages = () => broker.published.filter(m => m.topic === 'gchub/v2/P-01/cfg/zones')

  it('publishes the retained cfg/zones and marks the version delivered when the edge acks it', async () => {
    const published = await publishDraft()
    expect(published.delivery).toBe('pending_delivery')
    const [message] = zonesMessages()
    expect(message!.options).toMatchObject({ qos: 1, retain: true })
    const data = (JSON.parse(message!.payload) as { data: { version: number, pointId: string, zones: unknown[] } }).data
    expect(data).toMatchObject({ version: published.publishedVersion, pointId: 'P-01' })
    expect(data.zones.length).toBe(published.published.length)
    await deliver(ingestion, broker, 'cfg_ack', makeEvent({ type: MESSAGE_TYPES.cfgAck, source: edgeSource('P-01'), seq: ++resSeq, data: { kind: 'zones', version: data.version, appliedAt: new Date().toISOString(), status: 'applied' } }))
    const view = (await request(fetch, { as: USERS.admin, path: '/api/tower/zones', query: { pointId: 'P-01' } })).json as ZonesResponse
    expect(view.delivery).toBe('delivered')
  })

  it('keeps the version pending without a broker link or with a refused ack, and sends it again after a connect', async () => {
    broker.online = false
    const published = await publishDraft()
    expect(published.delivery).toBe('pending_delivery')
    expect(zonesMessages()).toHaveLength(0)
    await deliver(ingestion, broker, 'cfg_ack', makeEvent({ type: MESSAGE_TYPES.cfgAck, source: edgeSource('P-01'), seq: ++resSeq, data: { kind: 'zones', version: published.publishedVersion, appliedAt: new Date().toISOString(), status: 'rejected' } }))
    expect(((await request(fetch, { as: USERS.admin, path: '/api/tower/zones', query: { pointId: 'P-01' } })).json as ZonesResponse).delivery).toBe('pending_delivery')
    broker.online = true
    broker.handlers().onStatus('connected')
    await vi.waitFor(() => expect(zonesMessages()).toHaveLength(1))
  })
})

describe('the audit entry commits before the side effect (SEG-04)', () => {
  const lock = '/api/tower/cameras/P-01-PTZ-1/ptz/lock'
  const auditLines = () => vi.mocked(console.info).mock.calls.map(c => String(c[0])).filter(l => l.includes('"type":"audit"')).map(l => JSON.parse(l) as Record<string, unknown>)
  const failingPersistence = () => {
    const persistence = recordingPersistence()
    setTowerPersistence(persistence)
    return persistence
  }

  beforeEach(() => vi.mocked(console.info).mockClear())

  it('sends no PTZ command when the entry of the move does not commit', async () => {
    expect((await request(fetch, { as: USERS.analyst, method: 'POST', path: lock })).status).toBe(200)
    const before = commands('ptz').length
    failingPersistence().fail = true
    vi.mocked(console.info).mockClear()
    const res = await request(fetch, { as: USERS.analyst, method: 'POST', path: '/api/tower/cameras/P-01-PTZ-1/ptz/command', body: { action: 'move', panDelta: 10, tiltDelta: 0 } })
    expect(res.status).toBe(500)
    expect(commands('ptz')).toHaveLength(before)
    // One line: the attempt, not committed. No "denied" line: the move was not refused, it was not sent.
    expect(auditLines()).toEqual([expect.objectContaining({ action: 'ptz_move', result: 'ok', persisted: false })])
  })

  it('sends no move when the lock passed to another user while the entry of the move committed (423, "denied")', async () => {
    expect((await request(fetch, { as: USERS.analyst, method: 'POST', path: lock })).status).toBe(200)
    const persistence = failingPersistence()
    persistence.hold = 1
    const move = request(fetch, { as: USERS.analyst, method: 'POST', path: '/api/tower/cameras/P-01-PTZ-1/ptz/command', body: { action: 'move', panDelta: 10, tiltDelta: 0 } })
    await vi.waitFor(() => expect(persistence.heldSignals).toHaveLength(1))
    // The lock of the analyst expires and the admin takes the camera while the entry of the move commits.
    towerState().ptzLocks.get('P-01-PTZ-1')!.expiresAt = 0
    expect((await request(fetch, { as: USERS.admin, method: 'POST', path: lock })).status).toBe(200)
    const sent = commands('ptz').length
    persistence.release()
    expect((await move).status).toBe(423)
    expect(commands('ptz')).toHaveLength(sent)
    expect(auditLines().filter(l => l.action === 'ptz_move').map(l => l.result)).toEqual(['ok', 'denied'])
  })

  it('takes no lock when the entry does not commit, and writes no false "denied" entry', async () => {
    failingPersistence().fail = true
    expect((await request(fetch, { as: USERS.analyst, method: 'POST', path: lock })).status).toBe(500)
    expect(towerState().ptzLocks.size).toBe(0)
    expect(commands('ptz')).toHaveLength(0)
    expect(auditLines()).toEqual([expect.objectContaining({ action: 'ptz_lock', result: 'ok', persisted: false })])
  })

  it('keeps the lock and sends no "home" when the entry of the release does not commit', async () => {
    expect((await request(fetch, { as: USERS.analyst, method: 'POST', path: lock })).status).toBe(200)
    const before = commands('ptz').length
    failingPersistence().fail = true
    expect((await request(fetch, { as: USERS.analyst, method: 'DELETE', path: lock })).status).toBe(500)
    expect(towerState().ptzLocks.get('P-01-PTZ-1')?.by.sub).toBe(USERS.analyst.sub)
    expect(commands('ptz')).toHaveLength(before)
  })

  it('refuses PTZ on a panoramic camera with 409 also when the "denied" entry does not commit (ADR 0024)', async () => {
    const before = commands('ptz').length
    failingPersistence().fail = true
    expect((await request(fetch, { as: USERS.analyst, method: 'POST', path: '/api/tower/cameras/P-01-PAN-1/ptz/lock' })).status).toBe(409)
    expect((await request(fetch, { as: USERS.analyst, method: 'POST', path: '/api/tower/cameras/P-01-PAN-1/ptz/command', body: { action: 'move', panDelta: 10, tiltDelta: 0 } })).status).toBe(409)
    expect(towerState().ptzLocks.has('P-01-PAN-1')).toBe(false)
    expect(commands('ptz')).toHaveLength(before)
    // The attempts stay in the log, marked as not committed.
    expect(auditLines()).toEqual([expect.objectContaining({ action: 'ptz_lock', result: 'denied', persisted: false }), expect.objectContaining({ action: 'ptz_move', result: 'denied', persisted: false })])
  })

  it('opens no live session and keeps the previous one when the start entry does not commit', async () => {
    const { session } = await openLive()
    failingPersistence().fail = true
    expect((await openLive()).res.status).toBe(500)
    expect(commands('live.start')).toHaveLength(1)
    expect(commands('live.stop')).toHaveLength(0)
    expect([...towerState().liveSessions.keys()]).toEqual([session.sessionId])
  })

  it('closes no live session when the end entry does not commit', async () => {
    const { session } = await openLive()
    failingPersistence().fail = true
    expect((await request(fetch, { as: USERS.analyst, method: 'DELETE', path: '/api/tower/cameras/P-01-PTZ-1/live-session' })).status).toBe(500)
    expect(towerState().liveSessions.has(session.sessionId)).toBe(true)
    expect(commands('live.stop')).toHaveLength(0)
  })
})

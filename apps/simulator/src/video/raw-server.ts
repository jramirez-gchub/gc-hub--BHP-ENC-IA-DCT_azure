/**
 * Raw frame server for the video encoder (ffmpeg in the media server container). Internal network only.
 * `GET /raw/<cameraId>` streams RGBA frames of one camera while the connection stays open. A camera
 * without a connection is not rendered (see `CameraFeeds`).
 *
 * Ground truth for the test double of the real edge (only when `SIM_TRUTH_TOKEN` is set; else these answer 404):
 * - `GET /raw/<cameraId>?code=1` (raw token): the same frames with a frame code (`frame-code.ts`) on the copy sent.
 * - `GET /truth/<cameraId>?tick=<0..65535>` (truth token): the truth of the frame coded with that tick (`truth.ts`).
 * - `GET /truth/<cameraId>/zones` (truth token): `exclusion` and `no_phone` zones in the image of a fixed camera.
 * - `GET /truth/<cameraId>/latest` (truth token): the newest truth frame (200), or 204 when none was rendered yet.
 *   Each call keeps the camera recorded on a lease of 10 s, with no coded stream. No query string.
 */
import { timingSafeEqual } from 'node:crypto'
import { createServer } from 'node:http'
import type { IncomingMessage, Server, ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { SimContext } from '../runtime/context.ts'
import type { CameraFeeds } from '../runtime/feeds.ts'
import { drawFrameCode } from './frame-code.ts'
import { isFixedCamera, TruthRecorder, zonesInView } from './truth.ts'

/** 20 cameras of 4 points (2 panoramic and 3 PTZ each); each open stream renders its camera at full size on every tick. */
export const MAX_RAW_STREAMS = 20

/** Where the frames of a camera come from: the feeds of the world that has it (one world per point). */
export interface RawSource {
  feedsFor(cameraId: string): CameraFeeds | undefined
  allFeeds(): readonly CameraFeeds[]
}
const CAMERA_PATH = /^\/raw\/([a-z0-9-]{1,64})$/
const TRUTH_PATH = /^\/truth\/([a-z0-9-]{1,64})(\/zones|\/latest)?$/
const TICK = /^(?:0|[1-9][0-9]{0,4})$/

export interface RawServer {
  close(): Promise<void>
  port: number
}

/** Constant-time check of the bearer token. Hashing is not needed: both buffers get the same length. */
function tokenMatches(header: string | undefined, token: string): boolean {
  const expected = Buffer.from(`Bearer ${token}`)
  const received = Buffer.alloc(expected.length)
  const presented = Buffer.from(header ?? '')
  presented.copy(received, 0, 0, expected.length)
  return timingSafeEqual(received, expected) && presented.length === expected.length
}

const STATUS_TEXT: Readonly<Record<number, string>> = { 400: 'bad request\n', 401: 'unauthorized\n' }

function reply(res: ServerResponse, status: number): void {
  res.writeHead(status, { 'content-type': 'text/plain', 'cache-control': 'no-store', connection: 'close' })
  res.end(STATUS_TEXT[status] ?? 'not found\n')
}

function replyJson(res: ServerResponse, body: unknown): void {
  const text = JSON.stringify(body)
  res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store', 'content-length': Buffer.byteLength(text) })
  res.end(text)
}

/** `?code=1` exactly once is a coded stream; `code` with another value or repeated is a bad request. */
function codedQuery(query: URLSearchParams): 'plain' | 'coded' | 'bad' {
  const codes = query.getAll('code')
  if (codes.length === 0) return 'plain'
  return codes.length === 1 && codes[0] === '1' ? 'coded' : 'bad'
}

/** The tick of `/truth/<camera>?tick=<n>`: one `tick` parameter, an integer 0..65535, nothing else. */
function tickQuery(query: URLSearchParams): number | null {
  const keys = [...query.keys()]
  if (keys.length !== 1 || keys[0] !== 'tick') return null
  const raw = query.get('tick') ?? ''
  if (!TICK.test(raw)) return null
  const tick = Number(raw)
  return tick <= 65535 ? tick : null
}

/**
 * Starts the raw server. Without `source`, it serves the cameras of the world of `ctx`. `recorder` replaces the
 * default truth recorder (tests); it is used only when the truth token is set.
 */
export function startRawServer(ctx: SimContext, source?: RawSource, recorder?: TruthRecorder): Promise<RawServer> {
  const { config, log } = ctx
  const frames: RawSource = source ?? {
    feedsFor: id => (ctx.simulation.world.cameras.some(camera => camera.id === id) ? ctx.feeds : undefined),
    allFeeds: () => [ctx.feeds],
  }
  const frameBytes = config.width * config.height * 4
  const truthToken = config.raw.truthToken ?? null
  const truth = truthToken === null ? null : (recorder ?? new TruthRecorder())
  const sockets = new Set<ServerResponse>()
  const cameraOf = new Map<ServerResponse, string>()
  // Fault `camera_down`: end the streams of the camera. The encoder then ends and the RTSP stream goes away.
  const offModes = frames.allFeeds().map(feeds => feeds.onModeChange((cameraId, mode) => {
    if (mode.kind !== 'down') return
    for (const [res, id] of cameraOf) if (id === cameraId) res.destroy()
  }))

  const serveTruth = (req: IncomingMessage, res: ServerResponse, recorder: TruthRecorder, token: string, cameraId: string, sub: string | undefined, query: URLSearchParams): void => {
    if (!tokenMatches(req.headers.authorization, token)) return reply(res, 401)
    const feeds = frames.feedsFor(cameraId)
    if (feeds === undefined) return reply(res, 404)
    if (sub === '/latest') {
      if ([...query.keys()].length > 0) return reply(res, 400)
      recorder.lease(cameraId, feeds)
      const newest = recorder.latest(cameraId)
      if (newest === undefined) {
        res.writeHead(204, { 'cache-control': 'no-store' })
        res.end()
        return
      }
      return replyJson(res, newest)
    }
    if (sub === '/zones') {
      if ([...query.keys()].length > 0) return reply(res, 400)
      const camera = feeds.world.getCamera(cameraId)
      if (camera === undefined || !isFixedCamera(camera)) return reply(res, 404)
      const frame = { width: config.width, height: config.height }
      return replyJson(res, { cameraId, frame, zones: zonesInView(feeds.world, camera, frame.width, frame.height) })
    }
    const tick = tickQuery(query)
    if (tick === null) return reply(res, 400)
    const found = recorder.lookup(cameraId, tick)
    if (found === undefined) return reply(res, 404)
    replyJson(res, found)
  }

  const server: Server = createServer((req: IncomingMessage, res: ServerResponse) => {
    if (req.method !== 'GET') return reply(res, 404)
    const url = req.url ?? ''
    const q = url.indexOf('?')
    const path = q < 0 ? url : url.slice(0, q)
    const query = new URLSearchParams(q < 0 ? '' : url.slice(q + 1))
    const truthMatch = TRUTH_PATH.exec(path)
    if (truthMatch) {
      if (truth === null || truthToken === null) return reply(res, 404)
      return serveTruth(req, res, truth, truthToken, truthMatch[1] ?? '', truthMatch[2], query)
    }
    const match = CAMERA_PATH.exec(path)
    if (!match) return reply(res, 404)
    const kind = codedQuery(query)
    // Without the truth token the coded stream does not exist.
    if (kind !== 'plain' && truth === null) return reply(res, 404)
    if (!tokenMatches(req.headers.authorization, config.raw.token)) return reply(res, 401)
    if (kind === 'bad') return reply(res, 400)
    const coded = kind === 'coded' ? truth : null
    const cameraId = match[1] ?? ''
    const feeds = frames.feedsFor(cameraId)
    if (feeds === undefined) return reply(res, 404)
    if (feeds.mode(cameraId).kind === 'down') {
      res.writeHead(503, { 'retry-after': '5', connection: 'close' })
      res.end()
      return
    }
    if (sockets.size >= MAX_RAW_STREAMS) {
      res.writeHead(503, { 'retry-after': '5', connection: 'close' })
      res.end()
      return
    }

    sockets.add(res)
    cameraOf.set(res, cameraId)
    res.writeHead(200, { 'content-type': 'application/octet-stream', 'cache-control': 'no-store' })
    res.flushHeaders()
    log.info('raw stream opened', { cameraId, streams: sockets.size, ...(coded ? { coded: true } : {}) })

    // A coded stream records the truth of every rendered frame of its camera. It subscribes first, so the truth
    // of a frame is kept before the frame is sent.
    const release = coded?.acquire(cameraId, feeds)
    // Drop frames while the socket is backed up: never queue more than the writable buffer holds.
    const unsubscribe = feeds.subscribe(cameraId, (target, _world, renderedTick) => {
      if (res.writableNeedDrain || res.destroyed) return
      if (target.rgba.length !== frameBytes) return
      // Copy: the feed reuses its buffer on the next tick. The frame code goes on the copy only.
      const copy = Buffer.from(target.rgba)
      if (coded) drawFrameCode(copy, target.width, target.height, renderedTick)
      res.write(copy)
    })
    let closed = false
    const cleanup = (): void => {
      if (closed) return
      closed = true
      unsubscribe()
      release?.()
      sockets.delete(res)
      cameraOf.delete(res)
      log.info('raw stream closed', { cameraId, streams: sockets.size })
    }
    res.on('close', cleanup)
    res.on('error', cleanup)
    req.on('error', cleanup)
  })
  server.maxConnections = MAX_RAW_STREAMS + 4
  server.headersTimeout = 5000
  server.requestTimeout = 5000

  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(config.raw.port, config.raw.host, () => {
      server.off('error', reject)
      const port = (server.address() as AddressInfo).port
      resolve({
        port,
        close: () => new Promise<void>(done => {
          for (const off of offModes) off()
          truth?.close()
          for (const res of sockets) res.destroy()
          server.close(() => done())
          server.closeAllConnections()
        }),
      })
    })
  })
}

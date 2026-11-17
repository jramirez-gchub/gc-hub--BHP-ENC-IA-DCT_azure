/**
 * Raw frame server for the video encoder (ffmpeg in the media server container). Internal network only.
 * `GET /raw/<cameraId>` streams RGBA frames of one camera while the connection stays open. A camera
 * without a connection is not rendered (see `CameraFeeds`).
 */
import { timingSafeEqual } from 'node:crypto'
import { createServer } from 'node:http'
import type { IncomingMessage, Server, ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { SimContext } from '../runtime/context.ts'
import type { CameraFeeds } from '../runtime/feeds.ts'

/** 20 cameras of 4 points (2 panoramic and 3 PTZ each); each open stream renders its camera at full size on every tick. */
export const MAX_RAW_STREAMS = 20

/** Where the frames of a camera come from: the feeds of the world that has it (one world per point). */
export interface RawSource {
  feedsFor(cameraId: string): CameraFeeds | undefined
  allFeeds(): readonly CameraFeeds[]
}
const CAMERA_PATH = /^\/raw\/([a-z0-9-]{1,64})$/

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

function reply(res: ServerResponse, status: number): void {
  res.writeHead(status, { 'content-type': 'text/plain', 'cache-control': 'no-store', connection: 'close' })
  res.end(status === 401 ? 'unauthorized\n' : 'not found\n')
}

/** Starts the raw server. Without `source`, it serves the cameras of the world of `ctx`. */
export function startRawServer(ctx: SimContext, source?: RawSource): Promise<RawServer> {
  const { config, log } = ctx
  const frames: RawSource = source ?? {
    feedsFor: id => (ctx.simulation.world.cameras.some(camera => camera.id === id) ? ctx.feeds : undefined),
    allFeeds: () => [ctx.feeds],
  }
  const frameBytes = config.width * config.height * 4
  const sockets = new Set<ServerResponse>()
  const cameraOf = new Map<ServerResponse, string>()
  // Fault `camera_down`: end the streams of the camera. The encoder then ends and the RTSP stream goes away.
  const offModes = frames.allFeeds().map(feeds => feeds.onModeChange((cameraId, mode) => {
    if (mode.kind !== 'down') return
    for (const [res, id] of cameraOf) if (id === cameraId) res.destroy()
  }))

  const server: Server = createServer((req: IncomingMessage, res: ServerResponse) => {
    if (req.method !== 'GET') return reply(res, 404)
    const match = CAMERA_PATH.exec((req.url ?? '').split('?')[0])
    if (!match) return reply(res, 404)
    if (!tokenMatches(req.headers.authorization, config.raw.token)) return reply(res, 401)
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
    log.info('raw stream opened', { cameraId, streams: sockets.size })

    // Drop frames while the socket is backed up: never queue more than the writable buffer holds.
    const unsubscribe = feeds.subscribe(cameraId, target => {
      if (res.writableNeedDrain || res.destroyed) return
      if (target.rgba.length !== frameBytes) return
      // Copy: the feed reuses its buffer on the next tick.
      res.write(Buffer.from(target.rgba))
    })
    let closed = false
    const cleanup = (): void => {
      if (closed) return
      closed = true
      unsubscribe()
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
          for (const res of sockets) res.destroy()
          server.close(() => done())
          server.closeAllConnections()
        }),
      })
    })
  })
}

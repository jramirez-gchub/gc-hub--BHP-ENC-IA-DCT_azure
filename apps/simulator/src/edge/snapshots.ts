/**
 * Snapshots of the edge (Fase 6, DIF-02). The cloud sends a signed `snapshot` command for each camera every 30 s
 * while the point has a link. The edge takes one frame of the camera, writes a small JPEG, answers with its SHA-256
 * and size (the manifest) and then uploads the file:
 *   PUT {cloudUrl}/api/edge/v1/snapshots/{requestId}
 *   Authorization: Bearer <upload token>   Content-Type: image/jpeg   Content-Length   X-Content-SHA256   X-Point-Id
 * The cloud stores the file only if size and hash match the response. 404 (response not applied yet), 408, 429 and
 * 5xx are retried a few times. A snapshot is not evidence: it is not kept after the upload or after a failure.
 * The world draws people as boxes without features, so the frame is anonymized at the source (`anonymized: true`).
 *
 * Two ways to take the frame:
 *   - rendered (Fase 10, default of the simulator): `grab` renders the camera once at the snapshot size and a single
 *     short ffmpeg call encodes the JPEG from stdin. No RTSP stream and no H.264 encoder start for a shot.
 *   - RTSP (Fase 6): one frame of the camera stream (URI from ONVIF). It starts the on-demand encoder of the camera.
 */
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import type { SnapshotRequest } from '@gchub/edge-contract'
import { spawnProcess } from '../evidence/spawner.ts'
import type { Spawner } from '../evidence/spawner.ts'
import type { Logger } from '../runtime/context.ts'
import type { CommandOutcome } from './commands.ts'
import type { CameraGateway } from './onvif/gateway.ts'
import type { ProcessSpawner } from './process.ts'
import { rtspUrlWithCredential, sameStreamOrigin } from './process.ts'
import type { FetchFn } from './uploader.ts'

/** Contract limit of a thumbnail. */
export const MAX_SNAPSHOT_BYTES = 1_048_576
export const SNAPSHOT_WIDTH = 640
export const CAPTURE_TIMEOUT_MS = 12_000
/** Height of a rendered snapshot for a 16:9 camera. */
export const SNAPSHOT_HEIGHT = 360

/** A frame of a camera for a snapshot, or why there is none. */
export type GrabResult
  = | { kind: 'frame', width: number, height: number, rgba: Uint8Array }
    | { kind: 'unknown' }
    | { kind: 'offline' }
const UPLOAD_ATTEMPTS = 4
const UPLOAD_DELAY_MS = 400

export interface SnapshotsOptions {
  pointId: string
  dir: string
  /** Rendered mode: the frame of a contract camera at the snapshot size. Without it, the RTSP mode is used. */
  grab?: (cameraId: string) => GrabResult
  /** Encoder of the rendered mode (ffmpeg fed by stdin). Default: the real spawner. */
  encoder?: Spawner
  /** RTSP mode: read credential of the camera streams. */
  cameraCredential?: { user: string, password: string } | null
  /** RTSP base of the site media server. A stream URI on another host or port is refused. */
  streamBase?: string
  /** Reachability of the cameras (ONVIF). In the rendered mode it is optional: an offline camera gives no shot. */
  cameras?: CameraGateway
  spawner: ProcessSpawner
  ffmpegPath: string
  cloudUrl: string
  token: string
  clock: () => Date
  log: Logger
  fetch?: FetchFn
  captureTimeoutMs?: number
  uploadDelayMs?: number
}

const rejected = (errorCode: CommandOutcome['errorCode'], reason: string): CommandOutcome => ({ status: 'rejected', errorCode, result: null, reason })
const failed = (reason: string): CommandOutcome => ({ status: 'failed', errorCode: 'internal', result: null, reason })
const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms))

/**
 * One thread for the codec and one for the filters. Without it ffmpeg starts one thread per CPU core for each of them.
 * The cloud asks for a snapshot of every camera at the same time: on a host with many cores the ffmpeg runs of one
 * period reach the process limit of the container (`pids_limit`) and fail. One frame does not need more threads.
 */
const ONE_THREAD = ['-threads', '1', '-filter_threads', '1'] as const

/** JPEG of one raw RGBA frame read from stdin, quality 6. No shell, no audio. The output path is the last argument. */
export function jpegFromRawArgs(width: number, height: number, output: string): string[] {
  return [
    '-hide_banner', '-loglevel', 'error', '-nostdin',
    '-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${width}x${height}`, '-i', 'pipe:0',
    '-frames:v', '1', '-an', '-q:v', '6', ...ONE_THREAD, '-f', 'image2', '-c:v', 'mjpeg', '-y', output,
  ]
}

/** One frame, scaled to 640 px wide, JPEG quality 6 (about 30 KB). No shell, no audio. */
export function snapshotArgs(input: string, output: string): string[] {
  return [
    '-nostdin', '-hide_banner', '-loglevel', 'error',
    // The first `-threads` is for the decoder of the stream, the ones of ONE_THREAD are for the encoder and the filters.
    '-threads', '1', '-rtsp_transport', 'tcp', '-i', input,
    '-frames:v', '1', '-an', '-vf', `scale=${SNAPSHOT_WIDTH}:-2`, '-q:v', '6', ...ONE_THREAD,
    '-f', 'image2', '-c:v', 'mjpeg', '-y', output,
  ]
}

type ResolvedOptions = Required<Omit<SnapshotsOptions, 'fetch' | 'grab' | 'cameras' | 'cameraCredential' | 'streamBase' | 'encoder'>>
  & Pick<SnapshotsOptions, 'grab' | 'cameras' | 'cameraCredential' | 'streamBase'> & { fetch: FetchFn, encoder: Spawner }

export class Snapshots {
  readonly #o: ResolvedOptions
  readonly #busy = new Set<string>()
  /** Shots taken since the start (rendered and RTSP). */
  taken = 0

  constructor(options: SnapshotsOptions) {
    this.#o = {
      captureTimeoutMs: CAPTURE_TIMEOUT_MS,
      uploadDelayMs: UPLOAD_DELAY_MS,
      ...options,
      fetch: options.fetch ?? ((url, init) => fetch(url, init)),
      encoder: options.encoder ?? spawnProcess,
    }
    mkdirSync(options.dir, { recursive: true, mode: 0o700 })
  }

  /** Runs one `snapshot` command. The upload starts after the answer and does not delay it. */
  async take(request: SnapshotRequest, requestId: string): Promise<CommandOutcome> {
    if (this.#o.grab !== undefined) return this.#takeRendered(request, requestId, this.#o.grab)
    return this.#takeRtsp(request, requestId)
  }

  async #takeRendered(request: SnapshotRequest, requestId: string, grab: (cameraId: string) => GrabResult): Promise<CommandOutcome> {
    const gateway = this.#o.cameras?.stream(request.cameraId)
    if (gateway !== undefined && gateway !== null && !gateway.online) return rejected('camera_offline', 'camera offline')
    if (this.#busy.has(request.cameraId)) return rejected('busy', 'a snapshot of this camera is running')
    const frame = grab(request.cameraId)
    if (frame.kind === 'unknown') return rejected('unknown_camera', 'camera not found')
    if (frame.kind === 'offline') return rejected('camera_offline', 'camera offline')
    this.#busy.add(request.cameraId)
    const file = join(this.#o.dir, `${requestId}.jpg`)
    try {
      const capturedAt = this.#o.clock().toISOString()
      const exit = await this.#encode(frame, file)
      return this.#finish(request, requestId, file, capturedAt, exit)
    }
    catch {
      rmSync(file, { force: true })
      return failed('capture failed')
    }
    finally {
      this.#busy.delete(request.cameraId)
    }
  }

  /** One short ffmpeg run: the raw frame goes in by stdin, the JPEG comes out in `file`. */
  #encode(frame: { width: number, height: number, rgba: Uint8Array }, file: string): Promise<number | null> {
    return new Promise((resolve) => {
      const proc = this.#o.encoder(this.#o.ffmpegPath, jpegFromRawArgs(frame.width, frame.height, file))
      const timer = setTimeout(() => proc.kill(), this.#o.captureTimeoutMs)
      timer.unref()
      proc.onExit((exit) => {
        clearTimeout(timer)
        resolve(exit.error === undefined ? exit.code : null)
      })
      // The frame buffer is reused by the renderer: copy it before the write returns.
      proc.write(Buffer.from(frame.rgba))
      proc.end()
    })
  }

  #finish(request: SnapshotRequest, requestId: string, file: string, capturedAt: string, exit: number | null): CommandOutcome {
    if (exit !== 0) {
      rmSync(file, { force: true })
      this.#o.log.warn('snapshot capture failed', { cameraId: request.cameraId, code: exit })
      return failed('capture failed')
    }
    const bytes = readFileSync(file)
    if (bytes.length === 0 || bytes.length > MAX_SNAPSHOT_BYTES || bytes[0] !== 0xFF || bytes[1] !== 0xD8) {
      rmSync(file, { force: true })
      return failed('invalid capture')
    }
    const sha256 = createHash('sha256').update(bytes).digest('hex')
    this.taken++
    setTimeout(() => { void this.#upload(requestId, request.cameraId, file, sha256, bytes.length) }, this.#o.uploadDelayMs).unref()
    return { status: 'ok', errorCode: null, reason: null, result: { thumbnail: { sha256, bytes: bytes.length }, capturedAt, anonymized: true } }
  }

  async #takeRtsp(request: SnapshotRequest, requestId: string): Promise<CommandOutcome> {
    const { cameras, cameraCredential, streamBase } = this.#o
    if (cameras === undefined || cameraCredential == null || streamBase === undefined) return rejected('unsupported', 'no camera stream')
    const camera = cameras.stream(request.cameraId)
    if (camera === null) return rejected('unknown_camera', 'camera not found')
    if (!camera.online || camera.uri === null) return rejected('camera_offline', 'camera offline')
    if (!sameStreamOrigin(camera.uri, streamBase)) {
      this.#o.log.warn('stream URI outside the site media server', { cameraId: request.cameraId })
      return failed('stream URI not allowed')
    }
    if (this.#busy.has(request.cameraId)) return rejected('busy', 'a snapshot of this camera is running')
    this.#busy.add(request.cameraId)
    const file = join(this.#o.dir, `${requestId}.jpg`)
    try {
      const input = rtspUrlWithCredential(camera.uri, cameraCredential.user, cameraCredential.password)
      const capturedAt = this.#o.clock().toISOString()
      const exit = await this.#run(snapshotArgs(input, file))
      return this.#finish(request, requestId, file, capturedAt, exit)
    }
    catch {
      rmSync(file, { force: true })
      return failed('capture failed')
    }
    finally {
      this.#busy.delete(request.cameraId)
    }
  }

  #run(args: string[]): Promise<number | null> {
    return new Promise((resolve) => {
      const child = this.#o.spawner(this.#o.ffmpegPath, args)
      const timer = setTimeout(() => child.kill('SIGKILL'), this.#o.captureTimeoutMs)
      timer.unref()
      child.onExit((exit) => {
        clearTimeout(timer)
        resolve(exit.error === undefined ? exit.code : null)
      })
    })
  }

  async #upload(requestId: string, cameraId: string, file: string, sha256: string, size: number): Promise<void> {
    const url = new URL(`/api/edge/v1/snapshots/${requestId}`, this.#o.cloudUrl).toString()
    try {
      for (let attempt = 1; attempt <= UPLOAD_ATTEMPTS; attempt++) {
        let status = 0
        try {
          const response = await this.#o.fetch(url, {
            method: 'PUT',
            headers: {
              'Authorization': `Bearer ${this.#o.token}`,
              'Content-Type': 'image/jpeg',
              'Content-Length': String(size),
              'X-Content-SHA256': sha256,
              'X-Point-Id': this.#o.pointId,
            },
            body: readFileSync(file),
            // The token must never follow a redirect.
            redirect: 'error',
            signal: AbortSignal.timeout(10_000),
          })
          status = response.status
        }
        catch {
          status = 0
        }
        if (status === 200 || status === 201) return
        const retry = status === 0 || status === 404 || status === 408 || status === 429 || status >= 500
        if (!retry || attempt === UPLOAD_ATTEMPTS) {
          this.#o.log.warn('snapshot upload failed', { cameraId, status, attempts: attempt })
          return
        }
        await sleep(this.#o.uploadDelayMs * attempt)
      }
    }
    finally {
      rmSync(file, { force: true })
    }
  }
}

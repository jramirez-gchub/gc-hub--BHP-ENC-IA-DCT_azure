/**
 * Live video of the edge (Fase 6, ADR 0019). `live.start` starts one publisher per session: ffmpeg reads the RTSP
 * stream of the camera (URI from ONVIF `GetStreamUri`, credential from the edge configuration) and pushes it,
 * without re-encoding, to the cloud media relay at `<relay>/live/<sessionId>` with the one-time token of the command.
 * The publisher stops on `live.stop`, at `sessionExpiresAt` (the edge enforces it by itself), when it fails, and on
 * shutdown. The relay host is configuration of the edge: a command never chooses where the video goes.
 * Never log the token, the camera credential or a URL that carries them.
 */
import type { LiveStartRequest, LiveStopRequest } from '@gchub/edge-contract'
import { MAX_COMMAND_TTL_SEC } from '@gchub/edge-contract'
import type { Logger } from '../runtime/context.ts'
import type { CommandOutcome } from './commands.ts'
import type { CameraGateway } from './onvif/gateway.ts'
import type { ChildExit, ChildHandle, ProcessSpawner } from './process.ts'
import { rtspUrlWithCredential, sameStreamOrigin } from './process.ts'

/** Publishers at the same time. A point has 4 cameras; more sessions would only fill the uplink. */
export const MAX_LIVE_SESSIONS = 4
/** After SIGTERM, ffmpeg gets this long to send the RTSP TEARDOWN before SIGKILL. */
export const STOP_GRACE_MS = 3000

export type LiveStopReason = 'stopped' | 'expired' | 'replaced' | 'failed' | 'shutdown'

export interface LiveSessionsOptions {
  pointId: string
  /** Base URL of the relay, for example rtsp://media-relay:8554. No credential, no path. */
  relayUrl: string
  /** Read credential of the camera streams (site media server). */
  cameraCredential: { user: string, password: string }
  /** RTSP base of the site media server. A stream URI on another host or port is refused. */
  streamBase: string
  cameras: CameraGateway
  spawner: ProcessSpawner
  ffmpegPath: string
  /** Edge wall clock. */
  clock: () => Date
  log: Logger
  maxSessions?: number
  stopGraceMs?: number
  /** Called when a publisher ends, for the audit log of the edge. */
  onEnd?: (session: { sessionId: string, cameraId: string, reason: LiveStopReason }) => void
}

interface Publisher {
  sessionId: string
  cameraId: string
  expiresAtMs: number
  child: ChildHandle
  timer: ReturnType<typeof setTimeout>
  force: ReturnType<typeof setTimeout> | null
  ended: Promise<void>
  stopping: LiveStopReason | null
}

const rejected = (errorCode: CommandOutcome['errorCode'], reason: string): CommandOutcome => ({ status: 'rejected', errorCode, result: null, reason })

/** ffmpeg arguments: read RTSP over TCP, copy the video track, publish RTSP over TCP. No shell. */
export function publisherArgs(input: string, output: string): string[] {
  return [
    '-nostdin', '-hide_banner', '-loglevel', 'error',
    '-rtsp_transport', 'tcp', '-i', input,
    '-map', '0:v:0', '-c', 'copy', '-an',
    '-f', 'rtsp', '-rtsp_transport', 'tcp', output,
  ]
}

export class LiveSessions {
  readonly #o: Required<Omit<LiveSessionsOptions, 'onEnd'>> & Pick<LiveSessionsOptions, 'onEnd'>
  readonly #sessions = new Map<string, Publisher>()

  constructor(options: LiveSessionsOptions) {
    this.#o = { maxSessions: MAX_LIVE_SESSIONS, stopGraceMs: STOP_GRACE_MS, ...options }
    // Fail at start, not at the first command, when the relay URL is not usable.
    rtspUrlWithCredential(options.relayUrl, 'check', 'check')
  }

  /** Open sessions (tests, status). */
  list(): { sessionId: string, cameraId: string, expiresAt: string }[] {
    return [...this.#sessions.values()].map(s => ({ sessionId: s.sessionId, cameraId: s.cameraId, expiresAt: new Date(s.expiresAtMs).toISOString() }))
  }

  start(request: LiveStartRequest): CommandOutcome {
    const now = this.#o.clock().getTime()
    const requested = Date.parse(request.sessionExpiresAt)
    if (!(requested > now)) return rejected('expired', 'session already expired')
    // The edge does not trust a longer session than the contract allows.
    const expiresAtMs = Math.min(requested, now + MAX_COMMAND_TTL_SEC * 1000)
    const existing = this.#sessions.get(request.sessionId)
    if (existing !== undefined) {
      return existing.cameraId === request.cameraId
        ? { status: 'ok', errorCode: null, result: { sessionId: request.sessionId }, reason: 'session already running' }
        : rejected('busy', 'session id used by another camera')
    }
    const camera = this.#o.cameras.stream(request.cameraId)
    if (camera === null) return rejected('unknown_camera', 'camera not found')
    if (!camera.online || camera.uri === null) return rejected('camera_offline', 'camera offline')
    if (!sameStreamOrigin(camera.uri, this.#o.streamBase)) {
      this.#o.log.warn('stream URI outside the site media server', { cameraId: request.cameraId })
      return { status: 'failed', errorCode: 'internal', result: null, reason: 'stream URI not allowed' }
    }
    if (this.#sessions.size >= this.#o.maxSessions) return rejected('busy', 'too many live sessions')
    let input: string
    let output: string
    try {
      input = rtspUrlWithCredential(camera.uri, this.#o.cameraCredential.user, this.#o.cameraCredential.password)
      output = rtspUrlWithCredential(this.#o.relayUrl, this.#o.pointId, request.publishToken, request.publishPath)
    }
    catch {
      return { status: 'failed', errorCode: 'internal', result: null, reason: 'invalid stream URI' }
    }
    const child = this.#o.spawner(this.#o.ffmpegPath, publisherArgs(input, output))
    let resolveEnded: () => void = () => {}
    const ended = new Promise<void>((resolve) => { resolveEnded = resolve })
    const publisher: Publisher = {
      sessionId: request.sessionId,
      cameraId: request.cameraId,
      expiresAtMs,
      child,
      ended,
      stopping: null,
      force: null,
      timer: setTimeout(() => this.#stop(request.sessionId, 'expired'), expiresAtMs - now),
    }
    publisher.timer.unref()
    this.#sessions.set(request.sessionId, publisher)
    child.onExit(exit => this.#ended(publisher, exit, resolveEnded))
    this.#o.log.info('live publisher started', { sessionId: request.sessionId, cameraId: request.cameraId, expiresAt: new Date(expiresAtMs).toISOString() })
    return { status: 'ok', errorCode: null, result: { sessionId: request.sessionId }, reason: request.reason }
  }

  /** `live.stop`. An unknown or ended session is not an error: the result is the same. */
  stop(request: LiveStopRequest): CommandOutcome {
    const publisher = this.#sessions.get(request.sessionId)
    if (publisher !== undefined && publisher.cameraId !== request.cameraId) return rejected('unknown_camera', 'session of another camera')
    this.#stop(request.sessionId, 'stopped')
    return { status: 'ok', errorCode: null, result: { sessionId: request.sessionId }, reason: request.reason }
  }

  /** Stops every publisher and waits until they end (bounded by the grace time). */
  async stopAll(): Promise<void> {
    const pending = [...this.#sessions.values()].map(p => p.ended)
    for (const sessionId of [...this.#sessions.keys()]) this.#stop(sessionId, 'shutdown')
    await Promise.all(pending)
  }

  #stop(sessionId: string, reason: LiveStopReason): void {
    const publisher = this.#sessions.get(sessionId)
    if (publisher === undefined || publisher.stopping !== null) return
    publisher.stopping = reason
    clearTimeout(publisher.timer)
    publisher.force = setTimeout(() => publisher.child.kill('SIGKILL'), this.#o.stopGraceMs)
    publisher.force.unref()
    publisher.child.kill('SIGTERM')
  }

  #ended(publisher: Publisher, exit: ChildExit, resolve: () => void): void {
    clearTimeout(publisher.timer)
    if (publisher.force !== null) clearTimeout(publisher.force)
    this.#sessions.delete(publisher.sessionId)
    const reason: LiveStopReason = publisher.stopping ?? 'failed'
    const data = { sessionId: publisher.sessionId, cameraId: publisher.cameraId, reason, code: exit.code, signal: exit.signal, error: exit.error ?? null }
    if (reason === 'failed') this.#o.log.warn('live publisher ended', data)
    else this.#o.log.info('live publisher stopped', data)
    try {
      this.#o.onEnd?.({ sessionId: publisher.sessionId, cameraId: publisher.cameraId, reason })
    }
    finally {
      resolve()
    }
  }
}

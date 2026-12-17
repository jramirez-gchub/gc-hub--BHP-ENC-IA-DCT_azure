/**
 * Commands from the cloud. The edge checks everything before it moves a camera:
 * contract schema, source, detached JWS (EdDSA) over the canonical event, expiry and replay.
 * Every command, accepted or rejected, goes to the audit log. Every request with a valid envelope gets a response.
 */
import type { KeyObject } from 'node:crypto'
import {
  commandErrorFor,
  CLOUD_SOURCE,
  evidenceFetchRequestSchema,
  eventSchemaForTopic,
  JWS_USER_PROPERTY,
  liveStartRequestSchema,
  liveStopRequestSchema,
  MESSAGE_TYPES,
  parseEvent,
  parseTopic,
  ptzRequestSchema,
  snapshotRequestSchema,
  verifyCommand,
} from '@gchub/edge-contract'
import type { AnyCommandName, CommandErrorCode, EvidenceFetchRequest, LiveStartRequest, LiveStopRequest, PtzRequest, ReplayGuard, SnapshotRequest } from '@gchub/edge-contract'
import { z } from 'zod'
import type { Logger } from '../runtime/context.ts'
import type { Simulation } from '../runtime/simulation.ts'
import type { Camera } from '../world/types.ts'
import type { AuditLog } from './audit.ts'
import type { IncomingMessage } from './link.ts'
import { toContractCameraId } from './mapping.ts'

/** Zoom steps of the contract (`zoomDelta`) multiply the field of view by this factor each. */
export const ZOOM_STEP = 1.25
export const RESPONSE_TYPES: Record<AnyCommandName, string> = {
  'ptz': MESSAGE_TYPES.ptzRes,
  'live.start': MESSAGE_TYPES.liveStartRes,
  'live.stop': MESSAGE_TYPES.liveStopRes,
  'snapshot': MESSAGE_TYPES.snapshotRes,
  'config.apply': MESSAGE_TYPES.configApplyRes,
  'evidence.fetch': MESSAGE_TYPES.evidenceFetchRes,
  'mlac': MESSAGE_TYPES.mlacRes,
}

export interface CommandResponseData {
  requestId: string
  status: 'ok' | 'rejected' | 'failed'
  errorCode: CommandErrorCode | null
  completedAt: string
  result: unknown
}

export interface CommandOutcome {
  status: 'ok' | 'rejected' | 'failed'
  errorCode: CommandErrorCode | null
  result: unknown
  reason: string | null
  /**
   * Work that must start only after the response is published. Example: the evidence upload of `evidence.fetch`,
   * because the cloud learns the expected hash and size from the response and refuses an earlier PUT (404).
   * It runs once, also when the publish fails or times out. An error inside it is logged, never thrown.
   */
  afterResponse?: () => void
}

export interface CommandHandlerDeps {
  pointId: string
  publicKey: KeyObject
  replayGuard: ReplayGuard
  /** Edge wall clock. */
  clock: () => Date
  simulation: Simulation
  audit: AuditLog
  /** Queues the response. A promise settles when the response is published (or after a bounded wait). */
  respond: (name: AnyCommandName, data: CommandResponseData, correlationData: Uint8Array | null) => void | Promise<void>
  log: Logger
  /** Commands issued before this instant are refused: the replay memory does not survive a restart. */
  bootAt: Date
  /**
   * Runs a PTZ request through the cameras (ONVIF). Without it, the handler moves the world camera directly
   * (`SIM_EDGE_CAMERA_MODE=world`, unit tests).
   */
  ptz?: (request: PtzRequest) => Promise<CommandOutcome>
  /** Live video publishers (ONVIF mode with a relay URL). Without it, `live.*` answers `unsupported`. */
  live?: { start: (request: LiveStartRequest) => CommandOutcome, stop: (request: LiveStopRequest) => CommandOutcome }
  /** Snapshot capture and upload (ONVIF mode with a cloud URL). Without it, `snapshot` answers `unsupported`. */
  snapshot?: (request: SnapshotRequest, requestId: string) => Promise<CommandOutcome>
  /** Evidence on demand (contract v0.2). Without it, `evidence.fetch` answers `unsupported`. */
  evidenceFetch?: (request: EvidenceFetchRequest) => CommandOutcome | Promise<CommandOutcome>
}

/** The fields every request carries. Read from the validated event. */
const requestView = z.looseObject({
  id: z.uuid(),
  source: z.string(),
  time: z.string(),
  data: z.looseObject({
    jti: z.string(),
    expiresAt: z.string(),
    issuedBy: z.looseObject({ sub: z.string() }),
    cameraId: z.string().optional(),
  }),
})

const round = (value: number): number => Math.round(value * 100) / 100
const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value))

export class CommandHandler {
  readonly #d: CommandHandlerDeps

  constructor(deps: CommandHandlerDeps) {
    this.#d = deps
  }

  handle(message: IncomingMessage): void {
    const { pointId, audit } = this.#d
    const at = this.#d.clock().toISOString()
    const topic = parseTopic(message.topic)
    if (topic === null || topic.kind !== 'cmd_req' || topic.pointId !== pointId || topic.command === undefined) {
      audit.append({ at, requestId: null, command: null, cameraId: null, issuedBy: null, verified: false, outcome: 'ignored', status: null, errorCode: null, reason: 'unexpected topic' })
      return
    }
    const name = topic.command
    const schema = eventSchemaForTopic('cmd_req', name)
    const parsed = schema === null ? null : parseEvent(schema, message.payload)
    const view = parsed !== null && parsed.ok ? requestView.safeParse(parsed.event) : null
    if (parsed === null || !parsed.ok || view === null || !view.success) {
      audit.append({ at, requestId: null, command: name, cameraId: null, issuedBy: null, verified: false, outcome: 'ignored', status: null, errorCode: null, reason: `invalid request: ${parsed !== null && !parsed.ok ? parsed.reason : 'schema'}` })
      return
    }
    const event = view.data
    const base = { at, requestId: event.id, command: name, cameraId: event.data.cameraId ?? null, issuedBy: event.data.issuedBy.sub }
    const reject = (errorCode: CommandErrorCode, reason: string): void => {
      audit.append({ ...base, verified: false, outcome: 'rejected', status: 'rejected', errorCode, reason })
      void this.#respond(name, event.id, 'rejected', errorCode, null, message)
    }

    if (event.source !== CLOUD_SOURCE) return reject('bad_signature', 'unexpected source')
    const jws = message.userProperties[JWS_USER_PROPERTY]
    if (typeof jws !== 'string') return reject('bad_signature', 'missing signature')
    // The signature covers the event as the cloud sent it, so verify the raw JSON, not the parsed copy.
    let raw: unknown
    try {
      raw = JSON.parse(Buffer.from(message.payload).toString('utf8'))
    }
    catch {
      return reject('bad_signature', 'unreadable payload')
    }
    const rawView = requestView.safeParse(raw)
    if (!rawView.success) return reject('bad_signature', 'unreadable payload')
    const verdict = verifyCommand(rawView.data, jws, this.#d.publicKey, { now: this.#d.clock(), replayGuard: this.#d.replayGuard })
    if (!verdict.ok) return reject(commandErrorFor(verdict.reason), `verification failed: ${verdict.reason}`)
    if (Date.parse(event.time) < this.#d.bootAt.getTime()) return reject('expired', 'issued before the edge started')

    const verified = { ...base, verified: true }
    const failed = (error: unknown): CommandOutcome => {
      this.#d.log.error('command failed', { command: name, error: error instanceof Error ? error.message : 'unknown' })
      return { status: 'failed', errorCode: 'internal', result: null, reason: 'internal error' }
    }
    const finish = (outcome: CommandOutcome): void => {
      audit.append({
        ...verified,
        outcome: outcome.status === 'ok' ? 'accepted' : 'rejected',
        status: outcome.status,
        errorCode: outcome.errorCode,
        reason: outcome.reason,
      })
      const published = this.#respond(name, event.id, outcome.status, outcome.errorCode, outcome.result, message)
      const after = outcome.afterResponse
      if (after === undefined) return
      const run = (): void => {
        try {
          after()
        }
        catch (error) {
          this.#d.log.error('command follow-up failed', { command: name, error: error instanceof Error ? error.name : 'unknown' })
        }
      }
      if (published instanceof Promise) published.then(run, run)
      else run()
    }
    let outcome: CommandOutcome | Promise<CommandOutcome>
    try {
      outcome = this.#execute(name, parsed.event, event.id)
    }
    catch (error) {
      outcome = failed(error)
    }
    // A direct world move answers at once; an ONVIF move answers when the camera stops.
    if (outcome instanceof Promise) {
      outcome.catch(failed).then(finish).catch((error: unknown) => {
        this.#d.log.error('command response failed', { command: name, error: error instanceof Error ? error.message : 'unknown' })
      })
    }
    else finish(outcome)
  }

  #respond(name: AnyCommandName, requestId: string, status: 'ok' | 'rejected' | 'failed', errorCode: CommandErrorCode | null, result: unknown, message: IncomingMessage): void | Promise<void> {
    return this.#d.respond(name, { requestId, status, errorCode, completedAt: this.#d.clock().toISOString(), result }, message.correlationData)
  }

  #execute(name: AnyCommandName, event: unknown, requestId: string): CommandOutcome | Promise<CommandOutcome> {
    const data = (event as { data: unknown }).data
    const unsupported: CommandOutcome = { status: 'rejected', errorCode: 'unsupported', result: null, reason: 'not available on this edge' }
    switch (name) {
      case 'ptz': {
        const request = ptzRequestSchema.parse(data)
        // Point on the panoramic frame: only a real edge has the calibration for it.
        if (request.action === 'aim') return unsupported
        return this.#d.ptz === undefined ? this.#ptz(request) : this.#d.ptz(request)
      }
      case 'live.start':
        return this.#d.live === undefined ? unsupported : this.#d.live.start(liveStartRequestSchema.parse(data))
      case 'live.stop':
        return this.#d.live === undefined ? unsupported : this.#d.live.stop(liveStopRequestSchema.parse(data))
      case 'snapshot':
        return this.#d.snapshot === undefined ? unsupported : this.#d.snapshot(snapshotRequestSchema.parse(data), requestId)
      case 'mlac':
        // The simulated cameras have no calibration to run.
        return unsupported
      case 'config.apply':
        // The desired configuration travels as the retained `cfg/zones` message, not as a command.
        return unsupported
      case 'evidence.fetch':
        return this.#d.evidenceFetch === undefined ? unsupported : this.#d.evidenceFetch(evidenceFetchRequestSchema.parse(data))
    }
  }

  /** Direct world move (mode `world`). */
  #ptz(request: PtzRequest): CommandOutcome {
    const world = this.#d.simulation.world
    const camera = world.cameras.find(c => toContractCameraId(c.id, this.#d.pointId) === request.cameraId)
    if (camera === undefined) return { status: 'rejected', errorCode: 'unknown_camera', result: null, reason: 'camera not found' }
    if (camera.role === 'panoramic') return { status: 'rejected', errorCode: 'unsupported', result: null, reason: 'camera has no ptz' }
    const target = this.#target(camera, request)
    if (target === null) return { status: 'rejected', errorCode: 'unsupported', result: null, reason: 'preset not configured' }
    world.ptzAbsolute(camera.id, target)
    const { limits } = camera
    return {
      status: 'ok',
      errorCode: null,
      reason: request.reason,
      result: {
        position: {
          pan: round(target.pan),
          // Contract tilt is positive up; the world tilt is positive down.
          tilt: round(-target.tilt),
          zoom: round(clamp(limits.hfovMax / target.hfov, 1, 40)),
        },
      },
    }
  }

  /** Target pose of the move, clamped to the limits of the camera. `null` when the action has no pose here. */
  #target(camera: Readonly<Camera>, request: PtzRequest): { pan: number, tilt: number, hfov: number } | null {
    const { limits } = camera
    const fit = (pan: number, tilt: number, hfov: number) => ({
      pan: clamp(pan, limits.panMin, limits.panMax),
      tilt: clamp(tilt, limits.tiltMin, limits.tiltMax),
      hfov: clamp(hfov, limits.hfovMin, limits.hfovMax),
    })
    switch (request.action) {
      // Refused before this point: the simulated cameras have no calibration.
      case 'aim': return null
      case 'move': return fit(camera.pan + request.panDelta, camera.tilt - request.tiltDelta, camera.hfov)
      case 'zoom': return fit(camera.pan, camera.tilt, camera.hfov / ZOOM_STEP ** request.zoomDelta)
      case 'home': {
        const initial = this.#d.simulation.scenario.cameras.find(c => c.id === camera.id)
        return initial === undefined ? null : fit(initial.pan, initial.tilt, initial.hfov)
      }
      case 'preset': return null
    }
  }
}

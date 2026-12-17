// Commands from the cloud to the edge (sim mode, Fase 6, ADR 0019). Every command:
// - carries the user who started it (`issuedBy`: `sub` and name) for the audit of both sides (PR-4, SEG-04),
// - has a short expiry (30 s), a new `jti` and the MQTT Message Expiry of the contract (10 s),
// - is validated with the contract schema and signed with the cloud key (detached JWS, Ed25519),
// - waits for the response with the same `requestId`, with a timeout.
// The response decides the HTTP answer of the handler (`commandHttpError`). A rejection by the edge (bad signature,
// replay, expiry) is logged as a security event: the cloud never sends such a command on purpose.
import { randomUUID } from 'node:crypto'
import type { KeyObject } from 'node:crypto'
import {
  buildTopic,
  CLOUD_SOURCE,
  COMMAND_MESSAGE_EXPIRY_SEC,
  eventSchemaForTopic,
  JWS_USER_PROPERTY,
  makeEvent,
  MESSAGE_TYPES,
  signCommand,
} from '@gchub/edge-contract'
import type { AnyCommandName, CloudEvent, CommandErrorCode } from '@gchub/edge-contract'
import { edgeLog } from './live'
import type { PublishOptions } from './mqtt'

/** Expiry of a command after its `time`. Short: a command that waits is not run late. */
export const COMMAND_TTL_MS = 30_000
export const DEFAULT_COMMAND_TIMEOUT_MS = 10_000
/** At most this many commands wait for a response. More are refused (back pressure). */
const MAX_PENDING = 500

const REQUEST_TYPES: Record<AnyCommandName, string> = {
  'ptz': MESSAGE_TYPES.ptzReq,
  'live.start': MESSAGE_TYPES.liveStartReq,
  'live.stop': MESSAGE_TYPES.liveStopReq,
  'snapshot': MESSAGE_TYPES.snapshotReq,
  'config.apply': MESSAGE_TYPES.configApplyReq,
  'evidence.fetch': MESSAGE_TYPES.evidenceFetchReq,
  'mlac': MESSAGE_TYPES.mlacReq,
}

export interface CommandIssuer { sub: string, name: string }

export type CommandResult
  = | { ok: true, requestId: string, result: unknown }
    /** `unavailable`: no broker connection or no signing key. `timeout`: no response in time. */
    | { ok: false, requestId: string | null, kind: 'unavailable' | 'timeout' }
    | { ok: false, requestId: string, kind: 'rejected' | 'failed', errorCode: CommandErrorCode | null }

export interface CommandResponse {
  requestId: string
  status: 'ok' | 'rejected' | 'failed'
  errorCode: CommandErrorCode | null
  result: unknown
}

export interface CommanderOptions {
  publish: (topic: string, payload: string, options: PublishOptions) => Promise<void>
  connected: () => boolean
  /** Null when the key file is missing: every command is `unavailable`. */
  privateKey: KeyObject | null
  now?: () => number
}

interface Pending {
  pointId: string
  name: AnyCommandName
  resolve: (result: CommandResult) => void
  timer: ReturnType<typeof setTimeout>
}

/** Codes that mean the edge refused the command itself, not the action: a security event in the cloud. */
const SECURITY_CODES = new Set<CommandErrorCode>(['bad_signature', 'replayed', 'expired'])

export class EdgeCommander {
  readonly #o: CommanderOptions
  readonly #pending = new Map<string, Pending>()
  #seq = 0

  constructor(options: CommanderOptions) {
    this.#o = options
  }

  get pending(): number {
    return this.#pending.size
  }

  /**
   * Builds, validates, signs and publishes one command, then waits for its response.
   * `data` is the command data without the common fields (`issuedBy`, `reason`, `expiresAt`, `jti`).
   */
  async send(pointId: string, name: AnyCommandName, data: Record<string, unknown>, issuer: CommandIssuer, reason: string | null, timeoutMs = DEFAULT_COMMAND_TIMEOUT_MS): Promise<CommandResult> {
    const now = (this.#o.now ?? Date.now)()
    if (!this.#o.privateKey || !this.#o.connected() || this.#pending.size >= MAX_PENDING) {
      edgeLog('edge_command_unavailable', { pointId, command: name, reason: !this.#o.privateKey ? 'no_signing_key' : this.#pending.size >= MAX_PENDING ? 'too_many_pending' : 'not_connected' })
      return { ok: false, requestId: null, kind: 'unavailable' }
    }
    const event = makeEvent({
      type: REQUEST_TYPES[name],
      source: CLOUD_SOURCE,
      seq: ++this.#seq,
      time: new Date(now).toISOString(),
      sentAt: new Date(now).toISOString(),
      data: { ...data, issuedBy: { sub: issuer.sub.slice(0, 128), name: issuer.name.slice(0, 120) || issuer.sub.slice(0, 120) }, reason, expiresAt: new Date(now + COMMAND_TTL_MS).toISOString(), jti: randomUUID() },
    })
    // The contract schema checks the command before it leaves: a programming error never reaches the edge.
    const check = eventSchemaForTopic('cmd_req', name)?.safeParse(event)
    if (!check?.success) {
      edgeLog('edge_command_invalid', { pointId, command: name })
      throw createError({ statusCode: 500, statusMessage: 'Internal error' })
    }
    const signed = event as CloudEvent<{ expiresAt: string, jti: string }>
    const jws = signCommand(signed, this.#o.privateKey)
    const result = new Promise<CommandResult>((resolve) => {
      const timer = setTimeout(() => {
        this.#pending.delete(event.id)
        edgeLog('edge_command_timeout', { pointId, command: name, requestId: event.id })
        resolve({ ok: false, requestId: event.id, kind: 'timeout' })
      }, timeoutMs)
      timer.unref?.()
      this.#pending.set(event.id, { pointId, name, resolve, timer })
    })
    try {
      await this.#o.publish(buildTopic(pointId, 'cmd_req', name), JSON.stringify(event), {
        qos: 1,
        retain: false,
        userProperties: { [JWS_USER_PROPERTY]: jws },
        correlationData: Buffer.from(event.id),
        responseTopic: buildTopic(pointId, 'cmd_res', name),
        messageExpirySeconds: COMMAND_MESSAGE_EXPIRY_SEC,
      })
    }
    catch {
      const pending = this.#pending.get(event.id)
      if (pending) {
        clearTimeout(pending.timer)
        this.#pending.delete(event.id)
      }
      edgeLog('edge_command_unavailable', { pointId, command: name, reason: 'publish_failed' })
      return { ok: false, requestId: event.id, kind: 'unavailable' }
    }
    edgeLog('edge_command_sent', { pointId, command: name, requestId: event.id, sub: issuer.sub })
    return result
  }

  /** Applies a validated `cmd/<name>/res` of an edge. False when no command waits for it (late or foreign). */
  handleResponse(pointId: string, name: AnyCommandName | undefined, response: CommandResponse): boolean {
    const pending = this.#pending.get(response.requestId)
    if (!pending || pending.pointId !== pointId || pending.name !== name) {
      // A refusal of a command that nobody waits for: someone sent it again (replay) or late. A security event.
      const security = response.errorCode !== null && SECURITY_CODES.has(response.errorCode)
      edgeLog(security ? 'edge_command_refused' : 'edge_command_response_unmatched', { pointId, command: name, requestId: response.requestId, status: response.status, errorCode: response.errorCode, waiting: false }, security ? 'security' : 'edge')
      return false
    }
    clearTimeout(pending.timer)
    this.#pending.delete(response.requestId)
    if (response.status === 'ok') {
      edgeLog('edge_command_done', { pointId, command: name, requestId: response.requestId })
      pending.resolve({ ok: true, requestId: response.requestId, result: response.result })
      return true
    }
    const security = response.errorCode !== null && SECURITY_CODES.has(response.errorCode)
    edgeLog(security ? 'edge_command_refused' : 'edge_command_rejected', { pointId, command: name, requestId: response.requestId, status: response.status, errorCode: response.errorCode }, security ? 'security' : 'edge')
    pending.resolve({ ok: false, requestId: response.requestId, kind: response.status, errorCode: response.errorCode })
    return true
  }

  /** Ends every waiting command (shutdown). */
  close(): void {
    for (const [id, pending] of this.#pending) {
      clearTimeout(pending.timer)
      pending.resolve({ ok: false, requestId: id, kind: 'unavailable' })
    }
    this.#pending.clear()
  }
}

/**
 * HTTP error for a failed command (04_contrato_api.md §9):
 * - 503: no link to the broker or no signing key in the cloud.
 * - 504: no response from the edge in time.
 * - 409: the edge cannot run it now: camera offline or unknown, busy, action not available (preset not set).
 * - 502: the edge refused the command itself (signature, replay, expiry) or failed inside.
 * `data.reason` is a fixed Spanish text for the UI. It never holds an internal detail.
 */
export function commandHttpError(result: Exclude<CommandResult, { ok: true }>) {
  if (result.kind === 'unavailable') return createError({ statusCode: 503, statusMessage: 'Edge link not available', data: { reason: 'Sin conexión con el borde.' } })
  if (result.kind === 'timeout') return createError({ statusCode: 504, statusMessage: 'Edge did not answer', data: { reason: 'El borde no respondió a tiempo.' } })
  switch ('errorCode' in result ? result.errorCode : null) {
    case 'camera_offline':
      return createError({ statusCode: 409, statusMessage: 'Camera offline', data: { reason: 'Cámara sin video.' } })
    case 'unknown_camera':
      return createError({ statusCode: 409, statusMessage: 'Camera not available', data: { reason: 'El borde no tiene esta cámara.' } })
    case 'busy':
      return createError({ statusCode: 409, statusMessage: 'Camera busy', data: { reason: 'La cámara está ocupada. Intenta de nuevo.' } })
    case 'unsupported':
      return createError({ statusCode: 409, statusMessage: 'Action not available', data: { reason: 'El borde no tiene esta acción disponible.' } })
    default:
      return createError({ statusCode: 502, statusMessage: 'Edge refused the command', data: { reason: 'El borde rechazó el comando.' } })
  }
}

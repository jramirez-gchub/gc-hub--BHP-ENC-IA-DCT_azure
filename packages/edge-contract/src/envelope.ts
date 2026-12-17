import { randomUUID } from 'node:crypto'
import { z } from 'zod'

/** Maximum size of one I2 message, checked before JSON.parse. */
export const MAX_MESSAGE_BYTES = 64 * 1024

export const CLOUD_SOURCE = 'gchub/cloud'
export const EDGE_SOURCE_PREFIX = 'gchub/edge/'

/** ISO 8601 date and time with an offset, for example `2026-11-12T10:00:00-03:00` or `...Z`. */
export const isoTimeSchema = z.iso.datetime({ offset: true }).max(40)

export const sourceSchema = z.string().max(32).regex(/^gchub\/(?:edge\/P-\d{2}|cloud)$/)
export const eventTypeNameSchema = z.string().max(80).regex(/^cl\.gchub\.[a-z0-9.]+\.v1$/)

export function edgeSource(pointId: string): string {
  return `${EDGE_SOURCE_PREFIX}${pointId}`
}

/** CloudEvents type of each message, `cl.gchub.<origin>.<message>.v1`. */
export const MESSAGE_TYPES = {
  state: 'cl.gchub.edge.state.v1',
  finding: 'cl.gchub.edge.finding.v1',
  evidence: 'cl.gchub.edge.evidence.v1',
  health: 'cl.gchub.edge.health.v1',
  telemetry: 'cl.gchub.edge.telemetry.v1',
  inventory: 'cl.gchub.edge.inventory.v1',
  observations: 'cl.gchub.edge.observations.v1',
  cfgZones: 'cl.gchub.cloud.cfg.zones.v1',
  cfgRules: 'cl.gchub.cloud.cfg.rules.v1',
  cfgAck: 'cl.gchub.edge.cfg.ack.v1',
  // Contract 2.1: edge update (ADR 0028).
  cfgRelease: 'cl.gchub.cloud.cfg.release.v1',
  update: 'cl.gchub.edge.update.v1',
  ptzReq: 'cl.gchub.cloud.cmd.ptz.req.v1',
  ptzRes: 'cl.gchub.edge.cmd.ptz.res.v1',
  liveStartReq: 'cl.gchub.cloud.cmd.live.start.req.v1',
  liveStartRes: 'cl.gchub.edge.cmd.live.start.res.v1',
  liveStopReq: 'cl.gchub.cloud.cmd.live.stop.req.v1',
  liveStopRes: 'cl.gchub.edge.cmd.live.stop.res.v1',
  snapshotReq: 'cl.gchub.cloud.cmd.snapshot.req.v1',
  snapshotRes: 'cl.gchub.edge.cmd.snapshot.res.v1',
  configApplyReq: 'cl.gchub.cloud.cmd.config.apply.req.v1',
  configApplyRes: 'cl.gchub.edge.cmd.config.apply.res.v1',
  evidenceFetchReq: 'cl.gchub.cloud.cmd.evidence.fetch.req.v1',
  evidenceFetchRes: 'cl.gchub.edge.cmd.evidence.fetch.res.v1',
  // Contract 2.2: automatic calibration of the panoramic camera and the PTZ.
  mlacReq: 'cl.gchub.cloud.cmd.mlac.req.v1',
  mlacRes: 'cl.gchub.edge.cmd.mlac.res.v1',
} as const

/** Strict CloudEvents 1.0 envelope with the extensions `seq` and `sentat`. */
export function eventSchema<const TType extends string, TData extends z.ZodType>(type: TType, data: TData) {
  return z.strictObject({
    specversion: z.literal('1.0'),
    id: z.uuid(),
    source: sourceSchema,
    type: z.literal(type),
    time: isoTimeSchema,
    datacontenttype: z.literal('application/json'),
    /** Per-source increasing integer. 0 is reserved for the Will message. */
    seq: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
    /** Time of sending, set by the sender. */
    sentat: isoTimeSchema,
    data,
  })
}

export interface CloudEvent<TData> {
  specversion: '1.0'
  id: string
  source: string
  type: string
  time: string
  datacontenttype: 'application/json'
  seq: number
  sentat: string
  data: TData
}

export interface MakeEventInit<TData> {
  type: string
  source: string
  data: TData
  seq: number
  /** Event id. A retry must reuse the same id. Default: a new UUID. */
  id?: string
  /** Time the event happened. Default: now. */
  time?: string
  /** Time of sending. Default: now. */
  sentAt?: string
}

export function makeEvent<TData>(init: MakeEventInit<TData>): CloudEvent<TData> {
  const now = new Date().toISOString()
  return {
    specversion: '1.0',
    id: init.id ?? randomUUID(),
    source: init.source,
    type: init.type,
    time: init.time ?? now,
    datacontenttype: 'application/json',
    seq: init.seq,
    sentat: init.sentAt ?? now,
    data: init.data,
  }
}

export type ParseFailureReason = 'too_large' | 'invalid_utf8' | 'invalid_json' | 'invalid_schema'

export type ParseResult<T>
  = | { ok: true, event: T }
    | { ok: false, reason: ParseFailureReason, detail?: string }

const decoder = new TextDecoder('utf-8', { fatal: true })

/** Parse and validate one message. The size is checked first. Never throws on bad input. */
export function parseEvent<TSchema extends z.ZodType>(
  schema: TSchema,
  bytes: Uint8Array | string,
): ParseResult<z.output<TSchema>> {
  let text: string
  if (typeof bytes === 'string') {
    if (bytes.length > MAX_MESSAGE_BYTES || new TextEncoder().encode(bytes).byteLength > MAX_MESSAGE_BYTES) {
      return { ok: false, reason: 'too_large' }
    }
    text = bytes
  } else {
    if (bytes.byteLength > MAX_MESSAGE_BYTES) return { ok: false, reason: 'too_large' }
    try {
      text = decoder.decode(bytes)
    } catch {
      return { ok: false, reason: 'invalid_utf8' }
    }
  }
  let json: unknown
  try {
    json = JSON.parse(text)
  } catch {
    return { ok: false, reason: 'invalid_json' }
  }
  const result = schema.safeParse(json)
  if (!result.success) {
    const detail = result.error.issues
      .slice(0, 5)
      .map(issue => `${issue.path.join('.') || '(root)'}: ${issue.code}`)
      .join('; ')
    return { ok: false, reason: 'invalid_schema', detail }
  }
  return { ok: true, event: result.data }
}

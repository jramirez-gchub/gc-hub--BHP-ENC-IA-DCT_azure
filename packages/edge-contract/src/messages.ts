// One strict schema per message of interface I2. All times are ISO 8601 with offset.
// PRIVACY: no schema has a field for the identity of a person or a per-person tracking id. Two things are allowed
// (ADR 0034, pending validation with the tower owner and the client before production use):
// - `finding.path`: the route of the ONE person of that finding, only while the finding lasts, with no id.
// - `observations.occupancy`: anonymous counts per grid cell. No id, no route.
import { z } from 'zod'
import {
  cameraIdSchema,
  conditionSchema,
  eventTypeIdSchema,
  pointIdOfCamera,
  pointIdOfZone,
  pointIdSchema,
  severitySchema,
  zoneIdSchema,
  zoneKindSchema,
  EVENT_TYPE_IDS,
} from './ids.ts'
import { eventSchema, isoTimeSchema, MESSAGE_TYPES, makeEvent, edgeSource } from './envelope.ts'
import type { CloudEvent } from './envelope.ts'
import { inventoryEventSchema, observationsEventSchema } from './inventory.ts'
import type { AnyCommandName, TopicKind } from './topics.ts'

const uuid = z.uuid()
const versionText = z.string().min(1).max(40)
const sha256 = z.string().regex(/^[a-f0-9]{64}$/)
const nonNegInt = (max: number) => z.number().int().min(0).max(max)

// ---------------------------------------------------------------- state
export const edgeStateSchema = z.strictObject({
  online: z.boolean(),
  softwareVersion: versionText,
  modelVersion: versionText,
  rulesVersion: versionText,
  /** Version of `cfg/zones` the edge applied. 0 means none. */
  zonesVersion: nonNegInt(1_000_000_000),
  bootId: uuid,
  uptimeSec: nonNegInt(315_360_000),
  cameras: z.array(z.strictObject({ cameraId: cameraIdSchema, online: z.boolean() })).max(8),
  queuedEvents: nonNegInt(1_000_000),
})
export type EdgeState = z.infer<typeof edgeStateSchema>

/** Payload of the MQTT Will message of the edge client. */
export const willSchema = z.strictObject({
  online: z.literal(false),
  reason: z.literal('connection_lost'),
})
export type Will = z.infer<typeof willSchema>

export const stateMessageSchema = z.union([edgeStateSchema, willSchema])
export type StateMessage = z.infer<typeof stateMessageSchema>

// ---------------------------------------------------------------- finding
export const evidenceDescriptorSchema = z.strictObject({
  thumbnail: z.strictObject({ sha256, bytes: z.number().int().min(1).max(1_048_576) }).nullable(),
  clip: z.strictObject({
    sha256,
    bytes: z.number().int().min(1).max(500_000_000),
    durationMs: z.number().int().min(1).max(120_000),
  }).nullable(),
})
export type EvidenceDescriptor = z.infer<typeof evidenceDescriptorSchema>

const coord = z.number().min(0).max(16384)

/** Most points of the path of a finding. */
export const MAX_PATH_POINTS = 600

/**
 * One point of the path of a finding: the foot point (bottom centre of the person box), in pixels of the frame
 * of the finding.
 */
export const pathPointSchema = z.strictObject({
  at: isoTimeSchema,
  x: z.number().int().min(0).max(16384),
  y: z.number().int().min(0).max(16384),
})

export const boxSchema = z.strictObject({
  kind: z.enum(['person', 'vehicle']),
  /** `[x, y, width, height]` in pixels of the frame. */
  bbox: z.tuple([coord, coord, coord, coord]),
})

export const findingSchema = z.strictObject({
  findingId: uuid,
  eventTypeId: eventTypeIdSchema,
  severity: severitySchema,
  pointId: pointIdSchema,
  cameraId: cameraIdSchema,
  zoneId: zoneIdSchema.nullable(),
  /** Time of capture, set by the edge clock. */
  capturedAt: isoTimeSchema,
  confidence: z.number().min(0).max(1),
  condition: conditionSchema,
  frame: z.strictObject({ width: z.number().int().min(1).max(16384), height: z.number().int().min(1).max(16384) }),
  boxes: z.array(boxSchema).max(20),
  anonymized: z.literal(true),
  anonymizedAt: z.literal('edge'),
  evidence: evidenceDescriptorSchema,
  status: z.enum(['open', 'closed']),
  closedAt: isoTimeSchema.nullable(),
  // Contract v0.2. Optional, so senders of v0.1 still validate.
  /** Position of the finding in the local frame of the point, in meters. */
  location: z.strictObject({ x: z.number().min(-10_000).max(10_000), y: z.number().min(-10_000).max(10_000) }).optional(),
  /** Anonymous number of people in the finding (not a list of people). */
  groupSize: z.number().int().min(1).max(20).optional(),
  modelVersion: versionText.optional(),
  rulesVersion: versionText.optional(),
  /**
   * Contract v0.2. Route of the person of this finding during the episode (foot point, in pixels of `frame`,
   * oldest first). PRIVACY: only the person of this finding, only while the episode lasts, with no id. The edge
   * sends it with the closed finding. It is not a history of the person: a person who leaves and comes back is a
   * new finding with a new path (ADR 0034).
   */
  path: z.array(pathPointSchema).max(MAX_PATH_POINTS).optional(),
}).superRefine((value, ctx) => {
  if (pointIdOfCamera(value.cameraId) !== value.pointId) {
    ctx.addIssue({ code: 'custom', message: 'cameraId is not in pointId', path: ['cameraId'] })
  }
  if (value.zoneId !== null && pointIdOfZone(value.zoneId) !== value.pointId) {
    ctx.addIssue({ code: 'custom', message: 'zoneId is not in pointId', path: ['zoneId'] })
  }
  if ((value.status === 'closed') !== (value.closedAt !== null)) {
    ctx.addIssue({ code: 'custom', message: 'closedAt is set only when status is closed', path: ['closedAt'] })
  }
  value.boxes.forEach((box, index) => {
    const [x, y, w, h] = box.bbox
    if (x + w > value.frame.width || y + h > value.frame.height) {
      ctx.addIssue({ code: 'custom', message: 'bbox is outside the frame', path: ['boxes', index, 'bbox'] })
    }
  })
  value.path?.forEach((point, index) => {
    if (point.x > value.frame.width || point.y > value.frame.height) {
      ctx.addIssue({ code: 'custom', message: 'path point is outside the frame', path: ['path', index] })
    }
  })
})
export type Finding = z.infer<typeof findingSchema>

/**
 * Evidence manifest. Decision: a separate message on `evt/evidence`, sent when the clip upload ends.
 * The finding travels first with the descriptors. The manifest confirms the final files.
 */
export const evidenceManifestSchema = z.strictObject({
  findingId: uuid,
  pointId: pointIdSchema,
  cameraId: cameraIdSchema,
  files: z.array(z.strictObject({
    kind: z.enum(['thumbnail', 'clip']),
    sha256,
    bytes: z.number().int().min(1).max(500_000_000),
    /** Capture time of the first frame. */
    capturedAt: isoTimeSchema,
    /** Capture time of the last frame. */
    capturedUntil: isoTimeSchema,
  })).min(1).max(4),
}).superRefine((value, ctx) => {
  if (pointIdOfCamera(value.cameraId) !== value.pointId) {
    ctx.addIssue({ code: 'custom', message: 'cameraId is not in pointId', path: ['cameraId'] })
  }
})
export type EvidenceManifest = z.infer<typeof evidenceManifestSchema>

// ---------------------------------------------------------------- health
export const HEALTH_COMPONENTS = ['camera', 'link', 'energy', 'edge'] as const
export const HEALTH_STATUSES = ['ok', 'degraded', 'down'] as const
export const HEALTH_REASONS = [
  'video_loss',
  'tamper',
  'image_too_dark',
  'image_too_blurry',
  'low_fps',
  'battery_low',
  'edge_overheat',
  'edge_restart',
  'link_degraded',
  'clock_skew',
] as const

export const healthSchema = z.strictObject({
  component: z.enum(HEALTH_COMPONENTS),
  /** Required when the component is `camera`. Must be `null` otherwise. */
  cameraId: cameraIdSchema.nullable(),
  status: z.enum(HEALTH_STATUSES),
  /** Required when the status is not `ok`. */
  reason: z.enum(HEALTH_REASONS).nullable(),
  observedAt: isoTimeSchema,
}).superRefine((value, ctx) => {
  if ((value.component === 'camera') !== (value.cameraId !== null)) {
    ctx.addIssue({ code: 'custom', message: 'cameraId is set only for the camera component', path: ['cameraId'] })
  }
  if (value.status !== 'ok' && value.reason === null) {
    ctx.addIssue({ code: 'custom', message: 'reason is required when status is not ok', path: ['reason'] })
  }
})
export type Health = z.infer<typeof healthSchema>

// ---------------------------------------------------------------- telemetry
export const LINK_TYPES = ['fiber', 'lte', '5g', 'radio', 'satellite', 'other'] as const

export const telemetrySchema = z.strictObject({
  batteryPct: z.number().min(0).max(100).nullable(),
  solarW: z.number().min(0).max(100_000).nullable(),
  loadW: z.number().min(0).max(100_000).nullable(),
  link: z.strictObject({
    type: z.enum(LINK_TYPES),
    latencyMs: z.number().min(0).max(600_000).nullable(),
  }),
  edgeTempC: z.number().min(-60).max(150).nullable(),
  inferenceFps: z.number().min(0).max(1000).nullable(),
  camerasOnline: nonNegInt(8),
  queueLength: nonNegInt(1_000_000),
  /** Edge clock minus a reference clock, in ms. */
  clockOffsetMs: z.number().int().min(-86_400_000).max(86_400_000).nullable(),
  observedAt: isoTimeSchema,
  // Contract v0.2. Optional, so senders of v0.1 still validate.
  /** Kilobytes sent over the link since the previous sample. */
  linkTxKb: z.number().min(0).max(1_000_000_000).nullable().optional(),
  storageUsedPct: z.number().min(0).max(100).nullable().optional(),
  uptimeSec: nonNegInt(315_360_000).nullable().optional(),
  // Contract v0.2, load of the edge. Optional and nullable, so older senders still validate.
  /** CPU busy percentage of the whole machine. */
  cpuPct: z.number().min(0).max(100).nullable().optional(),
  /** GPU load percentage. */
  gpuPct: z.number().min(0).max(100).nullable().optional(),
  /** Video frames the bench decoded, anonymized and published since the previous sample. */
  framesVideo: nonNegInt(1_000_000_000).nullable().optional(),
  /** Frames the analysis (person or PPE detector) processed since the previous sample. */
  framesAnalyzed: nonNegInt(1_000_000_000).nullable().optional(),
  /** Mean milliseconds per analysed frame of the analysis source. */
  inferenceMs: z.number().min(0).max(60_000).nullable().optional(),
})
export type Telemetry = z.infer<typeof telemetrySchema>

// ---------------------------------------------------------------- commands
export const COMMAND_ERROR_CODES = [
  'expired',
  'replayed',
  'bad_signature',
  'unknown_camera',
  'camera_offline',
  'busy',
  'unsupported',
  'internal',
  // Contract v0.2
  'not_found',
  /** The evidence existed but its retention expired. */
  'gone',
] as const
export type CommandErrorCode = (typeof COMMAND_ERROR_CODES)[number]

/** Fields every command request carries (audit, expiry, replay protection). */
const requestBase = {
  /** User who started the command. Used for audit (SEG-04, PR-4). */
  issuedBy: z.strictObject({ sub: z.string().min(1).max(128), name: z.string().min(1).max(120) }),
  reason: z.string().trim().min(1).max(500).nullable(),
  expiresAt: isoTimeSchema,
  jti: uuid,
}

/**
 * PTZ sign convention of the contract: pan in degrees, positive to the right; tilt as elevation in degrees,
 * positive UP (a negative `tiltDelta` looks further down). It matches ONVIF and the app's `tiltDeg`.
 */
export const ptzRequestSchema = z.discriminatedUnion('action', [
  z.strictObject({
    ...requestBase,
    cameraId: cameraIdSchema,
    action: z.literal('move'),
    panDelta: z.number().min(-45).max(45).default(0),
    tiltDelta: z.number().min(-30).max(30).default(0),
  }),
  z.strictObject({ ...requestBase, cameraId: cameraIdSchema, action: z.literal('zoom'), zoomDelta: z.number().int().min(-10).max(10) }),
  z.strictObject({ ...requestBase, cameraId: cameraIdSchema, action: z.literal('preset'), presetId: z.number().int().min(1).max(32) }),
  z.strictObject({ ...requestBase, cameraId: cameraIdSchema, action: z.literal('home') }),
  // Contract 2.2: point on the panoramic frame (0 to 1, origin top left). The edge points the PTZ there.
  z.strictObject({ ...requestBase, cameraId: cameraIdSchema, action: z.literal('aim'), x: z.number().min(0).max(1), y: z.number().min(0).max(1) }),
])
export type PtzRequest = z.infer<typeof ptzRequestSchema>

/** Path of a live session on the cloud media relay: `live/<sessionId>`. */
export const LIVE_PATH = /^live\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
/** One-time publish credential: base64url, so it fits in an RTSP URL without encoding. */
export const PUBLISH_TOKEN = /^[\w-]{32,128}$/

export const liveStartRequestSchema = z.strictObject({
  ...requestBase,
  cameraId: cameraIdSchema,
  sessionId: uuid,
  /**
   * Path on the media relay where the edge publishes. Always `live/<sessionId>`. The relay host is part of the
   * edge configuration, never of the command: the edge pushes only to its configured relay.
   */
  publishPath: z.string().max(60).regex(LIVE_PATH),
  /** One-time publish credential of this session. It travels over mTLS. Never log it. The relay checks it with the cloud. */
  publishToken: z.string().regex(PUBLISH_TOKEN),
  /** End of the session. The edge stops the publisher at this time even without `live.stop`. */
  sessionExpiresAt: isoTimeSchema,
}).superRefine((value, ctx) => {
  if (value.publishPath !== `live/${value.sessionId}`) {
    ctx.addIssue({ code: 'custom', message: 'publishPath must be live/<sessionId>', path: ['publishPath'] })
  }
})
export type LiveStartRequest = z.infer<typeof liveStartRequestSchema>

export const liveStopRequestSchema = z.strictObject({ ...requestBase, cameraId: cameraIdSchema, sessionId: uuid })
export type LiveStopRequest = z.infer<typeof liveStopRequestSchema>

export const snapshotRequestSchema = z.strictObject({ ...requestBase, cameraId: cameraIdSchema })
export type SnapshotRequest = z.infer<typeof snapshotRequestSchema>

export const CONFIG_KINDS = ['zones', 'rules'] as const
export const configApplyRequestSchema = z.strictObject({
  ...requestBase,
  kind: z.enum(CONFIG_KINDS),
  version: z.number().int().min(1).max(1_000_000_000),
})
export type ConfigApplyRequest = z.infer<typeof configApplyRequestSchema>

export const EVIDENCE_KINDS = ['thumbnail', 'clip'] as const

/**
 * Evidence on demand (contract v0.2): the cloud asks the edge for the photo or the clip of a finding.
 * The edge answers, then uploads the file through the evidence upload (HTTPS) that a finding already uses.
 */
export const evidenceFetchRequestSchema = z.strictObject({
  ...requestBase,
  findingId: uuid,
  kind: z.enum(EVIDENCE_KINDS),
})
export type EvidenceFetchRequest = z.infer<typeof evidenceFetchRequestSchema>

/**
 * Contract 2.2: MLAC, the automatic calibration between the panoramic camera and the PTZ of a point. It takes
 * minutes: `start` answers at once and the cloud asks with `status`. `cameraId` is the PTZ camera.
 */
export const MLAC_ACTIONS = ['start', 'status', 'cancel'] as const
export const MLAC_STATES = ['idle', 'running', 'done', 'failed', 'cancelled'] as const
export const MLAC_STAGES = ['capturing', 'matching', 'checking'] as const
/** What the edge needs before MLAC can run. `box_software`: the bench of the point is too old to say. */
export const MLAC_REQUIREMENTS = ['cameras', 'panorama_stream', 'gpu_matcher', 'no_calibration', 'no_manual_work', 'not_recording', 'box_software'] as const
export const mlacRequestSchema = z.strictObject({ ...requestBase, cameraId: cameraIdSchema, action: z.enum(MLAC_ACTIONS) })
export type MlacRequest = z.infer<typeof mlacRequestSchema>

function responseSchema<TResult extends z.ZodType>(result: TResult) {
  return z.strictObject({
    /** `id` of the request event. */
    requestId: uuid,
    status: z.enum(['ok', 'rejected', 'failed']),
    errorCode: z.enum(COMMAND_ERROR_CODES).nullable(),
    completedAt: isoTimeSchema,
    /** `null` when the status is not `ok`. */
    result: result.nullable(),
  }).superRefine((value, ctx) => {
    // The generic result type hides `result` from inference, so read it through a narrow view.
    const view: { status: string, errorCode: unknown, result: unknown } = { ...value, result: (value as { result?: unknown }).result }
    if ((view.status === 'ok') !== (view.errorCode === null)) {
      ctx.addIssue({ code: 'custom', message: 'errorCode is set only when status is not ok', path: ['errorCode'] })
    }
    if ((view.status === 'ok') !== (view.result !== null)) {
      ctx.addIssue({ code: 'custom', message: 'result is set only when status is ok', path: ['result'] })
    }
  })
}

const ptzPosition = z.strictObject({
  pan: z.number().min(-180).max(180),
  tilt: z.number().min(-90).max(90),
  zoom: z.number().min(1).max(40),
})
export const ptzResponseSchema = responseSchema(z.strictObject({ position: ptzPosition }))
export const mlacResultSchema = z.strictObject({
  state: z.enum(MLAC_STATES),
  stage: z.enum(MLAC_STAGES).nullable(),
  stageDone: z.number().int().min(0).max(100_000),
  stageTotal: z.number().int().min(0).max(100_000),
  elapsedSec: z.number().min(0).max(86_400),
  /** Calibration points saved on the edge. Click to move needs 3 or more. */
  points: z.number().int().min(0).max(10_000),
  /** Text of the calibration for the operator, in Spanish. No personal data. */
  message: z.string().max(300).nullable(),
  /** The edge refuses `start` while one of them is not ok. */
  requirements: z.array(z.strictObject({ id: z.enum(MLAC_REQUIREMENTS), ok: z.boolean() })).max(MLAC_REQUIREMENTS.length),
})
export type MlacResult = z.infer<typeof mlacResultSchema>
export const mlacResponseSchema = responseSchema(mlacResultSchema)
export const liveStartResponseSchema = responseSchema(z.strictObject({ sessionId: uuid }))
export const liveStopResponseSchema = responseSchema(z.strictObject({ sessionId: uuid }))
export const snapshotResponseSchema = responseSchema(z.strictObject({
  thumbnail: z.strictObject({ sha256, bytes: z.number().int().min(1).max(1_048_576) }),
  capturedAt: isoTimeSchema,
  /** Same rule as a finding: the image is anonymized on the edge before it leaves. */
  anonymized: z.literal(true),
}))
export const configApplyResponseSchema = responseSchema(z.strictObject({
  kind: z.enum(CONFIG_KINDS),
  version: z.number().int().min(1).max(1_000_000_000),
}))
export const evidenceFetchResponseSchema = responseSchema(z.strictObject({
  kind: z.enum(EVIDENCE_KINDS),
  sha256,
  bytes: z.number().int().min(1).max(500_000_000),
  /** Only for a clip. */
  durationMs: z.number().int().min(1).max(120_000).optional(),
  frame: z.strictObject({ width: z.number().int().min(1).max(16384), height: z.number().int().min(1).max(16384) }),
  /**
   * Boxes of the file, in pixels of `frame`: for a thumbnail, the boxes of that image; for a clip, the boxes of
   * its first frame. They come from the same render as the file, so they always match it.
   */
  boxes: z.array(boxSchema).max(20).optional(),
}).superRefine((value, ctx) => {
  if ((value.kind === 'clip') !== (value.durationMs !== undefined)) {
    ctx.addIssue({ code: 'custom', message: 'durationMs is set only for a clip', path: ['durationMs'] })
  }
  if (value.kind === 'thumbnail' && value.bytes > 1_048_576) {
    ctx.addIssue({ code: 'custom', message: 'a thumbnail is at most 1 MiB', path: ['bytes'] })
  }
}))
export type EvidenceFetchResponse = z.infer<typeof evidenceFetchResponseSchema>
export type PtzResponse = z.infer<typeof ptzResponseSchema>
export type LiveStartResponse = z.infer<typeof liveStartResponseSchema>
export type LiveStopResponse = z.infer<typeof liveStopResponseSchema>
export type SnapshotResponse = z.infer<typeof snapshotResponseSchema>
export type ConfigApplyResponse = z.infer<typeof configApplyResponseSchema>

// ---------------------------------------------------------------- desired configuration
const meters = z.number().min(-10_000).max(10_000)

export const zonesConfigSchema = z.strictObject({
  version: z.number().int().min(1).max(1_000_000_000),
  pointId: pointIdSchema,
  publishedAt: isoTimeSchema,
  zones: z.array(z.strictObject({
    id: zoneIdSchema,
    kind: zoneKindSchema,
    name: z.string().trim().min(1).max(80),
    /** Vertices `[x, y]` in meters, in the local frame of the point. */
    polygon: z.array(z.tuple([meters, meters])).min(3).max(64),
  })).max(40),
}).superRefine((value, ctx) => {
  value.zones.forEach((zone, index) => {
    if (pointIdOfZone(zone.id) !== value.pointId) {
      ctx.addIssue({ code: 'custom', message: 'zone id is not in pointId', path: ['zones', index, 'id'] })
    }
  })
})
export type ZonesConfig = z.infer<typeof zonesConfigSchema>

export const rulesConfigSchema = z.strictObject({
  version: z.number().int().min(1).max(1_000_000_000),
  pointId: pointIdSchema,
  publishedAt: isoTimeSchema,
  rules: z.array(z.strictObject({
    eventTypeId: eventTypeIdSchema,
    enabled: z.boolean(),
    severity: severitySchema,
  })).max(EVENT_TYPE_IDS.length),
}).superRefine((value, ctx) => {
  const seen = new Set<string>()
  value.rules.forEach((rule, index) => {
    if (seen.has(rule.eventTypeId)) {
      ctx.addIssue({ code: 'custom', message: 'duplicate eventTypeId', path: ['rules', index, 'eventTypeId'] })
    }
    seen.add(rule.eventTypeId)
  })
})
export type RulesConfig = z.infer<typeof rulesConfigSchema>

export const cfgAckSchema = z.strictObject({
  kind: z.enum(CONFIG_KINDS),
  version: z.number().int().min(1).max(1_000_000_000),
  appliedAt: isoTimeSchema,
  status: z.enum(['applied', 'rejected', 'failed']),
})
export type CfgAck = z.infer<typeof cfgAckSchema>

// ---------------------------------------------------------------- edge update (contract 2.1, ADR 0028)
/** File name of a release artifact: lowercase, digits, `.`, `_` and `-`. No path. */
export const RELEASE_ARTIFACT_NAME = /^[a-z0-9][a-z0-9._-]{0,63}$/
/** Largest release artifact, in bytes (2 GiB). */
export const MAX_RELEASE_ARTIFACT_BYTES = 2_147_483_648

const releaseArtifactSchema = z.strictObject({
  name: z.string().regex(RELEASE_ARTIFACT_NAME),
  sha256,
  bytes: z.number().int().min(1).max(MAX_RELEASE_ARTIFACT_BYTES),
})
const releasePartSchema = z.strictObject({ version: versionText, artifact: releaseArtifactSchema })

/**
 * Desired release of one point (`cfg/release`, retained). The cloud signs it with the release key (`signRelease`).
 * `sequence` grows for each release of the point: the edge refuses a sequence that is not higher than the last one
 * it accepted, so an old signed release cannot be replayed to install an old version. A rollback is a new release
 * with a higher sequence.
 */
export const releaseConfigSchema = z.strictObject({
  releaseId: uuid,
  pointId: pointIdSchema,
  sequence: z.number().int().min(1).max(1_000_000_000),
  publishedAt: isoTimeSchema,
  software: releasePartSchema,
  model: releasePartSchema,
  conditions: z.strictObject({
    /** The edge downloads and installs only with at least this battery charge. */
    minBatteryPct: z.number().min(0).max(100),
    /** The edge waits until this time. `null`: at once. */
    notBefore: isoTimeSchema.nullable(),
  }),
}).superRefine((value, ctx) => {
  if (value.software.artifact.name === value.model.artifact.name) {
    ctx.addIssue({ code: 'custom', message: 'artifact names must differ', path: ['model', 'artifact', 'name'] })
  }
})
export type ReleaseConfig = z.infer<typeof releaseConfigSchema>

export const UPDATE_PHASES = [
  'received',
  'waiting',
  'downloading',
  'verifying',
  'installing',
  'health_check',
  'applied',
  'rolled_back',
  'rejected',
  'failed',
] as const
export type UpdatePhase = (typeof UPDATE_PHASES)[number]
/** Phases that end a release. Every other phase is in progress. */
export const FINAL_UPDATE_PHASES = ['applied', 'rolled_back', 'rejected', 'failed'] as const satisfies readonly UpdatePhase[]

export const UPDATE_ERROR_CODES = [
  'bad_signature',
  'wrong_point',
  'stale_sequence',
  'low_battery',
  'download_failed',
  'hash_mismatch',
  'storage_full',
  'health_check_failed',
  'internal',
] as const
export type UpdateErrorCode = (typeof UPDATE_ERROR_CODES)[number]

/** Progress of a release on the edge (`evt/update`). The versions are the ones that run when the event is sent. */
export const updateStatusSchema = z.strictObject({
  releaseId: uuid,
  sequence: z.number().int().min(1).max(1_000_000_000),
  phase: z.enum(UPDATE_PHASES),
  progressPct: z.number().min(0).max(100).nullable(),
  errorCode: z.enum(UPDATE_ERROR_CODES).nullable(),
  softwareVersion: versionText,
  modelVersion: versionText,
  at: isoTimeSchema,
}).superRefine((value, ctx) => {
  const withError = value.phase === 'rolled_back' || value.phase === 'rejected' || value.phase === 'failed'
  if (withError !== (value.errorCode !== null)) {
    ctx.addIssue({ code: 'custom', message: 'errorCode is set only for rolled_back, rejected and failed', path: ['errorCode'] })
  }
})
export type UpdateStatus = z.infer<typeof updateStatusSchema>

// ---------------------------------------------------------------- event envelopes
export const stateEventSchema = eventSchema(MESSAGE_TYPES.state, stateMessageSchema)
export const findingEventSchema = eventSchema(MESSAGE_TYPES.finding, findingSchema)
export const evidenceEventSchema = eventSchema(MESSAGE_TYPES.evidence, evidenceManifestSchema)
export const healthEventSchema = eventSchema(MESSAGE_TYPES.health, healthSchema)
export const telemetryEventSchema = eventSchema(MESSAGE_TYPES.telemetry, telemetrySchema)
export const cfgZonesEventSchema = eventSchema(MESSAGE_TYPES.cfgZones, zonesConfigSchema)
export const cfgRulesEventSchema = eventSchema(MESSAGE_TYPES.cfgRules, rulesConfigSchema)
export const cfgAckEventSchema = eventSchema(MESSAGE_TYPES.cfgAck, cfgAckSchema)
export const cfgReleaseEventSchema = eventSchema(MESSAGE_TYPES.cfgRelease, releaseConfigSchema)
export const updateEventSchema = eventSchema(MESSAGE_TYPES.update, updateStatusSchema)
export const ptzRequestEventSchema = eventSchema(MESSAGE_TYPES.ptzReq, ptzRequestSchema)
export const ptzResponseEventSchema = eventSchema(MESSAGE_TYPES.ptzRes, ptzResponseSchema)
export const liveStartRequestEventSchema = eventSchema(MESSAGE_TYPES.liveStartReq, liveStartRequestSchema)
export const liveStartResponseEventSchema = eventSchema(MESSAGE_TYPES.liveStartRes, liveStartResponseSchema)
export const liveStopRequestEventSchema = eventSchema(MESSAGE_TYPES.liveStopReq, liveStopRequestSchema)
export const liveStopResponseEventSchema = eventSchema(MESSAGE_TYPES.liveStopRes, liveStopResponseSchema)
export const snapshotRequestEventSchema = eventSchema(MESSAGE_TYPES.snapshotReq, snapshotRequestSchema)
export const snapshotResponseEventSchema = eventSchema(MESSAGE_TYPES.snapshotRes, snapshotResponseSchema)
export const configApplyRequestEventSchema = eventSchema(MESSAGE_TYPES.configApplyReq, configApplyRequestSchema)
export const configApplyResponseEventSchema = eventSchema(MESSAGE_TYPES.configApplyRes, configApplyResponseSchema)

export const evidenceFetchRequestEventSchema = eventSchema(MESSAGE_TYPES.evidenceFetchReq, evidenceFetchRequestSchema)
export const evidenceFetchResponseEventSchema = eventSchema(MESSAGE_TYPES.evidenceFetchRes, evidenceFetchResponseSchema)

export const mlacRequestEventSchema = eventSchema(MESSAGE_TYPES.mlacReq, mlacRequestSchema)
export const mlacResponseEventSchema = eventSchema(MESSAGE_TYPES.mlacRes, mlacResponseSchema)

const COMMAND_SCHEMAS = {
  'ptz': { req: ptzRequestEventSchema, res: ptzResponseEventSchema },
  'live.start': { req: liveStartRequestEventSchema, res: liveStartResponseEventSchema },
  'live.stop': { req: liveStopRequestEventSchema, res: liveStopResponseEventSchema },
  'snapshot': { req: snapshotRequestEventSchema, res: snapshotResponseEventSchema },
  'config.apply': { req: configApplyRequestEventSchema, res: configApplyResponseEventSchema },
  'evidence.fetch': { req: evidenceFetchRequestEventSchema, res: evidenceFetchResponseEventSchema },
  'mlac': { req: mlacRequestEventSchema, res: mlacResponseEventSchema },
} as const satisfies Record<AnyCommandName, { req: z.ZodType, res: z.ZodType }>

const KIND_SCHEMAS = {
  state: stateEventSchema,
  inventory: inventoryEventSchema,
  obs: observationsEventSchema,
  finding: findingEventSchema,
  evidence: evidenceEventSchema,
  health: healthEventSchema,
  tel: telemetryEventSchema,
  cfg_zones: cfgZonesEventSchema,
  cfg_rules: cfgRulesEventSchema,
  cfg_ack: cfgAckEventSchema,
  cfg_release: cfgReleaseEventSchema,
  update: updateEventSchema,
} as const

/** Envelope schema for a parsed topic, so ingestion can pick the schema from the topic. */
export function eventSchemaForTopic(kind: TopicKind, name?: AnyCommandName): z.ZodType | null {
  if (kind === 'cmd_req') return name === undefined ? null : COMMAND_SCHEMAS[name].req
  if (kind === 'cmd_res') return name === undefined ? null : COMMAND_SCHEMAS[name].res
  return KIND_SCHEMAS[kind]
}

/** Build the Will event of an edge. Sequence 0 is reserved for it. */
export function makeWillEvent(pointId: string): CloudEvent<Will> {
  return makeEvent<Will>({
    type: MESSAGE_TYPES.state,
    source: edgeSource(pointId),
    seq: 0,
    data: { online: false, reason: 'connection_lost' },
  })
}

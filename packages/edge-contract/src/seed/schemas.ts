// DEVELOPMENT ONLY. Schemas of the "seed bundle": a folder that a simulator writes and the app imports once into its
// development database (ADR 0025). It stands for what the cloud database would hold after a month of operation. It is not
// part of the edge to cloud protocol and a real edge never sends it. It stays as the development history.
//
// Format: `manifest.json` plus NDJSON files (one JSON object per line). The app waits for `complete: true`.
// PRIVACY: reviewers and actors are application users (test users of the development IdP), never workers.
// No schema has a field for the identity of a person or a tracking id.
import { z } from 'zod'
import { pointIdSchema } from './../ids.ts'
import { isoTimeSchema } from './../envelope.ts'
import { findingSchema, healthSchema, telemetrySchema } from './../messages.ts'
import { inventorySchema, observationsSchema } from './../inventory.ts'
import { pointIdOfCamera } from './../ids.ts'

// Values copied from apps/web/layers/tower/shared/tower.ts. This package must not import from apps/.
export const REVIEW_STATUSES = ['pending', 'confirmed', 'dismissed', 'escalated'] as const
export const DISMISS_REASONS = ['false_positive', 'duplicate', 'outside_zone', 'other'] as const
export const PRESERVE_REASONS = ['incident', 'investigation', 'legal_request'] as const
export const ESCALATION_TARGETS = ['HSS BHP · Supervisor de turno', 'HSS BHP · Jefe de área', 'EPCM · Supervisor de frente'] as const
export const SEED_INCIDENT_COMPONENTS = ['link', 'energy', 'edge', 'camera', 'platform'] as const
export const INCIDENT_STATUSES = ['open', 'assigned', 'resolved'] as const
export const OUTAGE_CAUSES = ['link', 'energy', 'edge', 'maintenance'] as const
export const AUDIT_RESULTS = ['ok', 'denied'] as const

export const SEED_VERSION = 1
/** Most lines of `scopes.ndjson` (one per development user). */
export const SEED_MAX_SCOPES = 100
/** Most points in one scope line (the fleet has at most 10 points, ALC-03). */
export const SEED_MAX_SCOPE_POINTS = 10
export const SEED_TIME_ZONE = 'America/Santiago'

const text = (max: number) => z.string().max(max)
const label = (max: number) => z.string().trim().min(1).max(max)

/** An application user (development IdP test user). Same shape as `UserRef` of the app. */
export const seedUserSchema = z.strictObject({
  sub: z.string().min(1).max(128),
  name: label(120),
  initials: z.string().min(1).max(4).optional(),
})
export type SeedUser = z.infer<typeof seedUserSchema>

// ---------------------------------------------------------------- manifest
export const seedCountsSchema = z.strictObject({
  inventory: z.number().int().min(0).max(100),
  findings: z.number().int().min(0).max(10_000_000),
  observations: z.number().int().min(0).max(10_000_000),
  outages: z.number().int().min(0).max(1_000_000),
  telemetry: z.number().int().min(0).max(10_000_000),
  incidents: z.number().int().min(0).max(1_000_000),
  maintenance: z.number().int().min(0).max(1_000_000),
  audit: z.number().int().min(0).max(10_000_000),
  /** `health.ndjson` is optional: the key is missing when the file is. */
  health: z.number().int().min(0).max(10_000_000).optional(),
  /** `scopes.ndjson` is optional: the key is missing when the file is. */
  scopes: z.number().int().min(0).max(SEED_MAX_SCOPES).optional(),
})

export const seedManifestSchema = z.strictObject({
  seedVersion: z.literal(SEED_VERSION),
  generatedAt: isoTimeSchema,
  /** The instant the history ends. The app shifts nothing: the dates are absolute. */
  now: isoTimeSchema,
  windowDays: z.number().int().min(1).max(60),
  /** Seed of the generator. The same seed gives the same bundle. */
  seed: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  timeZone: z.literal(SEED_TIME_ZONE),
  points: z.array(pointIdSchema).min(1).max(20),
  counts: seedCountsSchema,
  /** Written last. A manifest without `complete: true` means the writer has not finished. */
  complete: z.literal(true).optional(),
}).superRefine((value, ctx) => {
  if (Date.parse(value.now) < Date.parse(value.generatedAt) - 86_400_000 * 366) {
    ctx.addIssue({ code: 'custom', message: 'now is too far before generatedAt', path: ['now'] })
  }
  if (new Set(value.points).size !== value.points.length) {
    ctx.addIssue({ code: 'custom', message: 'duplicate point', path: ['points'] })
  }
})
export type SeedManifest = z.infer<typeof seedManifestSchema>

/** `true` only for a valid manifest whose writer set `complete: true`. */
export function isSeedReady(manifest: SeedManifest): boolean {
  return manifest.complete === true
}

// ---------------------------------------------------------------- inventory.ndjson
/** One line is the `inventory` message data of a point. */
export const seedInventorySchema = inventorySchema
export type SeedInventory = z.infer<typeof seedInventorySchema>

// ---------------------------------------------------------------- findings.ndjson
export const seedReviewSchema = z.strictObject({
  status: z.enum(REVIEW_STATUSES),
  decidedAt: isoTimeSchema.nullable(),
  decidedBy: seedUserSchema.nullable(),
  reason: z.enum(DISMISS_REASONS).nullable(),
  note: text(1000).nullable(),
  escalatedTo: z.enum(ESCALATION_TARGETS).nullable(),
}).superRefine((value, ctx) => {
  const decided = value.status !== 'pending'
  if (decided !== (value.decidedAt !== null) || decided !== (value.decidedBy !== null)) {
    ctx.addIssue({ code: 'custom', message: 'decidedAt and decidedBy are set only when a decision exists', path: ['decidedAt'] })
  }
  if ((value.status === 'dismissed') !== (value.reason !== null)) {
    ctx.addIssue({ code: 'custom', message: 'reason is set only when the finding is dismissed', path: ['reason'] })
  }
  if ((value.status === 'escalated') !== (value.escalatedTo !== null)) {
    ctx.addIssue({ code: 'custom', message: 'escalatedTo is set only when the finding is escalated', path: ['escalatedTo'] })
  }
})
export type SeedReview = z.infer<typeof seedReviewSchema>

export const seedPreservedSchema = z.strictObject({
  reason: z.enum(PRESERVE_REASONS),
  at: isoTimeSchema,
  by: seedUserSchema,
})

/**
 * Flat record: every field of the contract `finding` (with `location`, `groupSize` and the versions required)
 * plus the history the cloud stored. There is no latency field: the app computes it from `capturedAt` and `publishedAt`.
 */
export const seedFindingSchema = findingSchema.safeExtend({
  location: z.strictObject({ x: z.number().min(-10_000).max(10_000), y: z.number().min(-10_000).max(10_000) }),
  groupSize: z.number().int().min(1).max(20),
  modelVersion: z.string().min(1).max(40),
  rulesVersion: z.string().min(1).max(40),
  /** When the edge detected the finding (shortly after `capturedAt`). A queued finding keeps this time. */
  detectedAt: isoTimeSchema,
  /** When the cloud published it to the users. `null` means it is still queued. */
  publishedAt: isoTimeSchema.nullable(),
  queuedLocally: z.boolean(),
  evidenceComplete: z.boolean(),
  review: seedReviewSchema,
  preserved: seedPreservedSchema.nullable(),
}).superRefine((value, ctx) => {
  if (Date.parse(value.detectedAt) < Date.parse(value.capturedAt)) {
    ctx.addIssue({ code: 'custom', message: 'detectedAt is before capturedAt', path: ['detectedAt'] })
  }
  if (value.publishedAt !== null && Date.parse(value.publishedAt) < Date.parse(value.detectedAt)) {
    ctx.addIssue({ code: 'custom', message: 'publishedAt is before detectedAt', path: ['publishedAt'] })
  }
})
export type SeedFinding = z.infer<typeof seedFindingSchema>

// ---------------------------------------------------------------- observations.ndjson
/** One line is the `observations` message data of one zone and one hour. */
export const seedObservationsSchema = observationsSchema
export type SeedObservations = z.infer<typeof seedObservationsSchema>

// ---------------------------------------------------------------- outages.ndjson
export const seedOutageSchema = z.strictObject({
  pointId: pointIdSchema,
  start: isoTimeSchema,
  /** `null` means the outage is ongoing. */
  end: isoTimeSchema.nullable(),
  cause: z.enum(OUTAGE_CAUSES),
  note: text(500),
}).superRefine((value, ctx) => {
  if (value.end !== null && Date.parse(value.end) <= Date.parse(value.start)) {
    ctx.addIssue({ code: 'custom', message: 'end is not after start', path: ['end'] })
  }
})
export type SeedOutage = z.infer<typeof seedOutageSchema>

// ---------------------------------------------------------------- telemetry.ndjson
export const seedTelemetrySchema = telemetrySchema.extend({ pointId: pointIdSchema })
export type SeedTelemetry = z.infer<typeof seedTelemetrySchema>

// ---------------------------------------------------------------- health.ndjson
export const seedHealthSchema = healthSchema.safeExtend({ pointId: pointIdSchema }).superRefine((value, ctx) => {
  if (value.cameraId !== null && pointIdOfCamera(value.cameraId) !== value.pointId) {
    ctx.addIssue({ code: 'custom', message: 'cameraId is not in pointId', path: ['cameraId'] })
  }
})
export type SeedHealth = z.infer<typeof seedHealthSchema>

// ---------------------------------------------------------------- incidents.ndjson
/** Stored fields of the app `Incident`. The app computes `pointName`, `componentLabel`, `slaBreached` and `slaAtRisk`. */
export const seedIncidentSchema = z.strictObject({
  id: z.string().min(1).max(64),
  pointId: pointIdSchema,
  component: z.enum(SEED_INCIDENT_COMPONENTS),
  title: label(200),
  note: text(1000).optional(),
  openedAt: isoTimeSchema,
  status: z.enum(INCIDENT_STATUSES),
  resolvedAt: isoTimeSchema.nullable(),
  rootCause: text(500).nullable(),
  correctiveAction: text(500).nullable(),
  assignee: seedUserSchema.nullable(),
  sla: z.strictObject({
    responseMinutes: z.number().int().min(0).max(100_000),
    resolutionMinutes: z.number().int().min(0).max(1_000_000),
    responseDueAt: isoTimeSchema,
    resolutionDueAt: isoTimeSchema,
    proposal: z.boolean(),
    tbdId: z.string().max(20),
  }).optional(),
}).superRefine((value, ctx) => {
  if ((value.status === 'resolved') !== (value.resolvedAt !== null)) {
    ctx.addIssue({ code: 'custom', message: 'resolvedAt is set only when the incident is resolved', path: ['resolvedAt'] })
  }
})
export type SeedIncident = z.infer<typeof seedIncidentSchema>

// ---------------------------------------------------------------- maintenance.ndjson
/** Same fields as the app `Maintenance`. */
export const seedMaintenanceSchema = z.strictObject({
  id: z.string().min(1).max(64),
  pointId: pointIdSchema,
  kind: label(40),
  title: label(200),
  start: isoTimeSchema,
  end: isoTimeSchema,
  impact: text(500),
  status: label(40),
  excludedFromAvailability: z.boolean(),
}).refine(value => Date.parse(value.end) > Date.parse(value.start), { message: 'end is not after start', path: ['end'] })
export type SeedMaintenance = z.infer<typeof seedMaintenanceSchema>

// ---------------------------------------------------------------- audit.ndjson
/** Same fields as the app audit entry. The actor is an application user (PR-4). */
export const seedAuditSchema = z.strictObject({
  id: z.string().min(1).max(64),
  at: isoTimeSchema,
  action: z.string().regex(/^[a-z_.]{2,40}$/),
  user: seedUserSchema,
  role: z.string().min(1).max(80),
  target: z.strictObject({
    kind: label(40),
    id: label(128),
    code: z.string().max(40).optional(),
    version: z.number().int().min(0).max(1_000_000_000).optional(),
  }).nullable(),
  reason: text(500).nullable(),
  result: z.enum(AUDIT_RESULTS),
})
export type SeedAudit = z.infer<typeof seedAuditSchema>

// ---------------------------------------------------------------- scopes.ndjson
/**
 * Initial point scope of one development user. Optional file. It is the only source of a seed scope: the app never
 * derives a scope from the text of an audit line. The app applies it only as an initial development scope: it checks
 * the points against the inventory, never widens the default scope policy, and a scope set by an administrator wins.
 */
export const seedScopeSchema = z.strictObject({
  sub: z.string().min(1).max(128),
  pointScope: z.union([
    z.literal('all'),
    z.array(pointIdSchema).min(1).max(SEED_MAX_SCOPE_POINTS),
  ]),
}).superRefine((value, ctx) => {
  if (Array.isArray(value.pointScope) && new Set(value.pointScope).size !== value.pointScope.length) {
    ctx.addIssue({ code: 'custom', message: 'duplicate point', path: ['pointScope'] })
  }
})
export type SeedScope = z.infer<typeof seedScopeSchema>

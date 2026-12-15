// Pure mappers between the memory of the tower layer and the rows of schema `tower` (docs/dashboards/tower/09_modelo_de_datos.md).
// No database access here: the writers (writers.ts) and the loader (load.ts) use these functions, and rows.spec.ts tests them.
//
// Rules (ADR 0025 section 5):
// - Instants go to SQL as ISO 8601 UTC text (`instant()`), never as a `Date`. They come back as a `Date` and leave this
//   file as ISO text again (`toIso`). A seed instant without milliseconds (`...45Z`) comes back as `...45.000Z`: the same
//   instant in the canonical form of `Date.prototype.toISOString`.
// - Ids go unchanged. SQL Server returns a `uniqueidentifier` in upper case: `guid()` puts it back in lower case.
// - A JSON column is `JSON.stringify` of the validated object. Reading it parses and validates it with Zod.
// - Every read decoder returns null for a row that fails its schema. The loader counts and logs it, never crashes.
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { cameraIdSchema, inventorySchema, occupancySchema, pointIdSchema } from '@gchub/edge-contract'
import { sql } from 'kysely'
import type { RawBuilder } from 'kysely'
import type { Health, Inventory, Observations } from '@gchub/edge-contract'
import { z } from 'zod'
import type {
  NewAppUser,
  NewAuditEntry,
  NewCamera,
  NewCameraSnapshot,
  NewEdgeRelease,
  NewEventRule,
  NewEvidenceExport,
  NewFinding,
  NewFindingEvidence,
  NewFindingPreservation,
  NewFindingReview,
  NewFindingTrace,
  NewHealthEvent,
  NewIncident,
  NewMaintenance,
  NewObservationPeriod,
  NewOutage,
  NewPoint,
  NewReportRequest,
  NewReportScheduleVersion,
  NewSeedImport,
  NewSnapshotReceipt,
  NewTelemetrySample,
  NewUserScope,
  NewUserScopePoint,
  NewZone,
  NewZoneDraft,
  NewZoneVersion,
} from '~~/server/database/schema'
import type { DatasetZone } from '../../../shared/tower-compute'
import { HOUR, localParts, shiftOf } from '../../../shared/tower-compute'
import type { FindingReview, Incident, Maintenance, TelemetrySample, TraceEntry, UserRef } from '../../../shared/tower'
import {
  CONDITIONS,
  DISMISS_REASONS,
  EVENT_TYPE_IDS,
  INCIDENT_COMPONENT_LABELS,
  INCIDENT_COMPONENTS,
  REVIEW_STATUSES,
  SEVERITIES,
  SHIFTS,
  ZONE_KIND_LABELS,
  ZONE_KINDS,
} from '../../../shared/tower'
import type { EventRule, Zone, ZoneVersion } from '../../../shared/tower-config'
import { exporterRoleLabel } from '../../../shared/tower-evidence'
import type { EdgeRelease } from '../../../shared/tower-releases'
import { RELEASE_ERROR_CODES, RELEASE_PHASES, RELEASE_STATUSES } from '../../../shared/tower-releases'
import type { Report, ReportSchedule } from '../../../shared/tower-reports'
import { DELIVERIES, REPORT_FORMATS, REPORT_TYPES } from '../../../shared/tower-reports'
import type { DataSource, EvidenceExpectation, EvidenceRecord, KnownUser, StoredAudit, StoredFinding, StoredHealth, StoredIncident, StoredOutage } from '../../store/store'
import type { AuditEntry } from '../../utils/tower-data'
import type {
  BucketUpsertChange,
  EvidenceRecordChange,
  HealthAddedChange,
  InventorySetChange,
  PreservedAddedChange,
  ReportScheduleSetChange,
  SeedInfoChange,
  ZonesDraftSetChange,
} from '../port'

type EvidenceKind = 'thumbnail' | 'clip'
export const EVIDENCE_KINDS: readonly EvidenceKind[] = ['thumbnail', 'clip']

// ---------------------------------------------------------------- values

/**
 * A change that no retry can write: its data breaks a rule of the mapping (a time that is not a time, a file outside
 * the evidence folder, an export id with a wrong shape) or a first-wins rule of a table. The commit writes nothing.
 * A caller that retries failed commits (the ingest chain) treats it like a data error of SQL Server, not as transient.
 */
export class TowerPersistenceDataError extends Error {
  constructor(reason: string) {
    super(`persistence_data_error: ${reason}`)
    this.name = 'TowerPersistenceDataError'
  }
}

/** Canonical ISO 8601 UTC text of an instant. Throws on a text that is not a time: the commit fails, nothing is written. */
export function instant(text: string): string {
  const ms = Date.parse(text)
  if (Number.isNaN(ms)) throw new TowerPersistenceDataError('invalid_instant')
  return new Date(ms).toISOString()
}

export function nullableInstant(text: string | null | undefined): string | null {
  return text === null || text === undefined ? null : instant(text)
}

/**
 * An instant as a parameter in a comparison with a `datetime2` column: the ISO text goes as an `nvarchar` parameter
 * (SQL Server converts the parameter, not the column, so the index stays usable). Typed as the column reads (`Date`).
 */
export const atParam = (iso: string): RawBuilder<Date> => sql<Date>`${instant(iso)}`

/** ISO text of a value that the driver returns for a `datetime2` column. */
export const toIso = (value: Date): string => value.toISOString()

/** Lower-case id of a `uniqueidentifier` column (SQL Server returns upper case). */
export const guid = (value: string): string => value.toLowerCase()

/** `YYYY-MM-DD` of the local day (America/Santiago) of an instant: the `local_date` column. */
export function localDateOf(ms: number): string {
  const p = localParts(ms)
  return `${String(p.year).padStart(4, '0')}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`
}

/**
 * Cuts a text to `max` UTF-16 code units (the length of an `nvarchar(n)` column). Never cuts an emoji in half: a lone
 * high surrogate at the end goes too. Data model 7.1: names of the IdP have no limit, the columns do.
 */
export function cut(text: string, max: number): string {
  if (text.length <= max) return text
  const head = text.slice(0, max)
  const last = head.charCodeAt(head.length - 1)
  return last >= 0xD800 && last <= 0xDBFF ? head.slice(0, -1) : head
}

/** Columns of a user reference: the name is cut to its column (120), the initials to 4. */
export function userColumns(user: UserRef): { sub: string, name: string, initials: string } {
  return { sub: user.sub, name: cut(user.name, 120), initials: cut(user.initials, 4) }
}

const json = (value: unknown): string => JSON.stringify(value)

/**
 * Path of a file under the evidence folder, relative to it (`stored_path`). Throws when the file is outside the folder
 * or the folder is not configured: the commit fails, the database never keeps an absolute path.
 */
export function relativeStoredPath(evidenceDir: string | null, file: string): string {
  if (!evidenceDir) throw new TowerPersistenceDataError('evidence_dir_not_configured')
  const rel = relative(resolve(evidenceDir), resolve(file))
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) throw new TowerPersistenceDataError('evidence_path_outside_folder')
  return rel.split(sep).join('/')
}

/** Absolute path of a stored file, or null when the relative path leaves the evidence folder (refused, never followed). */
export function absoluteStoredPath(evidenceDir: string, stored: string): string | null {
  const root = resolve(evidenceDir)
  const file = resolve(join(root, stored))
  return file.startsWith(root + sep) ? file : null
}

// ---------------------------------------------------------------- memory -> rows (writers)

export function pointRow(change: InventorySetChange): NewPoint {
  const d = change.data
  return {
    point_id: d.pointId,
    name: d.name,
    front: d.front,
    activation: d.activation,
    activated_at: nullableInstant(d.activatedAt),
    lat: d.location.lat,
    lon: d.location.lon,
    software_version: d.softwareVersion,
    model_version: d.modelVersion,
    rules_version: d.rulesVersion,
    zones_version: d.zonesVersion,
    inventory_doc: json(d),
    received_at: instant(change.at),
    source: change.source,
  }
}

/** The column `role` keeps the role of the camera in contract v2 (ADR 0024): `panoramic` or `ptz`. */
export function cameraRows(change: InventorySetChange): NewCamera[] {
  return change.data.cameras.map((c): NewCamera => ({ camera_id: c.cameraId, point_id: change.pointId, code: c.code, role: c.role, label: c.label, in_inventory: true, source: change.source }))
}

/** Every zone of the point that the store keeps after the inventory. `in_inventory`: the inventory lists it. */
export function zoneRows(change: InventorySetChange): NewZone[] {
  const current = new Set(change.data.zones.map(z => z.zoneId))
  return change.zones.map(z => zoneRow(z, current.has(z.id), change.source))
}

export function zoneRow(z: DatasetZone, inInventory: boolean, source: DataSource): NewZone {
  return {
    zone_id: z.id,
    point_id: z.pointId,
    name: z.name,
    kind: z.kind,
    polygon: json(z.polygon),
    camera_ids: json(z.cameraIds),
    active_event_type_ids: json(z.activeEventTypeIds),
    published_version: z.publishedVersion,
    in_inventory: inInventory,
    source,
  }
}

export function findingRow(f: StoredFinding, eventId: string | null = null): NewFinding {
  const capturedMs = Date.parse(f.capturedAt)
  return {
    finding_id: f.id,
    code: f.code,
    event_type_id: f.typeId,
    severity: f.severity,
    point_id: f.pointId,
    zone_id: f.zoneId,
    camera_id: f.cameraId,
    captured_at: instant(f.capturedAt),
    detected_at: instant(f.detectedAt),
    published_at: nullableInstant(f.publishedAt),
    latency_seconds: f.latencySeconds,
    published_on_time: f.publishedOnTime,
    queued_locally: f.queuedLocally,
    shift: f.shift,
    local_date: localDateOf(capturedMs),
    condition: f.condition,
    confidence: f.confidence,
    model_version: f.modelVersion,
    rules_version: f.rulesVersion,
    location_x: f.location.x,
    location_y: f.location.y,
    location_lat: f.location.lat,
    location_lon: f.location.lon,
    location_estimated: f.locationEstimated,
    group_size: f.groupSize,
    clip_seconds: f.evidence.clipSeconds,
    evidence_complete: f.evidence.complete,
    boxes: json(f.evidence.boxes),
    frame_width: f.frame?.width ?? null,
    frame_height: f.frame?.height ?? null,
    // The path of the person during the episode, normalized (ADR 0034). Null when the finding has none.
    path: f.path && f.path.length > 0 ? json(f.path) : null,
    closed_at: nullableInstant(f.closedAt),
    live_received_at: f.live ? new Date(f.live.receivedMs).toISOString() : null,
    live_captured_at_edge: nullableInstant(f.live?.capturedAtEdge ?? null),
    live_clock_skew_seconds: f.live?.clockSkewSeconds ?? null,
    live_zone_source: f.live?.zoneSource ?? null,
    // The CloudEvent id of the live message that opened the finding (`FindingAddedChange`). Null for the seed.
    event_id: eventId,
    source: f.source,
  }
}

/** A decision (`finding_review`). Null for a pending review: "pending" is the absence of a row. */
export function reviewRow(findingId: string, review: FindingReview, source: 'seed' | 'user'): NewFindingReview | null {
  if (review.status === 'pending' || review.decidedAt === null || review.decidedBy === null) return null
  const by = userColumns(review.decidedBy)
  return {
    finding_id: findingId,
    status: review.status,
    decided_at: instant(review.decidedAt),
    decided_by_sub: by.sub,
    decided_by_name: by.name,
    decided_by_initials: by.initials,
    reason: review.reason,
    note: review.note,
    escalated_to: review.escalatedTo,
    source,
  }
}

export function seedPreservationRow(f: StoredFinding): NewFindingPreservation | null {
  if (!f.preservation) return null
  return preservationRow({ kind: 'preserved.added', findingId: f.id, reason: f.preservation.reason, at: f.preservation.at, by: f.preservation.by }, 'seed')
}

export function preservationRow(change: PreservedAddedChange, source: 'seed' | 'user'): NewFindingPreservation {
  const by = userColumns(change.by)
  return { finding_id: change.findingId, reason: change.reason, at: instant(change.at), by_sub: by.sub, by_name: by.name, by_initials: by.initials, source }
}

export function traceRow(findingId: string, entry: TraceEntry): NewFindingTrace {
  const { actor } = entry
  return {
    finding_id: findingId,
    step: entry.step,
    label: entry.label,
    at: instant(entry.at),
    actor_kind: actor.kind,
    actor_id: actor.id ?? null,
    actor_sub: actor.sub ?? null,
    actor_name: actor.name === undefined ? null : cut(actor.name, 120),
    actor_initials: actor.initials === undefined ? null : cut(actor.initials, 4),
    detail: entry.detail === undefined ? null : json(entry.detail),
    source: 'user',
  }
}

/**
 * The rows of one evidence record (one per kind that the record names) and the kinds it no longer names (their rows
 * go). `uploading` is ephemeral and has no column.
 */
export function evidenceRows(change: EvidenceRecordChange, evidenceDir: string | null): { rows: NewFindingEvidence[], absent: EvidenceKind[] } {
  const rows: NewFindingEvidence[] = []
  const absent: EvidenceKind[] = []
  for (const kind of EVIDENCE_KINDS) {
    const announced = change.announced.includes(kind)
    const expected = change.expected[kind]
    const stored = change.stored[kind]
    if (!announced && !expected && !stored) {
      absent.push(kind)
      continue
    }
    rows.push({
      finding_id: change.findingId,
      kind,
      announced,
      expected_sha256: expected?.sha256 ?? null,
      expected_bytes: expected?.bytes ?? null,
      expected_source: expected?.source ?? null,
      duration_ms: expected?.durationMs ?? null,
      render: expected?.render ? json(expected.render) : null,
      stored_path: stored ? relativeStoredPath(evidenceDir, stored.file) : null,
      stored_at: stored ? instant(stored.at) : null,
      source: 'live',
    })
  }
  return { rows, absent }
}

export function observationRow(change: BucketUpsertChange): NewObservationPeriod {
  const p = change.period
  const startMs = Date.parse(p.start)
  const hourMs = Math.floor(startMs / HOUR) * HOUR
  return {
    zone_id: change.zoneId,
    period_start: instant(p.start),
    period_end: instant(p.end),
    point_id: change.pointId,
    hour_start: new Date(hourMs).toISOString(),
    shift: shiftOf(hourMs),
    condition: p.condition,
    observations: p.observations,
    compliant: p.compliant,
    no_helmet: p.noHelmet,
    no_vest: p.noVest,
    data_gap: p.dataGap,
    // The anonymous occupancy grid of the period (ADR 0034): counts per cell, never an id or a path.
    occupancy: p.occupancy ? json(p.occupancy) : null,
    source: p.source,
  }
}

export function outageRow(o: StoredOutage): NewOutage {
  return { outage_id: o.id, point_id: o.pointId, start_at: instant(o.start), end_at: nullableInstant(o.end), cause: o.cause, note: o.note, source: o.source }
}

export function healthRow(change: HealthAddedChange): NewHealthEvent {
  const h = change.health
  return {
    event_id: change.eventId,
    point_id: h.pointId,
    component: h.component,
    camera_id: h.cameraId,
    status: h.status,
    reason: h.reason,
    observed_at: instant(h.observedAt),
    source: h.source,
  }
}

export function sampleRow(pointId: string, s: TelemetrySample, source: DataSource): NewTelemetrySample {
  const atMs = Date.parse(s.at)
  return {
    point_id: pointId,
    minute_start: new Date(Math.floor(atMs / 60_000) * 60_000).toISOString(),
    at: instant(s.at),
    no_data: s.noData,
    reason: s.reason ?? null,
    battery_soc_pct: s.batterySocPct,
    solar_w: s.solarW,
    load_w: s.loadW,
    link_type: s.linkType,
    link_latency_ms: s.linkLatencyMs,
    edge_temp_c: s.edgeTempC,
    inference_fps: s.inferenceFps,
    cameras_online: s.camerasOnline,
    link_tx_kb: s.linkTxKb,
    storage_used_pct: s.storageUsedPct,
    source,
    cpu_pct: s.cpuPct,
    gpu_pct: s.gpuPct,
    frames_video: s.framesVideo,
    frames_analyzed: s.framesAnalyzed,
    inference_ms: s.inferenceMs,
  }
}

export function maintenanceRow(m: Maintenance): NewMaintenance {
  return {
    maintenance_id: m.id,
    point_id: m.pointId,
    kind: m.kind,
    title: m.title,
    start_at: instant(m.start),
    end_at: instant(m.end),
    impact: m.impact,
    status: m.status,
    excluded_from_availability: m.excludedFromAvailability,
    source: 'seed',
  }
}

/** `source`: `seed` (history), `user` (P5) or `live` (automatic, from live health, with its `healthKey`). */
export function incidentRow(i: StoredIncident, healthKey: string | null, source: 'seed' | 'user' | 'live'): NewIncident {
  const assignee = i.assignee ? userColumns(i.assignee) : null
  return {
    incident_id: i.id,
    point_id: i.pointId,
    component: i.component,
    title: i.title,
    note: i.note ?? null,
    opened_at: instant(i.openedAt),
    status: i.status,
    resolved_at: nullableInstant(i.resolvedAt),
    root_cause: i.rootCause,
    corrective_action: i.correctiveAction,
    assignee_sub: assignee?.sub ?? null,
    assignee_name: assignee?.name ?? null,
    assignee_initials: assignee?.initials ?? null,
    sla_response_minutes: i.sla.responseMinutes,
    sla_resolution_minutes: i.sla.resolutionMinutes,
    response_due_at: instant(i.sla.responseDueAt),
    resolution_due_at: instant(i.sla.resolutionDueAt),
    sla_proposal: i.sla.proposal,
    sla_tbd_id: i.sla.tbdId,
    health_key: healthKey,
    source,
  }
}

export function auditRow(entry: AuditEntry | StoredAudit, source: 'seed' | 'user'): NewAuditEntry {
  const user = userColumns(entry.user)
  const target = entry.target as AuditEntry['target']
  return {
    audit_id: entry.id,
    at: instant(entry.at),
    action: entry.action,
    user_sub: user.sub,
    user_name: user.name,
    user_initials: user.initials,
    role: cut(entry.role, 200),
    target_kind: target?.kind ?? null,
    target_id: target?.id ?? null,
    target_code: target?.code ?? null,
    target_version: target?.version ?? null,
    export_id: target?.exportId ?? null,
    verification_code: target?.verificationCode ?? null,
    reason: entry.reason,
    result: entry.result,
    source,
  }
}

const EXPORT_ID = /^EXP-(\d{4})-(\d{6,9})$/

/**
 * The export register row (ADR 0021) of an `evidence_export` audit entry with an export id, in the same transaction as
 * the entry. Null for any other entry. The role is the label of the file (`exporterRoleLabel`), never the name.
 */
export function exportRow(entry: AuditEntry): NewEvidenceExport | null {
  const t = entry.target
  if (entry.action !== 'evidence_export' || entry.result !== 'ok' || !t?.exportId || !t.verificationCode || t.kind !== 'finding') return null
  const match = EXPORT_ID.exec(t.exportId)
  if (!match) throw new TowerPersistenceDataError('invalid_export_id')
  const by = userColumns(entry.user)
  return {
    export_id: t.exportId,
    local_year: Number(match[1]),
    sequence: Number(match[2]),
    finding_id: t.id,
    exported_at: instant(entry.at),
    by_sub: by.sub,
    by_name: by.name,
    by_initials: by.initials,
    exporter_role: exporterRoleLabel(entry.role.split(',').map(r => r.trim())),
    reason: entry.reason ?? '',
    verification_code: t.verificationCode,
    audit_id: entry.id,
    source: 'user',
  }
}

export function appUserRow(u: KnownUser): NewAppUser {
  const user = userColumns(u)
  return { sub: user.sub, name: user.name, initials: user.initials, roles: json(u.roles), last_seen_at: nullableInstant(u.lastSeenAt), is_seed_actor: u.seed, source: u.seed ? 'seed' : 'user' }
}

export function scopeRows(sub: string, scope: 'all' | readonly string[], source: 'seed' | 'user', at: string): { scope: NewUserScope, points: NewUserScopePoint[] } {
  return {
    scope: { sub, source, all_points: scope === 'all', updated_at: instant(at) },
    points: scope === 'all' ? [] : [...new Set(scope)].map(pointId => ({ sub, source, point_id: pointId })),
  }
}

export function zoneVersionRow(v: ZoneVersion, zones: readonly Zone[] | null, source: 'system' | 'user'): NewZoneVersion {
  const by = userColumns(v.by)
  return {
    point_id: v.pointId,
    version: v.version,
    published_at: nullableInstant(v.publishedAt),
    by_sub: by.sub,
    by_name: by.name,
    by_initials: by.initials,
    reason: v.reason,
    status: v.status ?? null,
    changes: json(v.changes),
    zones: zones === null ? null : json(zones),
    source,
  }
}

/** One release of the edge (ADR 0028). The progress columns change with `release.progress`. */
export function releaseRow(r: EdgeRelease): NewEdgeRelease {
  const by = userColumns(r.by)
  return {
    release_id: r.releaseId,
    point_id: r.pointId,
    sequence: r.sequence,
    software_version: r.softwareVersion,
    software_artifact: r.artifacts.software.name,
    software_sha256: r.artifacts.software.sha256,
    software_bytes: r.artifacts.software.bytes,
    model_version: r.modelVersion,
    model_artifact: r.artifacts.model.name,
    model_sha256: r.artifacts.model.sha256,
    model_bytes: r.artifacts.model.bytes,
    min_battery_pct: r.minBatteryPct,
    published_at: instant(r.publishedAt),
    by_sub: by.sub,
    by_name: by.name,
    by_initials: by.initials,
    reason: cut(r.reason, 500),
    status: r.status,
    phase: r.phase,
    progress_pct: r.progressPct,
    error_code: r.errorCode,
    updated_at: instant(r.updatedAt),
    source: 'user',
  }
}

export function zoneDraftRow(change: ZonesDraftSetChange, at: string): NewZoneDraft {
  const by = change.draftBy ? userColumns(change.draftBy) : null
  return { point_id: change.pointId, zones: json(change.zones), by_sub: by?.sub ?? null, by_name: by?.name ?? null, by_initials: by?.initials ?? null, updated_at: instant(at), source: 'user' }
}

export function eventRuleRow(rule: EventRule, position: number, at: string): NewEventRule {
  return {
    rule_id: rule.id,
    label: rule.label,
    severity: rule.severity,
    rule_text: rule.rule,
    min_confidence: rule.minConfidence,
    active: rule.active,
    requirement_ids: json(rule.requirementIds),
    params: rule.params ? json(rule.params) : null,
    is_draft: rule.draft === true,
    position,
    updated_at: instant(at),
    source: 'user',
  }
}

export function scheduleVersionRow(change: ReportScheduleSetChange): NewReportScheduleVersion {
  const s = change.schedule
  return {
    report_type: s.type,
    since: instant(change.since),
    time: s.time,
    time_zone: s.timeZone,
    language: s.language,
    recipients: json(s.recipients),
    publish_to_sharepoint: s.publishToSharePoint,
    active: s.active,
    tbd_id: s.tbdId ?? null,
    source: 'user',
  }
}

/** An on-demand report ("Generar ahora"). `dueAt`, `onDemand`, `sharepoint` and `tbdId` are fixed for it: not stored. */
export function reportRow(r: Report): NewReportRequest {
  return {
    report_id: r.id,
    report_type: r.type,
    label: r.label,
    period_from: nullableInstant(r.periodFrom),
    period_to: nullableInstant(r.periodTo),
    requested_at: instant(r.requestedAt ?? r.generatedAt ?? new Date(0).toISOString()),
    generated_at: nullableInstant(r.generatedAt),
    delivery: r.delivery,
    languages: json(r.languages),
    formats: json(r.formats),
    summary: r.summary ? json(r.summary) : null,
    source: 'user',
  }
}

export function snapshotRow(cameraId: string, file: string, at: string, evidenceDir: string | null): NewCameraSnapshot {
  return { camera_id: cameraId, stored_path: relativeStoredPath(evidenceDir, file), captured_at: instant(at), source: 'live' }
}

export function receiptRow(cameraId: string, at: string): NewSnapshotReceipt {
  return { camera_id: cameraId, received_at: instant(at), source: 'live' }
}

export function seedImportRow(change: SeedInfoChange): NewSeedImport {
  return {
    import_id: 1,
    seed_now: instant(change.now),
    generated_at: instant(change.generatedAt),
    seed: change.seed,
    window_days: change.windowDays,
    counts: json(change.counts),
    imported_at: instant(change.loadedAt),
  }
}

// ---------------------------------------------------------------- rows -> memory (loader)

/** Parses the text of a JSON column, then validates it. */
const jsonOf = <T extends z.ZodType>(schema: T) => z.string().transform((text, ctx) => {
  try {
    return JSON.parse(text) as unknown
  }
  catch {
    ctx.addIssue({ code: 'custom', message: 'invalid JSON' })
    return z.NEVER
  }
}).pipe(schema)

const date = z.date()
const iso = date.transform(toIso)
const isoOrNull = date.nullable().transform(d => (d === null ? null : toIso(d)))
const uuid = z.string().transform(guid)
const text = z.string()
const textOrNull = z.string().nullable()
const userRefOf = (sub: string, name: string, initials: string): UserRef => ({ sub, name, initials })

const boxesSchema = z.array(z.strictObject({ label: z.string(), kind: z.enum(['person', 'vehicle']), bbox: z.tuple([z.number(), z.number(), z.number(), z.number()]) })).max(100)
const vertexSchema = z.tuple([z.number(), z.number()])
const zoneSchema = z.strictObject({
  id: z.string(),
  pointId: z.string(),
  name: z.string(),
  kind: z.enum(ZONE_KINDS),
  kindLabel: z.string(),
  polygon: z.array(vertexSchema),
  cameraIds: z.array(z.string()),
  activeEventTypeIds: z.array(z.enum(EVENT_TYPE_IDS)),
  schedule: z.string(),
  publishedVersion: z.number(),
  draftVersion: z.number().nullable(),
  referenceImageUrl: z.string(),
})
const zonesSchema = z.array(zoneSchema).max(200)
const stringList = z.array(z.string()).max(1000)
const pathSchema = z.array(z.strictObject({ at: z.string(), x: z.number().min(0).max(1), y: z.number().min(0).max(1) })).max(600)
const renderSchema = z.strictObject({ boxes: boxesSchema, frame: z.strictObject({ width: z.number(), height: z.number() }) })

/** A stored inventory: the whole message (validated with the contract schema), its source and its time. */
export const pointDecoder = z.object({
  point_id: text,
  inventory_doc: jsonOf(inventorySchema),
  received_at: date,
  source: z.enum(['seed', 'live']),
}).transform((r): { data: Inventory, source: DataSource, atMs: number } | null => (r.inventory_doc.pointId === r.point_id ? { data: r.inventory_doc, source: r.source, atMs: r.received_at.getTime() } : null))

export const zoneDecoder = z.object({
  zone_id: text,
  point_id: text,
  name: text,
  kind: z.enum(ZONE_KINDS),
  polygon: jsonOf(z.array(vertexSchema).min(3).max(64)),
  camera_ids: jsonOf(stringList),
  active_event_type_ids: jsonOf(z.array(z.enum(EVENT_TYPE_IDS))),
  published_version: z.number().int(),
  in_inventory: z.boolean(),
}).transform((r): { zone: DatasetZone, inInventory: boolean } => ({
  inInventory: r.in_inventory,
  zone: {
    id: r.zone_id,
    pointId: r.point_id,
    name: r.name,
    kind: r.kind,
    kindLabel: ZONE_KIND_LABELS[r.kind],
    polygon: r.polygon,
    cameraIds: r.camera_ids,
    activeEventTypeIds: r.active_event_type_ids,
    schedule: 'always',
    publishedVersion: r.published_version,
  },
}))

export const PENDING_REVIEW: Readonly<FindingReview> = { status: 'pending', decidedAt: null, decidedBy: null, reason: null, note: null, escalatedTo: null }

export const reviewDecoder = z.object({
  finding_id: uuid,
  status: z.enum(REVIEW_STATUSES),
  decided_at: iso,
  decided_by_sub: text,
  decided_by_name: text,
  decided_by_initials: text,
  reason: z.enum(DISMISS_REASONS).nullable(),
  note: textOrNull,
  escalated_to: textOrNull,
  source: z.enum(['seed', 'user']),
}).transform(r => ({
  findingId: r.finding_id,
  source: r.source,
  review: { status: r.status, decidedAt: r.decided_at, decidedBy: userRefOf(r.decided_by_sub, r.decided_by_name, r.decided_by_initials), reason: r.reason, note: r.note, escalatedTo: r.escalated_to } satisfies FindingReview,
}))

export const preservationDecoder = z.object({
  finding_id: uuid,
  reason: text,
  at: iso,
  by_sub: text,
  by_name: text,
  by_initials: text,
  source: z.enum(['seed', 'user']),
}).transform(r => ({ findingId: r.finding_id, source: r.source, preservation: { reason: r.reason, at: r.at, by: userRefOf(r.by_sub, r.by_name, r.by_initials) } }))

export const findingDecoder = z.object({
  finding_id: uuid,
  code: z.string().regex(/^H-\d{1,6}$/),
  event_type_id: z.enum(EVENT_TYPE_IDS),
  severity: z.enum(SEVERITIES),
  point_id: text,
  zone_id: text,
  camera_id: text,
  captured_at: iso,
  detected_at: iso,
  published_at: isoOrNull,
  latency_seconds: z.number().int().nullable(),
  published_on_time: z.boolean().nullable(),
  queued_locally: z.boolean(),
  shift: z.enum(SHIFTS),
  condition: z.enum(CONDITIONS),
  confidence: z.number(),
  model_version: text,
  rules_version: text,
  location_x: z.number(),
  location_y: z.number(),
  location_lat: z.number(),
  location_lon: z.number(),
  location_estimated: z.boolean(),
  group_size: z.number().int(),
  clip_seconds: z.number().int(),
  evidence_complete: z.boolean(),
  boxes: jsonOf(boxesSchema),
  frame_width: z.number().int().nullable(),
  frame_height: z.number().int().nullable(),
  path: jsonOf(pathSchema).nullable(),
  closed_at: isoOrNull,
  live_received_at: date.nullable(),
  live_captured_at_edge: isoOrNull,
  live_clock_skew_seconds: z.number().int().nullable(),
  live_zone_source: z.enum(['event', 'default', 'unknown_zone']).nullable(),
  source: z.enum(['seed', 'live']),
}).transform((r): StoredFinding => ({
  id: r.finding_id,
  code: r.code,
  typeId: r.event_type_id,
  severity: r.severity,
  pointId: r.point_id,
  zoneId: r.zone_id,
  cameraId: r.camera_id,
  capturedAt: r.captured_at,
  detectedAt: r.detected_at,
  publishedAt: r.published_at,
  latencySeconds: r.latency_seconds,
  publishedOnTime: r.published_on_time,
  queuedLocally: r.queued_locally,
  shift: r.shift,
  condition: r.condition,
  confidence: r.confidence,
  modelVersion: r.model_version,
  rulesVersion: r.rules_version,
  location: { x: r.location_x, y: r.location_y, lat: r.location_lat, lon: r.location_lon },
  groupSize: r.group_size,
  // `imageUrl` and `clipUrl` are not stored: they come from the id (data model 4.1).
  evidence: {
    anonymized: true,
    anonymizedAt: 'edge',
    imageUrl: `/api/tower/findings/${r.finding_id}/evidence/image`,
    clipUrl: `/api/tower/findings/${r.finding_id}/evidence/clip`,
    clipSeconds: r.clip_seconds,
    complete: r.evidence_complete,
    boxes: r.boxes,
  },
  review: { ...PENDING_REVIEW },
  preserved: false,
  preservation: null,
  closedAt: r.closed_at,
  ...(r.path !== null && r.path.length > 0 ? { path: r.path } : {}),
  source: r.source,
  locationEstimated: r.location_estimated,
  frame: r.frame_width !== null && r.frame_height !== null ? { width: r.frame_width, height: r.frame_height } : null,
  ...(r.source === 'live' && r.live_received_at !== null
    ? { live: { receivedMs: r.live_received_at.getTime(), capturedAtEdge: r.live_captured_at_edge, clockSkewSeconds: r.live_clock_skew_seconds, zoneSource: r.live_zone_source ?? 'event' } }
    : {}),
}))

export const evidenceDecoder = z.object({
  finding_id: uuid,
  kind: z.enum(['thumbnail', 'clip']),
  announced: z.boolean(),
  expected_sha256: z.string().regex(/^[0-9a-f]{64}$/).nullable(),
  expected_bytes: z.union([z.string(), z.number()]).nullable().transform(v => (v === null ? null : Number(v))),
  expected_source: z.enum(['manifest', 'fetch']).nullable(),
  duration_ms: z.number().int().nullable(),
  render: jsonOf(renderSchema).nullable(),
  stored_path: textOrNull,
  stored_at: isoOrNull,
})

/** One kind of an evidence record, before the file check. */
export type EvidenceRowValue = z.infer<typeof evidenceDecoder>

/**
 * Builds the record of a finding from its rows. A stored file whose path leaves the folder, or that is missing on disk
 * (`exists`), loads as "not stored": the app asks the edge for it again (`evidence.fetch`).
 */
export function evidenceRecordOf(rows: readonly EvidenceRowValue[], evidenceDir: string | null, exists: (file: string) => boolean): { record: Pick<EvidenceRecord, 'announced' | 'expected' | 'stored'>, missing: number } {
  const record: Pick<EvidenceRecord, 'announced' | 'expected' | 'stored'> = { announced: new Set(), expected: {}, stored: {} }
  let missing = 0
  for (const r of rows) {
    if (r.announced) record.announced.add(r.kind)
    if (r.expected_sha256 !== null && r.expected_bytes !== null && r.expected_source !== null) {
      const expected: EvidenceExpectation = {
        sha256: r.expected_sha256,
        bytes: r.expected_bytes,
        source: r.expected_source,
        ...(r.duration_ms !== null ? { durationMs: r.duration_ms } : {}),
        ...(r.render !== null ? { render: r.render } : {}),
      }
      record.expected[r.kind] = expected
    }
    if (r.stored_path !== null && r.stored_at !== null) {
      const file = evidenceDir ? absoluteStoredPath(evidenceDir, r.stored_path) : null
      if (file && exists(file)) record.stored[r.kind] = { file, at: r.stored_at }
      else missing++
    }
  }
  return { record, missing }
}

export const observationDecoder = z.object({
  zone_id: text,
  point_id: text,
  period_start: iso,
  period_end: iso,
  condition: z.enum(CONDITIONS),
  observations: z.number().int(),
  compliant: z.number().int(),
  no_helmet: z.number().int(),
  no_vest: z.number().int(),
  data_gap: z.boolean(),
  occupancy: jsonOf(occupancySchema).nullable(),
  source: z.enum(['seed', 'live']),
}).transform((r): { o: Observations, source: DataSource } => ({
  source: r.source,
  o: { pointId: r.point_id, zoneId: r.zone_id, periodStart: r.period_start, periodEnd: r.period_end, condition: r.condition, observations: r.observations, compliant: r.compliant, noHelmet: r.no_helmet, noVest: r.no_vest, dataGap: r.data_gap, ...(r.occupancy !== null ? { occupancy: r.occupancy } : {}) },
}))

export const outageDecoder = z.object({
  outage_id: uuid,
  point_id: text,
  start_at: iso,
  end_at: isoOrNull,
  cause: text,
  note: text,
  source: z.enum(['seed', 'derived']),
}).transform((r): StoredOutage => ({ id: r.outage_id, pointId: r.point_id, start: r.start_at, end: r.end_at, cause: r.cause, note: r.note, source: r.source }))

export const healthDecoder = z.object({
  event_id: uuid.nullable(),
  point_id: text,
  component: z.enum(['camera', 'link', 'energy', 'edge']),
  camera_id: textOrNull,
  status: z.enum(['ok', 'degraded', 'down']),
  reason: textOrNull,
  observed_at: iso,
  source: z.enum(['seed', 'live']),
}).transform((r): { health: StoredHealth, eventId: string | null } => ({
  eventId: r.event_id,
  // The reason is one of HEALTH_REASONS: the writer only stores what the contract schema accepted.
  health: { component: r.component, cameraId: r.camera_id, status: r.status, reason: r.reason as Health['reason'], observedAt: r.observed_at, pointId: r.point_id, source: r.source },
}))

export const sampleDecoder = z.object({
  point_id: text,
  at: iso,
  no_data: z.boolean(),
  reason: textOrNull,
  battery_soc_pct: z.number().nullable(),
  solar_w: z.number().nullable(),
  load_w: z.number().nullable(),
  link_type: text,
  link_latency_ms: z.number().nullable(),
  edge_temp_c: z.number().nullable(),
  inference_fps: z.number().nullable(),
  cameras_online: z.number().int(),
  link_tx_kb: z.number().nullable(),
  storage_used_pct: z.number().nullable(),
  cpu_pct: z.number().nullable(),
  gpu_pct: z.number().nullable(),
  frames_video: z.number().int().nullable(),
  frames_analyzed: z.number().int().nullable(),
  inference_ms: z.number().nullable(),
}).transform((r): { pointId: string, sample: TelemetrySample } => ({
  pointId: r.point_id,
  sample: {
    at: r.at,
    noData: r.no_data,
    ...(r.reason !== null ? { reason: r.reason } : {}),
    batterySocPct: r.battery_soc_pct,
    solarW: r.solar_w,
    loadW: r.load_w,
    linkType: r.link_type,
    linkLatencyMs: r.link_latency_ms,
    edgeTempC: r.edge_temp_c,
    inferenceFps: r.inference_fps,
    camerasOnline: r.cameras_online,
    linkTxKb: r.link_tx_kb,
    storageUsedPct: r.storage_used_pct,
    cpuPct: r.cpu_pct,
    gpuPct: r.gpu_pct,
    framesVideo: r.frames_video,
    framesAnalyzed: r.frames_analyzed,
    inferenceMs: r.inference_ms,
  },
}))

export const maintenanceDecoder = z.object({
  maintenance_id: text,
  point_id: text,
  kind: text,
  title: text,
  start_at: iso,
  end_at: iso,
  impact: text,
  status: text,
  excluded_from_availability: z.boolean(),
}).transform((r): Maintenance => ({ id: r.maintenance_id, pointId: r.point_id, kind: r.kind, title: r.title, start: r.start_at, end: r.end_at, impact: r.impact, status: r.status, excludedFromAvailability: r.excluded_from_availability }))

export const incidentDecoder = z.object({
  incident_id: text,
  point_id: text,
  component: z.enum(INCIDENT_COMPONENTS),
  title: text,
  note: textOrNull,
  opened_at: iso,
  status: z.enum(['open', 'assigned', 'resolved']),
  resolved_at: isoOrNull,
  root_cause: textOrNull,
  corrective_action: textOrNull,
  assignee_sub: textOrNull,
  assignee_name: textOrNull,
  assignee_initials: textOrNull,
  sla_response_minutes: z.number().int(),
  sla_resolution_minutes: z.number().int(),
  response_due_at: iso,
  resolution_due_at: iso,
  sla_proposal: z.boolean(),
  sla_tbd_id: text,
  health_key: textOrNull,
  source: z.enum(['seed', 'user', 'live']),
}).transform(r => ({
  source: r.source,
  healthKey: r.health_key,
  incident: {
    id: r.incident_id,
    pointId: r.point_id,
    component: r.component,
    title: r.title,
    ...(r.note !== null ? { note: r.note } : {}),
    openedAt: r.opened_at,
    status: r.status,
    resolvedAt: r.resolved_at,
    rootCause: r.root_cause,
    correctiveAction: r.corrective_action,
    assignee: r.assignee_sub !== null && r.assignee_name !== null && r.assignee_initials !== null ? userRefOf(r.assignee_sub, r.assignee_name, r.assignee_initials) : null,
    sla: { responseMinutes: r.sla_response_minutes, resolutionMinutes: r.sla_resolution_minutes, responseDueAt: r.response_due_at, resolutionDueAt: r.resolution_due_at, proposal: r.sla_proposal, tbdId: r.sla_tbd_id },
  } satisfies StoredIncident,
}))

/**
 * A user or automatic incident as `TowerState.incidents` keeps it: the stored fields plus the fields the handler set when
 * it created it. `pointName` comes from the inventory of now; `slaBreached` and `slaAtRisk` are always false in the
 * state (the views compute them, `incidentView`).
 */
export function stateIncidentOf(i: StoredIncident, pointName: string | null): Incident {
  return { ...i, pointName, componentLabel: INCIDENT_COMPONENT_LABELS[i.component], slaBreached: false, slaAtRisk: false }
}

export const auditDecoder = z.object({
  audit_id: text,
  at: iso,
  action: text,
  user_sub: text,
  user_name: text,
  user_initials: text,
  role: text,
  target_kind: textOrNull,
  target_id: textOrNull,
  target_code: textOrNull,
  target_version: z.number().int().nullable(),
  export_id: textOrNull,
  verification_code: textOrNull,
  reason: textOrNull,
  result: z.enum(['ok', 'denied']),
  source: z.enum(['seed', 'user']),
}).transform((r): { source: 'seed' | 'user', entry: AuditEntry } => ({
  source: r.source,
  entry: {
    id: r.audit_id,
    at: r.at,
    action: r.action,
    user: userRefOf(r.user_sub, r.user_name, r.user_initials),
    role: r.role,
    target: r.target_kind !== null && r.target_id !== null
      ? {
          kind: r.target_kind,
          id: r.target_id,
          ...(r.target_code !== null ? { code: r.target_code } : {}),
          ...(r.target_version !== null ? { version: r.target_version } : {}),
          ...(r.export_id !== null ? { exportId: r.export_id } : {}),
          ...(r.verification_code !== null ? { verificationCode: r.verification_code } : {}),
        }
      : null,
    reason: r.reason,
    result: r.result,
  },
}))

/** A seed audit line of the store (`seedAudit`): the entry without the export fields, marked `seed`. */
export function seedAuditOf(entry: AuditEntry): StoredAudit {
  const target = entry.target
    ? { kind: entry.target.kind, id: entry.target.id, ...(entry.target.code !== undefined ? { code: entry.target.code } : {}), ...(entry.target.version !== undefined ? { version: entry.target.version } : {}) }
    : null
  return { id: entry.id, at: entry.at, action: entry.action, user: entry.user, role: entry.role, target, reason: entry.reason, result: entry.result, source: 'seed' }
}

export const appUserDecoder = z.object({
  sub: text,
  name: text,
  initials: text,
  roles: jsonOf(stringList),
  last_seen_at: isoOrNull,
  is_seed_actor: z.boolean(),
}).transform((r): KnownUser => ({ sub: r.sub, name: r.name, initials: r.initials, roles: r.roles, lastSeenAt: r.last_seen_at, seed: r.is_seed_actor }))

export const zoneVersionDecoder = z.object({
  point_id: text,
  version: z.number().int(),
  published_at: isoOrNull,
  by_sub: text,
  by_name: text,
  by_initials: text,
  reason: textOrNull,
  status: z.enum(['draft', 'delivered', 'pending_delivery']).nullable(),
  changes: jsonOf(stringList),
  zones: jsonOf(zonesSchema).nullable(),
}).transform(r => ({
  zones: r.zones as Zone[] | null,
  version: {
    version: r.version,
    pointId: r.point_id,
    publishedAt: r.published_at,
    by: userRefOf(r.by_sub, r.by_name, r.by_initials),
    reason: r.reason,
    ...(r.status !== null ? { status: r.status } : {}),
    changes: r.changes,
  } satisfies ZoneVersion,
}))

export const zoneDraftDecoder = z.object({
  point_id: text,
  zones: jsonOf(zonesSchema),
  by_sub: textOrNull,
  by_name: textOrNull,
  by_initials: textOrNull,
}).transform(r => ({
  pointId: r.point_id,
  zones: r.zones as Zone[],
  by: r.by_sub !== null && r.by_name !== null && r.by_initials !== null ? userRefOf(r.by_sub, r.by_name, r.by_initials) : null,
}))

export const eventRuleDecoder = z.object({
  rule_id: text,
  label: text,
  severity: z.enum(SEVERITIES),
  rule_text: text,
  min_confidence: z.number(),
  active: z.boolean(),
  requirement_ids: jsonOf(stringList),
  params: jsonOf(z.record(z.string(), z.number())).nullable(),
  is_draft: z.boolean(),
}).transform((r): EventRule => ({
  id: r.rule_id,
  label: r.label,
  severity: r.severity,
  rule: r.rule_text,
  minConfidence: r.min_confidence,
  active: r.active,
  requirementIds: r.requirement_ids,
  ...(r.params !== null ? { params: r.params } : {}),
  ...(r.is_draft ? { draft: true } : {}),
}))

export const scheduleVersionDecoder = z.object({
  report_type: z.enum(REPORT_TYPES),
  since: date,
  time: textOrNull,
  time_zone: text,
  language: z.enum(['es', 'en']),
  recipients: jsonOf(stringList),
  publish_to_sharepoint: z.boolean(),
  active: z.boolean(),
  tbd_id: textOrNull,
}).transform((r): { since: number, schedule: ReportSchedule } => ({
  since: r.since.getTime(),
  schedule: {
    type: r.report_type,
    time: r.time,
    timeZone: r.time_zone,
    language: r.language,
    recipients: r.recipients,
    publishToSharePoint: r.publish_to_sharepoint,
    active: r.active,
    ...(r.tbd_id !== null ? { tbdId: r.tbd_id } : {}),
  },
}))

export const reportDecoder = z.object({
  report_id: text,
  report_type: z.enum(REPORT_TYPES),
  label: text,
  period_from: isoOrNull,
  period_to: isoOrNull,
  requested_at: iso,
  generated_at: isoOrNull,
  delivery: z.enum(DELIVERIES),
  languages: jsonOf(z.array(z.enum(['es', 'en'])).max(2)),
  formats: jsonOf(z.array(z.enum(REPORT_FORMATS)).max(3)),
  summary: jsonOf(z.strictObject({ critical: z.number(), nonCritical: z.number(), complianceRate: z.number() })).nullable(),
}).transform((r): Report => ({
  id: r.report_id,
  type: r.report_type,
  label: r.label,
  periodFrom: r.period_from,
  periodTo: r.period_to,
  generatedAt: r.generated_at,
  dueAt: null,
  delivery: r.delivery,
  languages: r.languages,
  formats: r.formats,
  ...(r.summary !== null ? { summary: r.summary } : {}),
  onDemand: true,
  requestedAt: r.requested_at,
}))

export const traceDecoder = z.object({
  finding_id: uuid,
  step: z.enum(['captured', 'detected', 'queued', 'published', 'closed', 'viewed', 'decided', 'noted', 'preserved', 'exported', 'reported']),
  label: text,
  at: iso,
  actor_kind: z.enum(['system', 'user']),
  actor_id: textOrNull,
  actor_sub: textOrNull,
  actor_name: textOrNull,
  actor_initials: textOrNull,
  detail: jsonOf(z.record(z.string(), z.unknown())).nullable(),
}).transform((r): { findingId: string, entry: TraceEntry } => ({
  findingId: r.finding_id,
  entry: {
    step: r.step,
    label: r.label,
    at: r.at,
    actor: {
      kind: r.actor_kind,
      ...(r.actor_id !== null ? { id: r.actor_id } : {}),
      ...(r.actor_sub !== null ? { sub: r.actor_sub } : {}),
      ...(r.actor_name !== null ? { name: r.actor_name } : {}),
      ...(r.actor_initials !== null ? { initials: r.actor_initials } : {}),
    },
    ...(r.detail !== null ? { detail: r.detail } : {}),
  },
}))

export const seedImportDecoder = z.object({
  seed_now: date,
  generated_at: date,
  seed: z.union([z.string(), z.number()]).transform(Number).pipe(z.number().int().min(0)),
  window_days: z.number().int(),
  counts: jsonOf(z.record(z.string(), z.strictObject({ loaded: z.number().int(), invalid: z.number().int() }))),
  imported_at: date,
}).transform(r => ({ nowMs: r.seed_now.getTime(), generatedAtMs: r.generated_at.getTime(), seed: r.seed, windowDays: r.window_days, loadedAtMs: r.imported_at.getTime(), counts: r.counts }))

const scopeSource = z.enum(['seed', 'user'])

export const userScopeDecoder = z.object({
  sub: text.min(1),
  source: scopeSource,
  all_points: z.boolean(),
}).transform(r => ({ sub: r.sub, source: r.source, allPoints: r.all_points }))

export const userScopePointDecoder = z.object({
  sub: text.min(1),
  source: scopeSource,
  point_id: pointIdSchema,
}).transform(r => ({ sub: r.sub, source: r.source, pointId: r.point_id }))

export const pointZoneStateDecoder = z.object({
  point_id: pointIdSchema,
  delivery: z.enum(['delivered', 'pending_delivery']),
}).transform(r => ({ pointId: r.point_id, delivery: r.delivery }))

export const cameraSnapshotDecoder = z.object({
  camera_id: cameraIdSchema,
  stored_path: text.min(1),
  captured_at: iso,
}).transform(r => ({ cameraId: r.camera_id, storedPath: r.stored_path, capturedAt: r.captured_at }))

export const snapshotReceiptDecoder = z.object({
  camera_id: cameraIdSchema,
  received_at: date,
}).transform(r => ({ cameraId: r.camera_id, atMs: r.received_at.getTime() }))

/** A `bigint` value (the driver gives a decimal string): a safe integer, 0 or more. */
const counterValue = z.union([z.string().regex(/^\d{1,15}$/), z.number()]).transform(Number).pipe(z.number().int().min(0).max(Number.MAX_SAFE_INTEGER))

export const counterDecoder = z.object({
  name: z.enum(['finding', 'incident', 'export']),
  scope_year: z.number().int().min(0).max(9999),
  last_value: counterValue,
}).transform(r => ({ name: r.name, year: r.scope_year, last: r.last_value }))

/** A `bigint` byte count of an artifact (the driver gives a decimal string): 1 or more. */
const byteCount = z.union([z.string().regex(/^\d{1,15}$/), z.number()]).transform(Number).pipe(z.number().int().min(1).max(Number.MAX_SAFE_INTEGER))
const sha256Text = z.string().regex(/^[a-f0-9]{64}$/)

export const releaseDecoder = z.object({
  release_id: uuid,
  point_id: pointIdSchema,
  sequence: z.number().int().min(1),
  software_version: text.min(1).max(40),
  software_artifact: text.min(1),
  software_sha256: sha256Text,
  software_bytes: byteCount,
  model_version: text.min(1).max(40),
  model_artifact: text.min(1),
  model_sha256: sha256Text,
  model_bytes: byteCount,
  min_battery_pct: z.number().int().min(0).max(100),
  published_at: iso,
  by_sub: text,
  by_name: text,
  by_initials: text,
  reason: text,
  status: z.enum(RELEASE_STATUSES),
  phase: z.enum(RELEASE_PHASES).nullable(),
  progress_pct: z.number().min(0).max(100).nullable(),
  error_code: z.enum(RELEASE_ERROR_CODES).nullable(),
  updated_at: iso,
}).transform((r): EdgeRelease => ({
  releaseId: r.release_id,
  pointId: r.point_id,
  sequence: r.sequence,
  softwareVersion: r.software_version,
  modelVersion: r.model_version,
  artifacts: {
    software: { name: r.software_artifact, sha256: r.software_sha256, bytes: r.software_bytes },
    model: { name: r.model_artifact, sha256: r.model_sha256, bytes: r.model_bytes },
  },
  minBatteryPct: r.min_battery_pct,
  publishedAt: r.published_at,
  by: userRefOf(r.by_sub, r.by_name, r.by_initials),
  reason: r.reason,
  status: r.status,
  phase: r.phase,
  progressPct: r.progress_pct,
  errorCode: r.error_code,
  updatedAt: r.updated_at,
}))

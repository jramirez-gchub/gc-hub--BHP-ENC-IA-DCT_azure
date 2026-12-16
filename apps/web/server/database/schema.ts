// Kysely types of the SQL schema `tower` (ADR 0025, docs/dashboards/tower/09_modelo_de_datos.md).
// The migrations in ./migrations create these tables. A test compares this file with the database
// (tests/schema.db.spec.ts): a column added here without a migration, or the reverse, fails that test.
//
// Value types as the driver (tedious 20.3) returns them:
// - datetime2(3) and date: a `Date` (UTC, `useUTC: true`). Written as ISO 8601 text, never as a `Date`: Kysely sends a
//   `Date` as `datetime` (3.33 ms precision, ADR 0025 section 5.4).
// - bigint (including IDENTITY): a decimal string. tedious does not convert it to a number.
// - uniqueidentifier: an UPPER CASE string. JavaScript UUIDs are lower case: lower-case a value read from SQL.
// - bit: a boolean. float, int, smallint and tinyint: a number.
// - JSON columns: the text of the document (`CHECK (ISJSON(col) = 1)`). Validate the shape with Zod when reading.
//
// This file is run by Node directly (migrate.ts, type stripping): types and `as const` values only.
import type { ColumnType, Insertable, Selectable, Updateable } from 'kysely'

/** datetime2(3), UTC. Read as a `Date`, written as ISO 8601 text. */
export type Instant = ColumnType<Date, string, string>
/** Nullable datetime2(3). Optional on insert. */
export type NullableInstant = ColumnType<Date | null, string | null | undefined, string | null>
/** date (local day, America/Santiago). Written as `YYYY-MM-DD`. */
export type LocalDate = ColumnType<Date, string, string>
/** bigint. Read as a decimal string. */
export type BigIntText = ColumnType<string, string | number | bigint, string | number | bigint>
/** bigint IDENTITY: the database sets it, never the code. */
export type Identity = ColumnType<string, never, never>

/** Values of the `source` column (data model section 1.3). A CHECK constraint refuses any other value. */
export const DATA_SOURCES = ['seed', 'live', 'user', 'derived', 'system'] as const
export type DataSourceValue = (typeof DATA_SOURCES)[number]

// ---- Inventory ----

export interface PointTable {
  point_id: string
  name: string
  front: string
  activation: string
  activated_at: NullableInstant
  lat: number
  lon: number
  software_version: string
  model_version: string
  rules_version: string
  zones_version: number
  inventory_doc: string
  received_at: Instant
  source: DataSourceValue
}

export interface CameraTable {
  camera_id: string
  point_id: string
  code: string
  role: string
  label: string
  in_inventory: boolean
  source: DataSourceValue
}

export interface ZoneTable {
  zone_id: string
  point_id: string
  name: string
  kind: string
  polygon: string
  camera_ids: string
  active_event_type_ids: string
  published_version: number
  in_inventory: boolean
  source: DataSourceValue
}

// ---- Findings ----

export interface FindingTable {
  finding_id: string
  code: string
  event_type_id: string
  severity: string
  point_id: string
  zone_id: string
  camera_id: string
  captured_at: Instant
  detected_at: Instant
  published_at: NullableInstant
  latency_seconds: number | null
  published_on_time: boolean | null
  queued_locally: boolean
  shift: string
  local_date: LocalDate
  condition: string
  confidence: number
  model_version: string
  rules_version: string
  location_x: number
  location_y: number
  location_lat: number
  location_lon: number
  location_estimated: boolean
  group_size: number
  clip_seconds: number
  evidence_complete: boolean
  boxes: string
  frame_width: number | null
  frame_height: number | null
  path: string | null
  closed_at: NullableInstant
  live_received_at: NullableInstant
  live_captured_at_edge: NullableInstant
  live_clock_skew_seconds: number | null
  live_zone_source: string | null
  event_id: string | null
  source: DataSourceValue
}

export interface FindingEvidenceTable {
  finding_id: string
  kind: string
  announced: boolean
  expected_sha256: string | null
  expected_bytes: ColumnType<string | null, string | number | bigint | null | undefined, string | number | bigint | null>
  expected_source: string | null
  duration_ms: number | null
  render: string | null
  /** Relative to the evidence folder (NUXT_TOWER_EDGE_EVIDENCE_DIR). The loader refuses a path that leaves it. */
  stored_path: string | null
  stored_at: NullableInstant
  source: DataSourceValue
}

export interface FindingReviewTable {
  finding_id: string
  status: string
  decided_at: Instant
  decided_by_sub: string
  decided_by_name: string
  decided_by_initials: string
  reason: string | null
  note: string | null
  escalated_to: string | null
  source: DataSourceValue
}

export interface FindingPreservationTable {
  finding_id: string
  reason: string
  at: Instant
  by_sub: string
  by_name: string
  by_initials: string
  source: DataSourceValue
}

export interface FindingTraceTable {
  trace_id: Identity
  finding_id: string
  step: string
  label: string
  at: Instant
  actor_kind: string
  actor_id: string | null
  actor_sub: string | null
  actor_name: string | null
  actor_initials: string | null
  detail: string | null
  source: DataSourceValue
}

// ---- Observations, outages, health and telemetry ----

export interface ObservationPeriodTable {
  zone_id: string
  period_start: Instant
  period_end: Instant
  point_id: string
  hour_start: Instant
  shift: string
  condition: string
  observations: number
  compliant: number
  no_helmet: number
  no_vest: number
  data_gap: boolean
  occupancy: string | null
  source: DataSourceValue
}

export interface OutageTable {
  outage_id: string
  point_id: string
  start_at: Instant
  end_at: NullableInstant
  cause: string
  note: string
  source: DataSourceValue
}

export interface HealthEventTable {
  health_id: Identity
  event_id: string | null
  point_id: string
  component: string
  camera_id: string | null
  status: string
  reason: string | null
  observed_at: Instant
  source: DataSourceValue
}

export interface TelemetrySampleTable {
  point_id: string
  minute_start: Instant
  at: Instant
  no_data: boolean
  reason: string | null
  battery_soc_pct: number | null
  solar_w: number | null
  load_w: number | null
  link_type: string
  link_latency_ms: number | null
  edge_temp_c: number | null
  inference_fps: number | null
  cameras_online: number
  link_tx_kb: number | null
  storage_used_pct: number | null
  source: DataSourceValue
  // Migration 0004 (contract 2.1): the load of the edge. Columns added after `source`.
  cpu_pct: number | null
  gpu_pct: number | null
  frames_video: number | null
  frames_analyzed: number | null
  inference_ms: number | null
}

// ---- Incidents and maintenance ----

export interface IncidentTable {
  incident_id: string
  point_id: string
  component: string
  title: string
  note: string | null
  opened_at: Instant
  status: string
  resolved_at: NullableInstant
  root_cause: string | null
  corrective_action: string | null
  assignee_sub: string | null
  assignee_name: string | null
  assignee_initials: string | null
  sla_response_minutes: number | null
  sla_resolution_minutes: number | null
  response_due_at: NullableInstant
  resolution_due_at: NullableInstant
  sla_proposal: boolean | null
  sla_tbd_id: string | null
  health_key: string | null
  source: DataSourceValue
}

export interface MaintenanceTable {
  maintenance_id: string
  point_id: string
  kind: string
  title: string
  start_at: Instant
  end_at: Instant
  impact: string
  status: string
  excluded_from_availability: boolean
  source: DataSourceValue
}

// ---- Audit and export (insert only for the app role) ----

export interface AuditEntryTable {
  audit_seq: Identity
  audit_id: string
  at: Instant
  action: string
  user_sub: string
  user_name: string
  user_initials: string
  role: string
  target_kind: string | null
  target_id: string | null
  target_code: string | null
  target_version: number | null
  export_id: string | null
  verification_code: string | null
  reason: string | null
  result: string
  source: DataSourceValue
}

export interface EvidenceExportTable {
  export_id: string
  local_year: number
  sequence: number
  finding_id: string
  exported_at: Instant
  by_sub: string
  by_name: string
  by_initials: string
  exporter_role: string
  reason: string
  verification_code: string
  audit_id: string
  source: DataSourceValue
}

// ---- Users and configuration ----

export interface AppUserTable {
  sub: string
  name: string
  initials: string
  roles: string
  last_seen_at: NullableInstant
  is_seed_actor: boolean
  source: DataSourceValue
}

export interface UserScopeTable {
  sub: string
  source: DataSourceValue
  all_points: boolean
  updated_at: Instant
}

export interface UserScopePointTable {
  sub: string
  source: DataSourceValue
  point_id: string
}

export interface ZoneVersionTable {
  point_id: string
  version: number
  published_at: NullableInstant
  by_sub: string
  by_name: string
  by_initials: string
  reason: string | null
  /** `pending_delivery` or `delivered` (`ZoneVersion.status`). Null when the version had none. */
  status: string | null
  changes: string
  zones: string | null
  source: DataSourceValue
}

export interface ZoneDraftTable {
  point_id: string
  zones: string
  /** The user who last changed the draft. Null when the change named none (`ZonesDraftSetChange.draftBy`). */
  by_sub: string | null
  by_name: string | null
  by_initials: string | null
  updated_at: Instant
  source: DataSourceValue
}

export interface PointZoneStateTable {
  point_id: string
  delivery: string
  updated_at: Instant
  source: DataSourceValue
}

export interface EventRuleTable {
  rule_id: string
  label: string
  severity: string
  rule_text: string
  min_confidence: number
  active: boolean
  requirement_ids: string
  params: string | null
  is_draft: boolean
  position: number
  updated_at: Instant
  source: DataSourceValue
}

export interface ReportScheduleVersionTable {
  version_id: Identity
  report_type: string
  since: Instant
  time: string | null
  time_zone: string
  language: string
  recipients: string
  publish_to_sharepoint: boolean
  active: boolean
  tbd_id: string | null
  source: DataSourceValue
}

export interface ReportRequestTable {
  report_id: string
  report_type: string
  label: string
  period_from: NullableInstant
  period_to: NullableInstant
  requested_at: Instant
  generated_at: NullableInstant
  delivery: string
  languages: string
  formats: string
  summary: string | null
  source: DataSourceValue
}

// ---- Media, counters and seed ----

export interface CameraSnapshotTable {
  camera_id: string
  stored_path: string
  captured_at: Instant
  source: DataSourceValue
}

export interface SnapshotReceiptTable {
  camera_id: string
  received_at: Instant
  source: DataSourceValue
}

/** Counters of the readable codes (data model 1.5). `scope_year` is the local year for `export`, 0 otherwise. */
export interface CounterTable {
  name: string
  scope_year: number
  last_value: BigIntText
}

export interface SeedImportTable {
  import_id: number
  seed_now: Instant
  generated_at: Instant
  seed: BigIntText
  window_days: number
  counts: string
  imported_at: Instant
}

// ---- Edge update (migration 0002, ADR 0028) ----

/** One release of the edge of a point. Status, phase and error code have a CHECK (values of the contract 2.1). */
export interface EdgeReleaseTable {
  /** uniqueidentifier: read in UPPER CASE. */
  release_id: string
  point_id: string
  sequence: number
  software_version: string
  software_artifact: string
  software_sha256: string
  software_bytes: BigIntText
  model_version: string
  model_artifact: string
  model_sha256: string
  model_bytes: BigIntText
  min_battery_pct: number
  published_at: Instant
  by_sub: string
  by_name: string
  by_initials: string
  reason: string
  /** `ReleaseStatus` of shared/tower-releases.ts. */
  status: string
  phase: string | null
  progress_pct: number | null
  error_code: string | null
  updated_at: Instant
  source: DataSourceValue
}

/** Kysely database of the app. Table names carry the schema: `db.selectFrom('tower.finding')`. */
export interface Database {
  'tower.point': PointTable
  'tower.camera': CameraTable
  'tower.zone': ZoneTable
  'tower.finding': FindingTable
  'tower.finding_evidence': FindingEvidenceTable
  'tower.finding_review': FindingReviewTable
  'tower.finding_preservation': FindingPreservationTable
  'tower.finding_trace': FindingTraceTable
  'tower.observation_period': ObservationPeriodTable
  'tower.outage': OutageTable
  'tower.health_event': HealthEventTable
  'tower.telemetry_sample': TelemetrySampleTable
  'tower.incident': IncidentTable
  'tower.maintenance': MaintenanceTable
  'tower.audit_entry': AuditEntryTable
  'tower.evidence_export': EvidenceExportTable
  'tower.app_user': AppUserTable
  'tower.user_scope': UserScopeTable
  'tower.user_scope_point': UserScopePointTable
  'tower.zone_version': ZoneVersionTable
  'tower.zone_draft': ZoneDraftTable
  'tower.point_zone_state': PointZoneStateTable
  'tower.event_rule': EventRuleTable
  'tower.report_schedule_version': ReportScheduleVersionTable
  'tower.report_request': ReportRequestTable
  'tower.camera_snapshot': CameraSnapshotTable
  'tower.snapshot_receipt': SnapshotReceiptTable
  'tower.counter': CounterTable
  'tower.seed_import': SeedImportTable
  'tower.edge_release': EdgeReleaseTable
}

export type TableName = keyof Database

/**
 * Runtime list of every table and its columns, in the order of the migration. tests/schema.db.spec.ts compares it with
 * INFORMATION_SCHEMA.COLUMNS. The type check below fails when a list misses a column of its interface or names a column
 * that the interface does not have.
 */
export const TABLE_COLUMNS = {
  'tower.point': ['point_id', 'name', 'front', 'activation', 'activated_at', 'lat', 'lon', 'software_version', 'model_version', 'rules_version', 'zones_version', 'inventory_doc', 'received_at', 'source'],
  'tower.camera': ['camera_id', 'point_id', 'code', 'role', 'label', 'in_inventory', 'source'],
  'tower.zone': ['zone_id', 'point_id', 'name', 'kind', 'polygon', 'camera_ids', 'active_event_type_ids', 'published_version', 'in_inventory', 'source'],
  'tower.finding': ['finding_id', 'code', 'event_type_id', 'severity', 'point_id', 'zone_id', 'camera_id', 'captured_at', 'detected_at', 'published_at', 'latency_seconds', 'published_on_time', 'queued_locally', 'shift', 'local_date', 'condition', 'confidence', 'model_version', 'rules_version', 'location_x', 'location_y', 'location_lat', 'location_lon', 'location_estimated', 'group_size', 'clip_seconds', 'evidence_complete', 'boxes', 'frame_width', 'frame_height', 'closed_at', 'live_received_at', 'live_captured_at_edge', 'live_clock_skew_seconds', 'live_zone_source', 'event_id', 'source', 'path'],
  'tower.finding_evidence': ['finding_id', 'kind', 'announced', 'expected_sha256', 'expected_bytes', 'expected_source', 'duration_ms', 'render', 'stored_path', 'stored_at', 'source'],
  'tower.finding_review': ['finding_id', 'status', 'decided_at', 'decided_by_sub', 'decided_by_name', 'decided_by_initials', 'reason', 'note', 'escalated_to', 'source'],
  'tower.finding_preservation': ['finding_id', 'reason', 'at', 'by_sub', 'by_name', 'by_initials', 'source'],
  'tower.finding_trace': ['trace_id', 'finding_id', 'step', 'label', 'at', 'actor_kind', 'actor_id', 'actor_sub', 'actor_name', 'actor_initials', 'detail', 'source'],
  'tower.observation_period': ['zone_id', 'period_start', 'period_end', 'point_id', 'hour_start', 'shift', 'condition', 'observations', 'compliant', 'no_helmet', 'no_vest', 'data_gap', 'source', 'occupancy'],
  'tower.outage': ['outage_id', 'point_id', 'start_at', 'end_at', 'cause', 'note', 'source'],
  'tower.health_event': ['health_id', 'event_id', 'point_id', 'component', 'camera_id', 'status', 'reason', 'observed_at', 'source'],
  'tower.telemetry_sample': ['point_id', 'minute_start', 'at', 'no_data', 'reason', 'battery_soc_pct', 'solar_w', 'load_w', 'link_type', 'link_latency_ms', 'edge_temp_c', 'inference_fps', 'cameras_online', 'link_tx_kb', 'storage_used_pct', 'source', 'cpu_pct', 'gpu_pct', 'frames_video', 'frames_analyzed', 'inference_ms'],
  'tower.incident': ['incident_id', 'point_id', 'component', 'title', 'note', 'opened_at', 'status', 'resolved_at', 'root_cause', 'corrective_action', 'assignee_sub', 'assignee_name', 'assignee_initials', 'sla_response_minutes', 'sla_resolution_minutes', 'response_due_at', 'resolution_due_at', 'sla_proposal', 'sla_tbd_id', 'health_key', 'source'],
  'tower.maintenance': ['maintenance_id', 'point_id', 'kind', 'title', 'start_at', 'end_at', 'impact', 'status', 'excluded_from_availability', 'source'],
  'tower.audit_entry': ['audit_seq', 'audit_id', 'at', 'action', 'user_sub', 'user_name', 'user_initials', 'role', 'target_kind', 'target_id', 'target_code', 'target_version', 'export_id', 'verification_code', 'reason', 'result', 'source'],
  'tower.evidence_export': ['export_id', 'local_year', 'sequence', 'finding_id', 'exported_at', 'by_sub', 'by_name', 'by_initials', 'exporter_role', 'reason', 'verification_code', 'audit_id', 'source'],
  'tower.app_user': ['sub', 'name', 'initials', 'roles', 'last_seen_at', 'is_seed_actor', 'source'],
  'tower.user_scope': ['sub', 'source', 'all_points', 'updated_at'],
  'tower.user_scope_point': ['sub', 'source', 'point_id'],
  'tower.zone_version': ['point_id', 'version', 'published_at', 'by_sub', 'by_name', 'by_initials', 'reason', 'status', 'changes', 'zones', 'source'],
  'tower.zone_draft': ['point_id', 'zones', 'by_sub', 'by_name', 'by_initials', 'updated_at', 'source'],
  'tower.point_zone_state': ['point_id', 'delivery', 'updated_at', 'source'],
  'tower.event_rule': ['rule_id', 'label', 'severity', 'rule_text', 'min_confidence', 'active', 'requirement_ids', 'params', 'is_draft', 'position', 'updated_at', 'source'],
  'tower.report_schedule_version': ['version_id', 'report_type', 'since', 'time', 'time_zone', 'language', 'recipients', 'publish_to_sharepoint', 'active', 'tbd_id', 'source'],
  'tower.report_request': ['report_id', 'report_type', 'label', 'period_from', 'period_to', 'requested_at', 'generated_at', 'delivery', 'languages', 'formats', 'summary', 'source'],
  'tower.camera_snapshot': ['camera_id', 'stored_path', 'captured_at', 'source'],
  'tower.snapshot_receipt': ['camera_id', 'received_at', 'source'],
  'tower.counter': ['name', 'scope_year', 'last_value'],
  'tower.seed_import': ['import_id', 'seed_now', 'generated_at', 'seed', 'window_days', 'counts', 'imported_at'],
  'tower.edge_release': ['release_id', 'point_id', 'sequence', 'software_version', 'software_artifact', 'software_sha256', 'software_bytes', 'model_version', 'model_artifact', 'model_sha256', 'model_bytes', 'min_battery_pct', 'published_at', 'by_sub', 'by_name', 'by_initials', 'reason', 'status', 'phase', 'progress_pct', 'error_code', 'updated_at', 'source'],
} as const satisfies { [T in TableName]: readonly (keyof Database[T] & string)[] }

/** Columns of an interface that its list in TABLE_COLUMNS misses. `never` when every list is complete. */
type MissingColumns = { [T in TableName]: Exclude<keyof Database[T], (typeof TABLE_COLUMNS)[T][number]> }[TableName]
/** Compile-time guard: assigning `true` fails while a column is missing from TABLE_COLUMNS. */
export const TABLE_COLUMNS_COMPLETE: [MissingColumns] extends [never] ? true : false = true

/**
 * DML that the runtime role tower_app must have on each table, declared by hand. The migration grants DML on the whole
 * schema and denies UPDATE and DELETE on the insert-only tables, so a new table is writable unless its migration adds
 * a DENY. Every table is classified here: a table missing from this object fails the type check, and
 * tests/privileges.db.spec.ts compares the matrix with HAS_PERMS_BY_NAME as the app login.
 *   full         SELECT, INSERT, UPDATE and DELETE.
 *   insert-only  SELECT and INSERT (audit trail and export register: no UPDATE, no DELETE).
 */
export const TABLE_PRIVILEGES = {
  'tower.point': 'full',
  'tower.camera': 'full',
  'tower.zone': 'full',
  'tower.finding': 'full',
  'tower.finding_evidence': 'full',
  'tower.finding_review': 'full',
  'tower.finding_preservation': 'full',
  'tower.finding_trace': 'full',
  'tower.observation_period': 'full',
  'tower.outage': 'full',
  'tower.health_event': 'full',
  'tower.telemetry_sample': 'full',
  'tower.incident': 'full',
  'tower.maintenance': 'full',
  'tower.audit_entry': 'insert-only',
  'tower.evidence_export': 'insert-only',
  'tower.app_user': 'full',
  'tower.user_scope': 'full',
  'tower.user_scope_point': 'full',
  'tower.zone_version': 'full',
  'tower.zone_draft': 'full',
  'tower.point_zone_state': 'full',
  'tower.event_rule': 'full',
  'tower.report_schedule_version': 'full',
  'tower.report_request': 'full',
  'tower.camera_snapshot': 'full',
  'tower.snapshot_receipt': 'full',
  'tower.counter': 'full',
  'tower.seed_import': 'full',
  'tower.edge_release': 'full',
} as const satisfies { [T in TableName]: 'full' | 'insert-only' }

// Row types: what a select returns, what an insert takes, what an update takes.
export type Point = Selectable<PointTable>
export type NewPoint = Insertable<PointTable>
export type Camera = Selectable<CameraTable>
export type NewCamera = Insertable<CameraTable>
export type Zone = Selectable<ZoneTable>
export type NewZone = Insertable<ZoneTable>
export type Finding = Selectable<FindingTable>
export type NewFinding = Insertable<FindingTable>
export type FindingUpdate = Updateable<FindingTable>
export type FindingEvidence = Selectable<FindingEvidenceTable>
export type NewFindingEvidence = Insertable<FindingEvidenceTable>
export type FindingReview = Selectable<FindingReviewTable>
export type NewFindingReview = Insertable<FindingReviewTable>
export type FindingPreservation = Selectable<FindingPreservationTable>
export type NewFindingPreservation = Insertable<FindingPreservationTable>
export type FindingTrace = Selectable<FindingTraceTable>
export type NewFindingTrace = Insertable<FindingTraceTable>
export type ObservationPeriod = Selectable<ObservationPeriodTable>
export type NewObservationPeriod = Insertable<ObservationPeriodTable>
export type Outage = Selectable<OutageTable>
export type NewOutage = Insertable<OutageTable>
export type HealthEvent = Selectable<HealthEventTable>
export type NewHealthEvent = Insertable<HealthEventTable>
export type TelemetrySample = Selectable<TelemetrySampleTable>
export type NewTelemetrySample = Insertable<TelemetrySampleTable>
export type IncidentRow = Selectable<IncidentTable>
export type NewIncident = Insertable<IncidentTable>
export type IncidentUpdate = Updateable<IncidentTable>
export type MaintenanceRow = Selectable<MaintenanceTable>
export type NewMaintenance = Insertable<MaintenanceTable>
export type AuditEntryRow = Selectable<AuditEntryTable>
export type NewAuditEntry = Insertable<AuditEntryTable>
export type EvidenceExport = Selectable<EvidenceExportTable>
export type NewEvidenceExport = Insertable<EvidenceExportTable>
export type AppUser = Selectable<AppUserTable>
export type NewAppUser = Insertable<AppUserTable>
export type UserScope = Selectable<UserScopeTable>
export type NewUserScope = Insertable<UserScopeTable>
export type UserScopePoint = Selectable<UserScopePointTable>
export type NewUserScopePoint = Insertable<UserScopePointTable>
export type ZoneVersionRow = Selectable<ZoneVersionTable>
export type NewZoneVersion = Insertable<ZoneVersionTable>
export type ZoneDraft = Selectable<ZoneDraftTable>
export type NewZoneDraft = Insertable<ZoneDraftTable>
export type PointZoneState = Selectable<PointZoneStateTable>
export type NewPointZoneState = Insertable<PointZoneStateTable>
export type EventRuleRow = Selectable<EventRuleTable>
export type NewEventRule = Insertable<EventRuleTable>
export type ReportScheduleVersion = Selectable<ReportScheduleVersionTable>
export type NewReportScheduleVersion = Insertable<ReportScheduleVersionTable>
export type ReportRequest = Selectable<ReportRequestTable>
export type NewReportRequest = Insertable<ReportRequestTable>
export type CameraSnapshot = Selectable<CameraSnapshotTable>
export type NewCameraSnapshot = Insertable<CameraSnapshotTable>
export type SnapshotReceipt = Selectable<SnapshotReceiptTable>
export type NewSnapshotReceipt = Insertable<SnapshotReceiptTable>
export type Counter = Selectable<CounterTable>
export type SeedImport = Selectable<SeedImportTable>
export type NewSeedImport = Insertable<SeedImportTable>
export type EdgeReleaseRow = Selectable<EdgeReleaseTable>
export type NewEdgeRelease = Insertable<EdgeReleaseTable>

// First migration: the 29 tables of schema `ola1` (docs/dashboards/ola1/09_modelo_de_datos.md), the counters and the
// privileges of role `ola1_app` (ADR 0025 section 6).
//
// Rules (ADR 0025 section 8):
// - Fixed DDL text only. No value comes from input, so `sql.raw` is safe here (and allowed only in migrations).
// - Azure SQL Database compatible: no USE, no 3-part names, no logins, no server permissions, no ALTER DATABASE.
// - A statement that must be alone in its batch (CREATE SCHEMA) runs through EXEC in its own call.
// - Kysely runs every pending migration in one transaction (SQL Server has transactional DDL).
// - Identifiers and enumerations: `nvarchar` with the binary collation (exact comparison, like === in JavaScript).
//   Texts of people use the database collation (Latin1_General_100_CI_AS_SC_UTF8). Never `varchar`.
// - Instants: datetime2(3), UTC. Enumeration values have no CHECK (Zod validates them, data model 1.4), except
//   `source`, whose values belong to the platform and not to the edge contract.
import { sql } from 'kysely'
import type { Kysely } from 'kysely'

const ID = 'COLLATE Latin1_General_100_BIN2'
const SOURCE_VALUES = `N'seed', N'live', N'user', N'derived', N'system'`

/** `source` column with its CHECK. */
const source = (table: string) => `source nvarchar(8) ${ID} NOT NULL CONSTRAINT ck_${table}_source CHECK (source IN (${SOURCE_VALUES}))`
/** CHECK that a JSON column holds a valid document. NULL passes (nullable columns). */
const json = (table: string, column: string) => `CONSTRAINT ck_${table}_${column}_json CHECK (ISJSON(${column}) = 1)`

/** Table, then its statements. The order respects the foreign keys. */
const TABLES: { name: string, create: string, after?: string[] }[] = [
  {
    name: 'point',
    create: `CREATE TABLE ola1.point (
      point_id nvarchar(8) ${ID} NOT NULL,
      name nvarchar(80) NOT NULL,
      front nvarchar(80) NOT NULL,
      activation nvarchar(16) ${ID} NOT NULL,
      activated_at datetime2(3) NULL,
      lat float NOT NULL,
      lon float NOT NULL,
      software_version nvarchar(40) NOT NULL,
      model_version nvarchar(40) NOT NULL,
      rules_version nvarchar(40) NOT NULL,
      zones_version int NOT NULL,
      inventory_doc nvarchar(max) NOT NULL,
      received_at datetime2(3) NOT NULL,
      ${source('point')},
      CONSTRAINT pk_point PRIMARY KEY (point_id),
      ${json('point', 'inventory_doc')}
    )`,
  },
  {
    name: 'camera',
    create: `CREATE TABLE ola1.camera (
      camera_id nvarchar(16) ${ID} NOT NULL,
      point_id nvarchar(8) ${ID} NOT NULL,
      code nvarchar(8) ${ID} NOT NULL,
      role nvarchar(16) ${ID} NOT NULL,
      label nvarchar(80) NOT NULL,
      in_inventory bit NOT NULL,
      ${source('camera')},
      CONSTRAINT pk_camera PRIMARY KEY (camera_id),
      CONSTRAINT fk_camera_point FOREIGN KEY (point_id) REFERENCES ola1.point (point_id)
    )`,
  },
  {
    name: 'zone',
    create: `CREATE TABLE ola1.zone (
      zone_id nvarchar(16) ${ID} NOT NULL,
      point_id nvarchar(8) ${ID} NOT NULL,
      name nvarchar(80) NOT NULL,
      kind nvarchar(20) ${ID} NOT NULL,
      polygon nvarchar(max) NOT NULL,
      camera_ids nvarchar(max) NOT NULL,
      active_event_type_ids nvarchar(max) NOT NULL,
      published_version int NOT NULL,
      in_inventory bit NOT NULL,
      ${source('zone')},
      CONSTRAINT pk_zone PRIMARY KEY (zone_id),
      CONSTRAINT fk_zone_point FOREIGN KEY (point_id) REFERENCES ola1.point (point_id),
      ${json('zone', 'polygon')},
      ${json('zone', 'camera_ids')},
      ${json('zone', 'active_event_type_ids')}
    )`,
    after: ['CREATE INDEX ix_zone_point_in_inventory ON ola1.zone (point_id, in_inventory)'],
  },
  {
    name: 'finding',
    // No foreign key from camera_id to camera: contract v2 changes the camera ids (data model 3.2).
    create: `CREATE TABLE ola1.finding (
      finding_id uniqueidentifier NOT NULL,
      code nvarchar(8) ${ID} NOT NULL,
      event_type_id nvarchar(32) ${ID} NOT NULL,
      severity nvarchar(16) ${ID} NOT NULL,
      point_id nvarchar(8) ${ID} NOT NULL,
      zone_id nvarchar(16) ${ID} NOT NULL,
      camera_id nvarchar(16) ${ID} NOT NULL,
      captured_at datetime2(3) NOT NULL,
      detected_at datetime2(3) NOT NULL,
      published_at datetime2(3) NULL,
      latency_seconds int NULL,
      published_on_time bit NULL,
      queued_locally bit NOT NULL,
      shift nvarchar(8) ${ID} NOT NULL,
      local_date date NOT NULL,
      condition nvarchar(16) ${ID} NOT NULL,
      confidence float NOT NULL,
      model_version nvarchar(40) NOT NULL,
      rules_version nvarchar(40) NOT NULL,
      location_x float NOT NULL,
      location_y float NOT NULL,
      location_lat float NOT NULL,
      location_lon float NOT NULL,
      location_estimated bit NOT NULL,
      group_size tinyint NOT NULL,
      clip_seconds int NOT NULL,
      evidence_complete bit NOT NULL,
      boxes nvarchar(max) NOT NULL,
      frame_width int NULL,
      frame_height int NULL,
      closed_at datetime2(3) NULL,
      live_received_at datetime2(3) NULL,
      live_captured_at_edge datetime2(3) NULL,
      live_clock_skew_seconds int NULL,
      live_zone_source nvarchar(16) ${ID} NULL,
      event_id uniqueidentifier NULL,
      ${source('finding')},
      CONSTRAINT pk_finding PRIMARY KEY NONCLUSTERED (finding_id),
      CONSTRAINT uq_finding_code UNIQUE (code),
      CONSTRAINT fk_finding_point FOREIGN KEY (point_id) REFERENCES ola1.point (point_id),
      CONSTRAINT fk_finding_zone FOREIGN KEY (zone_id) REFERENCES ola1.zone (zone_id),
      ${json('finding', 'boxes')}
    )`,
    after: [
      'CREATE CLUSTERED INDEX cx_finding_point_captured ON ola1.finding (point_id, captured_at)',
      'CREATE UNIQUE INDEX ux_finding_event_id ON ola1.finding (event_id) WHERE event_id IS NOT NULL',
      'CREATE INDEX ix_finding_published_at ON ola1.finding (published_at) WHERE published_at IS NOT NULL',
      'CREATE INDEX ix_finding_zone_captured ON ola1.finding (zone_id, captured_at)',
      'CREATE INDEX ix_finding_local_date_shift ON ola1.finding (local_date, shift)',
    ],
  },
  {
    name: 'finding_evidence',
    create: `CREATE TABLE ola1.finding_evidence (
      finding_id uniqueidentifier NOT NULL,
      kind nvarchar(16) ${ID} NOT NULL,
      announced bit NOT NULL,
      expected_sha256 nchar(64) ${ID} NULL,
      expected_bytes bigint NULL,
      expected_source nvarchar(16) ${ID} NULL,
      duration_ms int NULL,
      render nvarchar(max) NULL,
      stored_path nvarchar(400) NULL,
      stored_at datetime2(3) NULL,
      ${source('finding_evidence')},
      CONSTRAINT pk_finding_evidence PRIMARY KEY (finding_id, kind),
      CONSTRAINT fk_finding_evidence_finding FOREIGN KEY (finding_id) REFERENCES ola1.finding (finding_id),
      ${json('finding_evidence', 'render')}
    )`,
  },
  {
    name: 'finding_review',
    create: `CREATE TABLE ola1.finding_review (
      finding_id uniqueidentifier NOT NULL,
      status nvarchar(16) ${ID} NOT NULL,
      decided_at datetime2(3) NOT NULL,
      decided_by_sub nvarchar(128) ${ID} NOT NULL,
      decided_by_name nvarchar(120) NOT NULL,
      decided_by_initials nvarchar(4) NOT NULL,
      reason nvarchar(16) ${ID} NULL,
      note nvarchar(1000) NULL,
      escalated_to nvarchar(60) NULL,
      ${source('finding_review')},
      CONSTRAINT pk_finding_review PRIMARY KEY (finding_id),
      CONSTRAINT fk_finding_review_finding FOREIGN KEY (finding_id) REFERENCES ola1.finding (finding_id)
    )`,
  },
  {
    name: 'finding_preservation',
    create: `CREATE TABLE ola1.finding_preservation (
      finding_id uniqueidentifier NOT NULL,
      reason nvarchar(16) ${ID} NOT NULL,
      at datetime2(3) NOT NULL,
      by_sub nvarchar(128) ${ID} NOT NULL,
      by_name nvarchar(120) NOT NULL,
      by_initials nvarchar(4) NOT NULL,
      ${source('finding_preservation')},
      CONSTRAINT pk_finding_preservation PRIMARY KEY (finding_id),
      CONSTRAINT fk_finding_preservation_finding FOREIGN KEY (finding_id) REFERENCES ola1.finding (finding_id)
    )`,
  },
  {
    name: 'finding_trace',
    create: `CREATE TABLE ola1.finding_trace (
      trace_id bigint IDENTITY(1, 1) NOT NULL,
      finding_id uniqueidentifier NOT NULL,
      step nvarchar(16) ${ID} NOT NULL,
      label nvarchar(1100) NOT NULL,
      at datetime2(3) NOT NULL,
      actor_kind nvarchar(8) ${ID} NOT NULL,
      actor_id nvarchar(64) NULL,
      actor_sub nvarchar(128) ${ID} NULL,
      actor_name nvarchar(120) NULL,
      actor_initials nvarchar(4) NULL,
      detail nvarchar(max) NULL,
      ${source('finding_trace')},
      CONSTRAINT pk_finding_trace PRIMARY KEY (trace_id),
      CONSTRAINT fk_finding_trace_finding FOREIGN KEY (finding_id) REFERENCES ola1.finding (finding_id),
      ${json('finding_trace', 'detail')}
    )`,
    after: ['CREATE INDEX ix_finding_trace_finding ON ola1.finding_trace (finding_id, trace_id)'],
  },
  {
    name: 'observation_period',
    create: `CREATE TABLE ola1.observation_period (
      zone_id nvarchar(16) ${ID} NOT NULL,
      period_start datetime2(3) NOT NULL,
      period_end datetime2(3) NOT NULL,
      point_id nvarchar(8) ${ID} NOT NULL,
      hour_start datetime2(3) NOT NULL,
      shift nvarchar(8) ${ID} NOT NULL,
      condition nvarchar(16) ${ID} NOT NULL,
      observations int NOT NULL,
      compliant int NOT NULL,
      no_helmet int NOT NULL,
      no_vest int NOT NULL,
      data_gap bit NOT NULL,
      ${source('observation_period')},
      CONSTRAINT pk_observation_period PRIMARY KEY (zone_id, period_start),
      CONSTRAINT fk_observation_period_zone FOREIGN KEY (zone_id) REFERENCES ola1.zone (zone_id)
    )`,
    after: ['CREATE INDEX ix_observation_period_point_hour ON ola1.observation_period (point_id, hour_start)'],
  },
  {
    name: 'outage',
    create: `CREATE TABLE ola1.outage (
      outage_id uniqueidentifier NOT NULL,
      point_id nvarchar(8) ${ID} NOT NULL,
      start_at datetime2(3) NOT NULL,
      end_at datetime2(3) NULL,
      cause nvarchar(16) ${ID} NOT NULL,
      note nvarchar(500) NOT NULL,
      ${source('outage')},
      CONSTRAINT pk_outage PRIMARY KEY (outage_id),
      CONSTRAINT fk_outage_point FOREIGN KEY (point_id) REFERENCES ola1.point (point_id)
    )`,
    after: [
      'CREATE INDEX ix_outage_point_start ON ola1.outage (point_id, start_at)',
      'CREATE INDEX ix_outage_open ON ola1.outage (point_id) WHERE end_at IS NULL',
    ],
  },
  {
    name: 'health_event',
    create: `CREATE TABLE ola1.health_event (
      health_id bigint IDENTITY(1, 1) NOT NULL,
      event_id uniqueidentifier NULL,
      point_id nvarchar(8) ${ID} NOT NULL,
      component nvarchar(16) ${ID} NOT NULL,
      camera_id nvarchar(16) ${ID} NULL,
      status nvarchar(16) ${ID} NOT NULL,
      reason nvarchar(32) ${ID} NULL,
      observed_at datetime2(3) NOT NULL,
      ${source('health_event')},
      CONSTRAINT pk_health_event PRIMARY KEY (health_id)
    )`,
    after: [
      'CREATE UNIQUE INDEX ux_health_event_event_id ON ola1.health_event (event_id) WHERE event_id IS NOT NULL',
      'CREATE INDEX ix_health_event_point_observed ON ola1.health_event (point_id, observed_at)',
    ],
  },
  {
    name: 'telemetry_sample',
    create: `CREATE TABLE ola1.telemetry_sample (
      point_id nvarchar(8) ${ID} NOT NULL,
      minute_start datetime2(3) NOT NULL,
      at datetime2(3) NOT NULL,
      no_data bit NOT NULL,
      reason nvarchar(200) NULL,
      battery_soc_pct float NULL,
      solar_w float NULL,
      load_w float NULL,
      link_type nvarchar(16) ${ID} NOT NULL,
      link_latency_ms float NULL,
      edge_temp_c float NULL,
      inference_fps float NULL,
      cameras_online tinyint NOT NULL,
      link_tx_kb float NULL,
      storage_used_pct float NULL,
      ${source('telemetry_sample')},
      CONSTRAINT pk_telemetry_sample PRIMARY KEY (point_id, minute_start)
    )`,
  },
  {
    name: 'incident',
    create: `CREATE TABLE ola1.incident (
      incident_id nvarchar(64) ${ID} NOT NULL,
      point_id nvarchar(8) ${ID} NOT NULL,
      component nvarchar(16) ${ID} NOT NULL,
      title nvarchar(200) NOT NULL,
      note nvarchar(1000) NULL,
      opened_at datetime2(3) NOT NULL,
      status nvarchar(16) ${ID} NOT NULL,
      resolved_at datetime2(3) NULL,
      root_cause nvarchar(500) NULL,
      corrective_action nvarchar(500) NULL,
      assignee_sub nvarchar(128) ${ID} NULL,
      assignee_name nvarchar(120) NULL,
      assignee_initials nvarchar(4) NULL,
      sla_response_minutes int NULL,
      sla_resolution_minutes int NULL,
      response_due_at datetime2(3) NULL,
      resolution_due_at datetime2(3) NULL,
      sla_proposal bit NULL,
      sla_tbd_id nvarchar(20) NULL,
      health_key nvarchar(40) ${ID} NULL,
      ${source('incident')},
      CONSTRAINT pk_incident PRIMARY KEY (incident_id),
      CONSTRAINT fk_incident_point FOREIGN KEY (point_id) REFERENCES ola1.point (point_id)
    )`,
    after: [
      'CREATE INDEX ix_incident_point_opened ON ola1.incident (point_id, opened_at)',
      `CREATE INDEX ix_incident_open_health ON ola1.incident (point_id, health_key) WHERE status <> N'resolved' AND health_key IS NOT NULL`,
    ],
  },
  {
    name: 'maintenance',
    create: `CREATE TABLE ola1.maintenance (
      maintenance_id nvarchar(64) ${ID} NOT NULL,
      point_id nvarchar(8) ${ID} NOT NULL,
      kind nvarchar(40) NOT NULL,
      title nvarchar(200) NOT NULL,
      start_at datetime2(3) NOT NULL,
      end_at datetime2(3) NOT NULL,
      impact nvarchar(500) NOT NULL,
      status nvarchar(40) NOT NULL,
      excluded_from_availability bit NOT NULL,
      ${source('maintenance')},
      CONSTRAINT pk_maintenance PRIMARY KEY (maintenance_id)
    )`,
    after: ['CREATE INDEX ix_maintenance_point_start ON ola1.maintenance (point_id, start_at)'],
  },
  {
    name: 'audit_entry',
    create: `CREATE TABLE ola1.audit_entry (
      audit_seq bigint IDENTITY(1, 1) NOT NULL,
      audit_id nvarchar(64) ${ID} NOT NULL,
      at datetime2(3) NOT NULL,
      action nvarchar(40) ${ID} NOT NULL,
      user_sub nvarchar(128) ${ID} NOT NULL,
      user_name nvarchar(120) NOT NULL,
      user_initials nvarchar(4) NOT NULL,
      role nvarchar(200) NOT NULL,
      target_kind nvarchar(40) ${ID} NULL,
      target_id nvarchar(128) NULL,
      target_code nvarchar(40) NULL,
      target_version int NULL,
      export_id nvarchar(20) ${ID} NULL,
      verification_code nvarchar(12) ${ID} NULL,
      reason nvarchar(500) NULL,
      result nvarchar(8) ${ID} NOT NULL,
      ${source('audit_entry')},
      CONSTRAINT pk_audit_entry PRIMARY KEY CLUSTERED (audit_seq),
      CONSTRAINT uq_audit_entry_audit_id UNIQUE (audit_id)
    )`,
    after: [
      'CREATE INDEX ix_audit_entry_at ON ola1.audit_entry (at)',
      'CREATE INDEX ix_audit_entry_user_at ON ola1.audit_entry (user_sub, at)',
      'CREATE INDEX ix_audit_entry_action_at ON ola1.audit_entry (action, at)',
      'CREATE INDEX ix_audit_entry_target ON ola1.audit_entry (target_kind, target_id)',
    ],
  },
  {
    name: 'evidence_export',
    create: `CREATE TABLE ola1.evidence_export (
      export_id nvarchar(20) ${ID} NOT NULL,
      local_year smallint NOT NULL,
      sequence int NOT NULL,
      finding_id uniqueidentifier NOT NULL,
      exported_at datetime2(3) NOT NULL,
      by_sub nvarchar(128) ${ID} NOT NULL,
      by_name nvarchar(120) NOT NULL,
      by_initials nvarchar(4) NOT NULL,
      exporter_role nvarchar(40) NOT NULL,
      reason nvarchar(500) NOT NULL,
      verification_code nvarchar(12) ${ID} NOT NULL,
      audit_id nvarchar(64) ${ID} NOT NULL,
      ${source('evidence_export')},
      CONSTRAINT pk_evidence_export PRIMARY KEY (export_id),
      CONSTRAINT uq_evidence_export_year_sequence UNIQUE (local_year, sequence),
      CONSTRAINT fk_evidence_export_finding FOREIGN KEY (finding_id) REFERENCES ola1.finding (finding_id),
      CONSTRAINT fk_evidence_export_audit FOREIGN KEY (audit_id) REFERENCES ola1.audit_entry (audit_id)
    )`,
  },
  {
    name: 'app_user',
    create: `CREATE TABLE ola1.app_user (
      sub nvarchar(128) ${ID} NOT NULL,
      name nvarchar(120) NOT NULL,
      initials nvarchar(4) NOT NULL,
      roles nvarchar(max) NOT NULL,
      last_seen_at datetime2(3) NULL,
      is_seed_actor bit NOT NULL,
      ${source('app_user')},
      CONSTRAINT pk_app_user PRIMARY KEY (sub),
      ${json('app_user', 'roles')}
    )`,
    after: ['CREATE INDEX ix_app_user_last_seen ON ola1.app_user (last_seen_at)'],
  },
  {
    name: 'user_scope',
    create: `CREATE TABLE ola1.user_scope (
      sub nvarchar(128) ${ID} NOT NULL,
      ${source('user_scope')},
      all_points bit NOT NULL,
      updated_at datetime2(3) NOT NULL,
      CONSTRAINT pk_user_scope PRIMARY KEY (sub, source)
    )`,
  },
  {
    name: 'user_scope_point',
    create: `CREATE TABLE ola1.user_scope_point (
      sub nvarchar(128) ${ID} NOT NULL,
      ${source('user_scope_point')},
      point_id nvarchar(8) ${ID} NOT NULL,
      CONSTRAINT pk_user_scope_point PRIMARY KEY (sub, source, point_id),
      CONSTRAINT fk_user_scope_point_scope FOREIGN KEY (sub, source) REFERENCES ola1.user_scope (sub, source),
      CONSTRAINT fk_user_scope_point_point FOREIGN KEY (point_id) REFERENCES ola1.point (point_id)
    )`,
  },
  {
    name: 'zone_version',
    create: `CREATE TABLE ola1.zone_version (
      point_id nvarchar(8) ${ID} NOT NULL,
      version int NOT NULL,
      published_at datetime2(3) NULL,
      by_sub nvarchar(128) ${ID} NOT NULL,
      by_name nvarchar(120) NOT NULL,
      by_initials nvarchar(4) NOT NULL,
      reason nvarchar(500) NULL,
      status nvarchar(20) ${ID} NULL,
      changes nvarchar(max) NOT NULL,
      zones nvarchar(max) NULL,
      ${source('zone_version')},
      CONSTRAINT pk_zone_version PRIMARY KEY (point_id, version),
      CONSTRAINT fk_zone_version_point FOREIGN KEY (point_id) REFERENCES ola1.point (point_id),
      ${json('zone_version', 'changes')},
      ${json('zone_version', 'zones')}
    )`,
  },
  {
    name: 'zone_draft',
    create: `CREATE TABLE ola1.zone_draft (
      point_id nvarchar(8) ${ID} NOT NULL,
      zones nvarchar(max) NOT NULL,
      by_sub nvarchar(128) ${ID} NULL,
      by_name nvarchar(120) NULL,
      by_initials nvarchar(4) NULL,
      updated_at datetime2(3) NOT NULL,
      ${source('zone_draft')},
      CONSTRAINT pk_zone_draft PRIMARY KEY (point_id),
      ${json('zone_draft', 'zones')}
    )`,
  },
  {
    name: 'point_zone_state',
    create: `CREATE TABLE ola1.point_zone_state (
      point_id nvarchar(8) ${ID} NOT NULL,
      delivery nvarchar(20) ${ID} NOT NULL,
      updated_at datetime2(3) NOT NULL,
      ${source('point_zone_state')},
      CONSTRAINT pk_point_zone_state PRIMARY KEY (point_id)
    )`,
  },
  {
    name: 'event_rule',
    create: `CREATE TABLE ola1.event_rule (
      rule_id nvarchar(40) ${ID} NOT NULL,
      label nvarchar(60) NOT NULL,
      severity nvarchar(16) ${ID} NOT NULL,
      rule_text nvarchar(200) NOT NULL,
      min_confidence float NOT NULL,
      active bit NOT NULL,
      requirement_ids nvarchar(max) NOT NULL,
      params nvarchar(max) NULL,
      is_draft bit NOT NULL,
      position int NOT NULL,
      updated_at datetime2(3) NOT NULL,
      ${source('event_rule')},
      CONSTRAINT pk_event_rule PRIMARY KEY (rule_id),
      ${json('event_rule', 'requirement_ids')},
      ${json('event_rule', 'params')}
    )`,
  },
  {
    name: 'report_schedule_version',
    create: `CREATE TABLE ola1.report_schedule_version (
      version_id bigint IDENTITY(1, 1) NOT NULL,
      report_type nvarchar(16) ${ID} NOT NULL,
      since datetime2(3) NOT NULL,
      time nvarchar(20) NULL,
      time_zone nvarchar(40) NOT NULL,
      language nvarchar(2) ${ID} NOT NULL,
      recipients nvarchar(max) NOT NULL,
      publish_to_sharepoint bit NOT NULL,
      active bit NOT NULL,
      tbd_id nvarchar(20) NULL,
      ${source('report_schedule_version')},
      CONSTRAINT pk_report_schedule_version PRIMARY KEY (version_id),
      ${json('report_schedule_version', 'recipients')}
    )`,
    after: ['CREATE INDEX ix_report_schedule_version_type_since ON ola1.report_schedule_version (report_type, since)'],
  },
  {
    name: 'report_request',
    create: `CREATE TABLE ola1.report_request (
      report_id nvarchar(44) ${ID} NOT NULL,
      report_type nvarchar(16) ${ID} NOT NULL,
      label nvarchar(200) NOT NULL,
      period_from datetime2(3) NULL,
      period_to datetime2(3) NULL,
      requested_at datetime2(3) NOT NULL,
      generated_at datetime2(3) NULL,
      delivery nvarchar(16) ${ID} NOT NULL,
      languages nvarchar(max) NOT NULL,
      formats nvarchar(max) NOT NULL,
      summary nvarchar(max) NULL,
      ${source('report_request')},
      CONSTRAINT pk_report_request PRIMARY KEY (report_id),
      ${json('report_request', 'languages')},
      ${json('report_request', 'formats')},
      ${json('report_request', 'summary')}
    )`,
    after: ['CREATE INDEX ix_report_request_requested ON ola1.report_request (requested_at)'],
  },
  {
    name: 'camera_snapshot',
    create: `CREATE TABLE ola1.camera_snapshot (
      camera_id nvarchar(16) ${ID} NOT NULL,
      stored_path nvarchar(400) NOT NULL,
      captured_at datetime2(3) NOT NULL,
      ${source('camera_snapshot')},
      CONSTRAINT pk_camera_snapshot PRIMARY KEY (camera_id)
    )`,
  },
  {
    name: 'snapshot_receipt',
    create: `CREATE TABLE ola1.snapshot_receipt (
      camera_id nvarchar(16) ${ID} NOT NULL,
      received_at datetime2(3) NOT NULL,
      ${source('snapshot_receipt')},
      CONSTRAINT pk_snapshot_receipt PRIMARY KEY (camera_id, received_at)
    )`,
  },
  {
    name: 'counter',
    create: `CREATE TABLE ola1.counter (
      name nvarchar(16) ${ID} NOT NULL,
      scope_year smallint NOT NULL,
      last_value bigint NOT NULL,
      CONSTRAINT pk_counter PRIMARY KEY (name, scope_year)
    )`,
    // `export` rows (one per local year) are inserted by the app on the first export of each year.
    after: [`INSERT INTO ola1.counter (name, scope_year, last_value) VALUES (N'finding', 0, 0), (N'incident', 0, 0)`],
  },
  {
    name: 'seed_import',
    create: `CREATE TABLE ola1.seed_import (
      import_id int NOT NULL,
      seed_now datetime2(3) NOT NULL,
      generated_at datetime2(3) NOT NULL,
      seed bigint NOT NULL,
      window_days smallint NOT NULL,
      counts nvarchar(max) NOT NULL,
      imported_at datetime2(3) NOT NULL,
      CONSTRAINT pk_seed_import PRIMARY KEY (import_id),
      CONSTRAINT ck_seed_import_single CHECK (import_id = 1),
      ${json('seed_import', 'counts')}
    )`,
  },
]

/** Tables of this migration, in creation order. */
export const TABLE_NAMES: readonly string[] = TABLES.map(table => table.name)

async function run(db: Kysely<unknown>, statement: string): Promise<void> {
  await sql.raw(statement).execute(db)
}

export async function up(db: Kysely<unknown>): Promise<void> {
  // db-init creates the schema in development. In Azure there is no db-init.
  await run(db, `IF SCHEMA_ID(N'ola1') IS NULL EXEC(N'CREATE SCHEMA ola1')`)
  for (const table of TABLES) {
    await run(db, table.create)
    for (const statement of table.after ?? []) await run(db, statement)
  }
  // Role of the runtime user. db-init creates it in development (the membership needs it); here it is created only
  // when missing. This migration owns every GRANT and DENY of the role (ADR 0025 section 6).
  await run(db, `IF DATABASE_PRINCIPAL_ID(N'ola1_app') IS NULL CREATE ROLE ola1_app`)
  await run(db, 'GRANT SELECT, INSERT, UPDATE, DELETE ON SCHEMA::ola1 TO ola1_app')
  // Insert only: an object DENY wins over the schema GRANT. No permission on schema `migration`.
  await run(db, 'DENY UPDATE, DELETE ON OBJECT::ola1.audit_entry TO ola1_app')
  await run(db, 'DENY UPDATE, DELETE ON OBJECT::ola1.evidence_export TO ola1_app')
}

/**
 * Drops the tables and revokes the schema GRANT (the DENYs go with their tables). The schema `ola1` and the role
 * `ola1_app` stay: db-init may have created them, and the role keeps the membership of the runtime user.
 */
export async function down(db: Kysely<unknown>): Promise<void> {
  await run(db, 'REVOKE SELECT, INSERT, UPDATE, DELETE ON SCHEMA::ola1 FROM ola1_app')
  for (const table of [...TABLES].reverse()) await run(db, `DROP TABLE IF EXISTS ola1.${table.name}`)
}

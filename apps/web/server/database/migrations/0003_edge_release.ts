// Third migration: the releases of the edge update (ADR 0028). One row per release of a point: the desired software
// and model versions with their artifacts, who published it, and the last progress that the edge reported.
//
// Same rules as 0001 (ADR 0025 section 8): fixed DDL text only, Azure SQL Database compatible, identifiers and
// enumerations with the binary collation, instants as datetime2(3) UTC. The enumerations of this table have a CHECK:
// their values belong to the platform and the contract 2.1, and a wrong status must never load.
// Privileges: the schema GRANT of 0002 covers the new table (full DML for `tower_app`, TABLE_PRIVILEGES 'full').
import { sql } from 'kysely'
import type { Kysely } from 'kysely'

const ID = 'COLLATE Latin1_General_100_BIN2'
const SOURCE_VALUES = `N'seed', N'live', N'user', N'derived', N'system'`
const STATUS_VALUES = `N'pending_delivery', N'in_progress', N'applied', N'rolled_back', N'rejected', N'failed'`
const PHASE_VALUES = `N'received', N'waiting', N'downloading', N'verifying', N'installing', N'health_check', N'applied', N'rolled_back', N'rejected', N'failed'`
const ERROR_VALUES = `N'bad_signature', N'wrong_point', N'stale_sequence', N'low_battery', N'download_failed', N'hash_mismatch', N'storage_full', N'health_check_failed', N'internal'`
const ARTIFACT_NAME = `N'[a-z0-9]%'`
const SHA256_CHARS = `N'%[^0-9a-f]%'`

const CREATE = `CREATE TABLE tower.edge_release (
  release_id uniqueidentifier NOT NULL,
  point_id nvarchar(8) ${ID} NOT NULL,
  sequence int NOT NULL,
  software_version nvarchar(40) NOT NULL,
  software_artifact nvarchar(64) ${ID} NOT NULL,
  software_sha256 nchar(64) ${ID} NOT NULL,
  software_bytes bigint NOT NULL,
  model_version nvarchar(40) NOT NULL,
  model_artifact nvarchar(64) ${ID} NOT NULL,
  model_sha256 nchar(64) ${ID} NOT NULL,
  model_bytes bigint NOT NULL,
  min_battery_pct tinyint NOT NULL,
  published_at datetime2(3) NOT NULL,
  by_sub nvarchar(128) ${ID} NOT NULL,
  by_name nvarchar(120) NOT NULL,
  by_initials nvarchar(4) NOT NULL,
  reason nvarchar(500) NOT NULL,
  status nvarchar(20) ${ID} NOT NULL,
  phase nvarchar(20) ${ID} NULL,
  progress_pct float NULL,
  error_code nvarchar(32) ${ID} NULL,
  updated_at datetime2(3) NOT NULL,
  source nvarchar(8) ${ID} NOT NULL CONSTRAINT ck_edge_release_source CHECK (source IN (${SOURCE_VALUES})),
  CONSTRAINT pk_edge_release PRIMARY KEY (release_id),
  CONSTRAINT fk_edge_release_point FOREIGN KEY (point_id) REFERENCES tower.point (point_id),
  CONSTRAINT uq_edge_release_point_sequence UNIQUE (point_id, sequence),
  CONSTRAINT ck_edge_release_sequence CHECK (sequence >= 1),
  CONSTRAINT ck_edge_release_status CHECK (status IN (${STATUS_VALUES})),
  CONSTRAINT ck_edge_release_phase CHECK (phase IN (${PHASE_VALUES})),
  CONSTRAINT ck_edge_release_error_code CHECK (error_code IN (${ERROR_VALUES})),
  CONSTRAINT ck_edge_release_progress CHECK (progress_pct >= 0 AND progress_pct <= 100),
  CONSTRAINT ck_edge_release_battery CHECK (min_battery_pct <= 100),
  CONSTRAINT ck_edge_release_bytes CHECK (software_bytes >= 1 AND model_bytes >= 1),
  CONSTRAINT ck_edge_release_artifacts CHECK (software_artifact LIKE ${ARTIFACT_NAME} AND model_artifact LIKE ${ARTIFACT_NAME} AND software_artifact <> model_artifact),
  CONSTRAINT ck_edge_release_sha256 CHECK (software_sha256 NOT LIKE ${SHA256_CHARS} AND model_sha256 NOT LIKE ${SHA256_CHARS})
)`

async function run(db: Kysely<unknown>, statement: string): Promise<void> {
  await sql.raw(statement).execute(db)
}

export async function up(db: Kysely<unknown>): Promise<void> {
  await run(db, CREATE)
  // The releases that the edge has not finished, per point (redelivery after a connect, the progress view).
  await run(db, 'CREATE INDEX ix_edge_release_point_status ON tower.edge_release (point_id, status)')
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await run(db, 'DROP TABLE IF EXISTS tower.edge_release')
}

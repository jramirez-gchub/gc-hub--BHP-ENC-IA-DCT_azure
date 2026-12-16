// Fourth migration: the load of the edge in the telemetry samples (contract 2.1, optional fields). Five nullable
// columns on `tower.telemetry_sample`: CPU and GPU load, video frames and analysed frames since the previous sample,
// and the mean cost of one analysed frame. A sample of the seed or of an older edge keeps them NULL.
//
// Same rules as 0001 (ADR 0025 section 8): fixed DDL text only, Azure SQL Database compatible. Privileges: the schema
// GRANT of 0002 already covers the table (full DML for `tower_app`), and a new column needs no new GRANT. The ranges
// are checked by the contract before a value gets here, as for the other columns of the table.
import { sql } from 'kysely'
import type { Kysely } from 'kysely'

const ADD = `ALTER TABLE tower.telemetry_sample ADD
  cpu_pct float NULL,
  gpu_pct float NULL,
  frames_video int NULL,
  frames_analyzed int NULL,
  inference_ms float NULL`

const DROP = `ALTER TABLE tower.telemetry_sample DROP COLUMN cpu_pct, gpu_pct, frames_video, frames_analyzed, inference_ms`

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql.raw(ADD).execute(db)
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql.raw(DROP).execute(db)
}

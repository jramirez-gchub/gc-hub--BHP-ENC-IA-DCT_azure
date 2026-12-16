// Fifth migration: the two anonymous additions of contract 2.2 (ADR 0034). One nullable JSON column on `tower.finding`
// (`path`: the points of the path of the person during the episode, normalized to the frame) and one on
// `tower.observation_period` (`occupancy`: the grid of counts per cell of one camera and one period). Neither holds an
// id of a person: the edge never sends one. A finding or a period of the seed or of an older edge keeps them NULL.
//
// Same rules as 0001 (ADR 0025 section 8): fixed DDL text only, Azure SQL Database compatible. Privileges: the schema
// GRANT of 0002 already covers both tables; a new column needs no new GRANT. The shape is checked by the contract
// before a value gets here, so the database only checks that the text is JSON, as for the other JSON columns.
import { sql } from 'kysely'
import type { Kysely } from 'kysely'

const ADD_FINDING = `ALTER TABLE tower.finding ADD
  path nvarchar(max) NULL CONSTRAINT ck_finding_path_json CHECK (ISJSON(path) = 1)`

const ADD_OBSERVATION = `ALTER TABLE tower.observation_period ADD
  occupancy nvarchar(max) NULL CONSTRAINT ck_observation_period_occupancy_json CHECK (ISJSON(occupancy) = 1)`

const DROP_FINDING = `ALTER TABLE tower.finding DROP CONSTRAINT ck_finding_path_json`
const DROP_FINDING_COLUMN = `ALTER TABLE tower.finding DROP COLUMN path`
const DROP_OBSERVATION = `ALTER TABLE tower.observation_period DROP CONSTRAINT ck_observation_period_occupancy_json`
const DROP_OBSERVATION_COLUMN = `ALTER TABLE tower.observation_period DROP COLUMN occupancy`

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql.raw(ADD_FINDING).execute(db)
  await sql.raw(ADD_OBSERVATION).execute(db)
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql.raw(DROP_OBSERVATION).execute(db)
  await sql.raw(DROP_OBSERVATION_COLUMN).execute(db)
  await sql.raw(DROP_FINDING).execute(db)
  await sql.raw(DROP_FINDING_COLUMN).execute(db)
}

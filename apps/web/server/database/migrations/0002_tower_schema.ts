// Second migration: the name "Ola 1" leaves the system (ADR 0029). The tables of 0001 move from schema `ola1` to schema
// `tower`, and the role `ola1_app` becomes `tower_app` with the same members and the same privileges (ADR 0025 section 6).
//
// Same rules as 0001 (ADR 0025 section 8): fixed DDL text only, no value from outside. ALTER SCHEMA ... TRANSFER keeps
// the rows, the constraints and the indexes, but drops the permissions on each moved object, so the DENYs of the insert-
// only tables are made again. Migration 0001 stays as it was applied: it still creates `ola1` and `ola1_app`.
import { sql } from 'kysely'
import type { Kysely } from 'kysely'
import { TABLE_NAMES } from './0001_ola1_initial.ts'

/** Tables where the app role may only insert (ADR 0025 section 6). */
const INSERT_ONLY = ['audit_entry', 'evidence_export'] as const

async function run(db: Kysely<unknown>, statement: string): Promise<void> {
  await sql.raw(statement).execute(db)
}

/**
 * Moves the members of role `from` to role `to`, then drops `from`. When `to` does not exist, renames `from` instead:
 * the members stay. db-init creates the role of the current name in development, so both cases happen.
 */
async function moveRole(db: Kysely<unknown>, from: string, to: string): Promise<void> {
  await run(db, `IF DATABASE_PRINCIPAL_ID(N'${from}') IS NOT NULL AND DATABASE_PRINCIPAL_ID(N'${to}') IS NULL
    ALTER ROLE ${from} WITH NAME = ${to}`)
  await run(db, `IF DATABASE_PRINCIPAL_ID(N'${from}') IS NOT NULL
BEGIN
  DECLARE @member sysname, @statement nvarchar(max);
  DECLARE members CURSOR LOCAL FAST_FORWARD FOR
    SELECT p.name FROM sys.database_role_members r
    JOIN sys.database_principals p ON p.principal_id = r.member_principal_id
    WHERE r.role_principal_id = DATABASE_PRINCIPAL_ID(N'${from}');
  OPEN members;
  FETCH NEXT FROM members INTO @member;
  WHILE @@FETCH_STATUS = 0
  BEGIN
    IF IS_ROLEMEMBER(N'${to}', @member) = 0
    BEGIN
      SET @statement = N'ALTER ROLE ${to} ADD MEMBER ' + QUOTENAME(@member);
      EXEC(@statement);
    END;
    SET @statement = N'ALTER ROLE ${from} DROP MEMBER ' + QUOTENAME(@member);
    EXEC(@statement);
    FETCH NEXT FROM members INTO @member;
  END;
  CLOSE members;
  DEALLOCATE members;
  DROP ROLE ${from};
END`)
}

/** Moves every table of 0001 from schema `from` to schema `to`, with the privileges of `role` (renamed from `oldRole`). */
async function move(db: Kysely<unknown>, from: string, to: string, oldRole: string, role: string): Promise<void> {
  await run(db, `IF SCHEMA_ID(N'${to}') IS NULL EXEC(N'CREATE SCHEMA ${to}')`)
  await run(db, `REVOKE SELECT, INSERT, UPDATE, DELETE ON SCHEMA::${from} FROM ${oldRole}`)
  for (const table of TABLE_NAMES) await run(db, `ALTER SCHEMA ${to} TRANSFER ${from}.${table}`)
  await moveRole(db, oldRole, role)
  await run(db, `GRANT SELECT, INSERT, UPDATE, DELETE ON SCHEMA::${to} TO ${role}`)
  for (const table of INSERT_ONLY) await run(db, `DENY UPDATE, DELETE ON OBJECT::${to}.${table} TO ${role}`)
}

export async function up(db: Kysely<unknown>): Promise<void> {
  await move(db, 'ola1', 'tower', 'ola1_app', 'tower_app')
  // The old schema is empty now. 0001 created it only for its tables.
  await run(db, `IF SCHEMA_ID(N'ola1') IS NOT NULL AND NOT EXISTS (SELECT 1 FROM sys.objects WHERE schema_id = SCHEMA_ID(N'ola1'))
    DROP SCHEMA ola1`)
}

/** Moves the tables back to `ola1`, so the `down` of 0001 finds them. The schema `tower` stays: db-init may have made it. */
export async function down(db: Kysely<unknown>): Promise<void> {
  await move(db, 'tower', 'ola1', 'tower_app', 'ola1_app')
}

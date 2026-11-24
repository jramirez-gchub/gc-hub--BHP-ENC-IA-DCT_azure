-- Users, role, memberships and schema of one development database (ADR 0025). Included twice by init.sql, with the
-- sqlcmd variable DbName set to `gchub` and then to `gchub_test`. Idempotent.
USE $(DbName);
GO

IF USER_ID(N'gchub_owner') IS NULL
    CREATE USER gchub_owner FOR LOGIN gchub_owner;
IF USER_ID(N'gchub_app') IS NULL
    CREATE USER gchub_app FOR LOGIN gchub_app;
GO

-- The first migration also creates this role when it is missing (Azure SQL Database has no db-init).
-- The membership needs the role before the first migration.
IF DATABASE_PRINCIPAL_ID(N'ola1_app') IS NULL
    CREATE ROLE ola1_app;
GO

IF NOT EXISTS (
    SELECT 1 FROM sys.database_role_members m
    WHERE m.role_principal_id = DATABASE_PRINCIPAL_ID(N'ola1_app') AND m.member_principal_id = DATABASE_PRINCIPAL_ID(N'gchub_app'))
    ALTER ROLE ola1_app ADD MEMBER gchub_app;
GO

-- CREATE SCHEMA must be the only statement of its batch, so it runs through EXEC.
IF SCHEMA_ID(N'ola1') IS NULL
    EXEC(N'CREATE SCHEMA ola1 AUTHORIZATION gchub_owner');
GO

-- Keeps the owner right if the schema was made by an older version of this script.
IF (SELECT principal_id FROM sys.schemas WHERE name = N'ola1') <> DATABASE_PRINCIPAL_ID(N'gchub_owner')
    ALTER AUTHORIZATION ON SCHEMA::ola1 TO gchub_owner;
GO

ALTER USER gchub_owner WITH DEFAULT_SCHEMA = ola1;
ALTER USER gchub_app WITH DEFAULT_SCHEMA = ola1;
GO

-- The migrations run as a member of db_owner of this database only (ADR 0025 section 6): the Kysely migrator takes its
-- lock with sp_getapplock @DbPrincipal = 'dbo', and it creates its own schema `migration`. The runtime user gets CONNECT
-- and the role ola1_app, nothing else. The migrations own every GRANT and DENY of ola1_app.
GRANT CONNECT TO gchub_owner;
GRANT CONNECT TO gchub_app;
IF IS_ROLEMEMBER(N'db_owner', N'gchub_owner') = 0
    ALTER ROLE db_owner ADD MEMBER gchub_owner;
GO

PRINT 'db-init: database $(DbName) ready.';
GO

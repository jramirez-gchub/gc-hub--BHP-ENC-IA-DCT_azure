-- Idempotent bootstrap of the development database (ADR 0025). Run by the `db-init` service as `sa`.
-- Passwords come from sqlcmd scripting variables read from the environment: they never appear in the command line.
-- Safe to run on every `make up`: it creates what is missing and keeps the login passwords in sync with .env.
-- Privileges:
--   gchub_owner  migrations only: member of db_owner of database gchub (the Kysely migrator needs it for
--                sp_getapplock @DbPrincipal = 'dbo', ADR 0025 section 6). Nothing server-level. Never given to `web`.
--   gchub_app    runtime: member of role ola1_app. The migrations grant object permissions to that role.
--                No DDL rights, not db_owner, not db_ddladmin.
-- `public` gets nothing extra. Mixed-mode authentication is on by default in the Linux image.
SET NOCOUNT ON;
GO

IF DB_ID(N'gchub') IS NULL
    CREATE DATABASE gchub COLLATE Latin1_General_100_CI_AS_SC_UTF8;
GO

IF SUSER_ID(N'gchub_owner') IS NULL
    CREATE LOGIN gchub_owner WITH PASSWORD = '$(MSSQL_OWNER_PASSWORD)', CHECK_POLICY = ON, DEFAULT_DATABASE = gchub;
ELSE
    ALTER LOGIN gchub_owner WITH PASSWORD = '$(MSSQL_OWNER_PASSWORD)', DEFAULT_DATABASE = gchub, CHECK_POLICY = ON;
GO

IF SUSER_ID(N'gchub_app') IS NULL
    CREATE LOGIN gchub_app WITH PASSWORD = '$(MSSQL_APP_PASSWORD)', CHECK_POLICY = ON, DEFAULT_DATABASE = gchub;
ELSE
    ALTER LOGIN gchub_app WITH PASSWORD = '$(MSSQL_APP_PASSWORD)', DEFAULT_DATABASE = gchub, CHECK_POLICY = ON;
GO

USE gchub;
GO

IF USER_ID(N'gchub_owner') IS NULL
    CREATE USER gchub_owner FOR LOGIN gchub_owner;
IF USER_ID(N'gchub_app') IS NULL
    CREATE USER gchub_app FOR LOGIN gchub_app;
GO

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
-- and the role ola1_app, nothing else.
GRANT CONNECT TO gchub_owner;
GRANT CONNECT TO gchub_app;
IF IS_ROLEMEMBER(N'db_owner', N'gchub_owner') = 0
    ALTER ROLE db_owner ADD MEMBER gchub_owner;
GO

PRINT 'db-init: database gchub ready.';
GO

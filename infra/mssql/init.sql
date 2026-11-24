-- Idempotent bootstrap of the development databases (ADR 0025). Run by the `db-init` service as `sa`.
-- Passwords come from sqlcmd scripting variables read from the environment: they never appear in the command line.
-- Safe to run on every `make up`: it creates what is missing and keeps the login passwords in sync with .env.
-- Databases:
--   gchub        the development database of the app (`make dev`, `make up`).
--   gchub_test   the database of the integration tests (`make test-db`). The tests wipe it. Same users, role and
--                memberships as gchub, so the tests see the privileges of the app. Every destructive test helper
--                refuses to run on a database with another name.
-- Privileges (per database, see init-db.sql):
--   gchub_owner  migrations only: member of db_owner of the database (the Kysely migrator needs it for
--                sp_getapplock @DbPrincipal = 'dbo', ADR 0025 section 6). Nothing server-level. Never given to `web`.
--   gchub_app    runtime: member of role ola1_app. The migrations grant object permissions to that role.
--                No DDL rights, not db_owner, not db_ddladmin.
-- `public` gets nothing extra. Mixed-mode authentication is on by default in the Linux image.
SET NOCOUNT ON;
GO

IF DB_ID(N'gchub') IS NULL
    CREATE DATABASE gchub COLLATE Latin1_General_100_CI_AS_SC_UTF8;
GO

IF DB_ID(N'gchub_test') IS NULL
    CREATE DATABASE gchub_test COLLATE Latin1_General_100_CI_AS_SC_UTF8;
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

:setvar DbName gchub
:r /init/init-db.sql

:setvar DbName gchub_test
:r /init/init-db.sql

PRINT 'db-init: databases gchub and gchub_test ready.';
GO

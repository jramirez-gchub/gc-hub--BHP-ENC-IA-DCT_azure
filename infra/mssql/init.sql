-- Idempotent bootstrap of the development databases (ADR 0025). Run by the `db-init` service as `sa`.
-- Passwords come from sqlcmd scripting variables read from the environment: they never appear in the command line.
-- Safe to run on every `make up`: it creates what is missing and keeps the login passwords in sync with .env.
-- Databases and logins (each database has its own pair of logins, with no user in the other database):
--   gchub        the development database of the app (`make dev`, `make up`). Logins gchub_owner and gchub_app.
--   gchub_test   the database of the integration tests (`make test-db`). The tests wipe it. Logins gchub_test_owner and
--                gchub_test_app. Same roles and memberships as gchub, so the tests see the privileges of the app.
--                A test run has only the test logins: they cannot open gchub, and the dev logins cannot open gchub_test.
--                Every destructive test helper also refuses to run on a database with another name.
-- Privileges (per database, see init-db.sql):
--   <owner>      migrations only: member of db_owner of its database (the Kysely migrator needs it for
--                sp_getapplock @DbPrincipal = 'dbo', ADR 0025 section 6). Nothing server-level. Never given to `web`.
--   <app>        runtime: member of role tower_app. The migrations grant object permissions to that role.
--                No DDL rights, not db_owner, not db_ddladmin.
-- If an older version of this script made gchub_test with the dev logins, init-db.sql removes their users there.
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

IF SUSER_ID(N'gchub_test_owner') IS NULL
    CREATE LOGIN gchub_test_owner WITH PASSWORD = '$(MSSQL_TEST_OWNER_PASSWORD)', CHECK_POLICY = ON, DEFAULT_DATABASE = gchub_test;
ELSE
    ALTER LOGIN gchub_test_owner WITH PASSWORD = '$(MSSQL_TEST_OWNER_PASSWORD)', DEFAULT_DATABASE = gchub_test, CHECK_POLICY = ON;
GO

IF SUSER_ID(N'gchub_test_app') IS NULL
    CREATE LOGIN gchub_test_app WITH PASSWORD = '$(MSSQL_TEST_APP_PASSWORD)', CHECK_POLICY = ON, DEFAULT_DATABASE = gchub_test;
ELSE
    ALTER LOGIN gchub_test_app WITH PASSWORD = '$(MSSQL_TEST_APP_PASSWORD)', DEFAULT_DATABASE = gchub_test, CHECK_POLICY = ON;
GO

-- One script for both databases. ForeignOwner and ForeignApp are the logins of the OTHER database: init-db.sql removes
-- their users here (idempotent), so no login works in both databases.
:setvar DbName gchub
:setvar OwnerLogin gchub_owner
:setvar AppLogin gchub_app
:setvar ForeignOwner gchub_test_owner
:setvar ForeignApp gchub_test_app
:r /init/init-db.sql

:setvar DbName gchub_test
:setvar OwnerLogin gchub_test_owner
:setvar AppLogin gchub_test_app
:setvar ForeignOwner gchub_owner
:setvar ForeignApp gchub_app
:r /init/init-db.sql

PRINT 'db-init: databases gchub and gchub_test ready.';
GO

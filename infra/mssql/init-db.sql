-- Users, role, memberships and schema of one development database (ADR 0025). Included twice by init.sql with the sqlcmd
-- variables DbName, OwnerLogin, AppLogin (the logins of this database) and ForeignOwner, ForeignApp (the logins of the
-- other database). Idempotent.
USE $(DbName);
GO

IF USER_ID(N'$(OwnerLogin)') IS NULL
    CREATE USER $(OwnerLogin) FOR LOGIN $(OwnerLogin);
IF USER_ID(N'$(AppLogin)') IS NULL
    CREATE USER $(AppLogin) FOR LOGIN $(AppLogin);
GO

-- Migration 0001 creates the old role ola1_app when it is missing (Azure SQL Database has no db-init). Migration 0002
-- renames it to tower_app, or moves its members to this role when this script made it first.
-- The membership needs the role before the first migration.
IF DATABASE_PRINCIPAL_ID(N'tower_app') IS NULL
    CREATE ROLE tower_app;
GO

IF NOT EXISTS (
    SELECT 1 FROM sys.database_role_members m
    WHERE m.role_principal_id = DATABASE_PRINCIPAL_ID(N'tower_app') AND m.member_principal_id = DATABASE_PRINCIPAL_ID(N'$(AppLogin)'))
    ALTER ROLE tower_app ADD MEMBER $(AppLogin);
GO

-- CREATE SCHEMA must be the only statement of its batch, so it runs through EXEC.
IF SCHEMA_ID(N'tower') IS NULL
    EXEC(N'CREATE SCHEMA tower AUTHORIZATION $(OwnerLogin)');
GO

-- Moves schema ownership to $(OwnerLogin): schema tower if an older version of this script made it with another owner,
-- and every schema of the users of the other database (they are dropped below). ALTER AUTHORIZATION drops the
-- permissions on the schema and on its objects (the GRANTs and DENYs of role tower_app, made by the migrations), so the
-- script saves and restores them.
DECLARE @schema sysname, @schema_id int, @move nvarchar(max);
DECLARE moved_schemas CURSOR LOCAL FAST_FORWARD FOR
    SELECT s.name, s.schema_id FROM sys.schemas s
    WHERE (s.name = N'tower' AND s.principal_id <> DATABASE_PRINCIPAL_ID(N'$(OwnerLogin)'))
       OR s.principal_id IN (DATABASE_PRINCIPAL_ID(N'$(ForeignOwner)'), DATABASE_PRINCIPAL_ID(N'$(ForeignApp)'));
OPEN moved_schemas;
FETCH NEXT FROM moved_schemas INTO @schema, @schema_id;
WHILE @@FETCH_STATUS = 0
BEGIN
    SELECT @move = N'ALTER AUTHORIZATION ON SCHEMA::' + QUOTENAME(@schema) + N' TO $(OwnerLogin);';
    SELECT @move += CASE p.state_desc WHEN N'GRANT_WITH_GRANT_OPTION' THEN N'GRANT' ELSE p.state_desc END
        + N' ' + p.permission_name + N' ON SCHEMA::' + QUOTENAME(@schema) + N' TO ' + QUOTENAME(g.name)
        + CASE p.state_desc WHEN N'GRANT_WITH_GRANT_OPTION' THEN N' WITH GRANT OPTION' ELSE N'' END + N';'
    FROM sys.database_permissions p
    JOIN sys.database_principals g ON g.principal_id = p.grantee_principal_id
    WHERE p.class = 3 AND p.major_id = @schema_id AND g.name NOT IN (N'$(ForeignOwner)', N'$(ForeignApp)');
    -- Same for the permissions on the objects of the schema (the DENYs of the insert-only tables).
    SELECT @move += CASE p.state_desc WHEN N'GRANT_WITH_GRANT_OPTION' THEN N'GRANT' ELSE p.state_desc END
        + N' ' + p.permission_name + N' ON OBJECT::' + QUOTENAME(@schema) + N'.' + QUOTENAME(o.name)
        + CASE WHEN p.minor_id > 0 THEN N'(' + QUOTENAME(COL_NAME(p.major_id, p.minor_id)) + N')' ELSE N'' END
        + N' TO ' + QUOTENAME(g.name)
        + CASE p.state_desc WHEN N'GRANT_WITH_GRANT_OPTION' THEN N' WITH GRANT OPTION' ELSE N'' END + N';'
    FROM sys.database_permissions p
    JOIN sys.objects o ON o.object_id = p.major_id AND o.schema_id = @schema_id
    JOIN sys.database_principals g ON g.principal_id = p.grantee_principal_id
    WHERE p.class = 1 AND g.name NOT IN (N'$(ForeignOwner)', N'$(ForeignApp)');
    EXEC(@move);
    FETCH NEXT FROM moved_schemas INTO @schema, @schema_id;
END;
CLOSE moved_schemas;
DEALLOCATE moved_schemas;
GO

ALTER USER $(OwnerLogin) WITH DEFAULT_SCHEMA = tower;
ALTER USER $(AppLogin) WITH DEFAULT_SCHEMA = tower;
GO

-- The migrations run as a member of db_owner of this database only (ADR 0025 section 6): the Kysely migrator takes its
-- lock with sp_getapplock @DbPrincipal = 'dbo', and it creates its own schema `migration`. The runtime user gets CONNECT
-- and the role tower_app, nothing else. The migrations own every GRANT and DENY of tower_app.
GRANT CONNECT TO $(OwnerLogin);
GRANT CONNECT TO $(AppLogin);
IF IS_ROLEMEMBER(N'db_owner', N'$(OwnerLogin)') = 0
    ALTER ROLE db_owner ADD MEMBER $(OwnerLogin);
GO

-- Removes the users of the logins of the other database. An older version of this script created the dev logins in
-- gchub_test. Their schemas moved to $(OwnerLogin) above. Their role memberships go first. A user that does not exist
-- is skipped.
DECLARE @foreign TABLE (name sysname);
INSERT INTO @foreign VALUES (N'$(ForeignOwner)'), (N'$(ForeignApp)');
DECLARE @name sysname, @sql nvarchar(max);
DECLARE foreign_users CURSOR LOCAL FAST_FORWARD FOR SELECT name FROM @foreign WHERE USER_ID(name) IS NOT NULL;
OPEN foreign_users;
FETCH NEXT FROM foreign_users INTO @name;
WHILE @@FETCH_STATUS = 0
BEGIN
    SET @sql = N'';
    SELECT @sql += N'ALTER ROLE ' + QUOTENAME(r.name) + N' DROP MEMBER ' + QUOTENAME(@name) + N';'
    FROM sys.database_role_members m JOIN sys.database_principals r ON r.principal_id = m.role_principal_id
    WHERE m.member_principal_id = DATABASE_PRINCIPAL_ID(@name);
    SET @sql += N'DROP USER ' + QUOTENAME(@name) + N';';
    EXEC(@sql);
    PRINT 'db-init: removed user ' + @name + ' from database $(DbName).';
    FETCH NEXT FROM foreign_users INTO @name;
END;
CLOSE foreign_users;
DEALLOCATE foreign_users;
GO

PRINT 'db-init: database $(DbName) ready.';
GO

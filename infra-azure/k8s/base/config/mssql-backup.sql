-- Full backup of `gchub` and its check (mssql-backup.sh gives BACKUP_FILE and BACKUP_KEEP).
SET NOCOUNT ON;
DECLARE @file nvarchar(260) = N'/backup/$(BACKUP_FILE)';
DECLARE @exists int;

-- A named backup is never overwritten.
IF $(BACKUP_KEEP) = 1
BEGIN
    EXEC master.dbo.xp_fileexist @file, @exists OUTPUT;
    IF @exists = 1
    BEGIN
        ;THROW 50001, 'a backup with this label already exists', 1;
    END;
END;

BACKUP DATABASE gchub TO DISK = @file WITH COPY_ONLY, FORMAT, INIT, COMPRESSION, CHECKSUM, STATS = 25;
RESTORE VERIFYONLY FROM DISK = @file WITH CHECKSUM;
GO

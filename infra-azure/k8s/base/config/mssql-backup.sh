#!/bin/sh
# Full backup of the database `gchub` (CronJob mssql-backup, ADR 0038). SQL Server writes the file in its own /backup
# (folder mssql-backup of the shared volume): this pod only sends the statements, over verified TLS.
# Default file: gchub-day<1-7>.bak (UTC weekday), so 7 copies stay and each day overwrites the one of the week before.
# BACKUP_LABEL gives another name, outside the rotation: gchub-<label>.bak. An existing label is refused.
# COPY_ONLY: the database uses the FULL recovery model and nobody takes log backups. A normal full backup would start
# a log chain, and the log would then grow without a limit.
set -eu

label=${BACKUP_LABEL:-}
case $label in
  *[!a-z0-9-]*) echo "mssql-backup: BACKUP_LABEL accepts only [a-z0-9-]" >&2; exit 1 ;;
  day[1-7]) echo "mssql-backup: BACKUP_LABEL cannot use a name of the rotation" >&2; exit 1 ;;
esac
if [ "${#label}" -gt 40 ]; then echo "mssql-backup: BACKUP_LABEL is too long" >&2; exit 1; fi
if [ -n "$label" ]; then
  BACKUP_FILE="gchub-$label.bak" BACKUP_KEEP=1
else
  BACKUP_FILE="gchub-day$(date -u +%u).bak" BACKUP_KEEP=0
fi
# sqlcmd reads both from the environment as $(NAME). Only the characters checked above reach the statements.
export BACKUP_FILE BACKUP_KEEP

/opt/mssql-tools18/bin/sqlcmd -S mssql -U sa -N -b -i /init/mssql-backup.sql
echo "mssql-backup: $BACKUP_FILE written and verified"

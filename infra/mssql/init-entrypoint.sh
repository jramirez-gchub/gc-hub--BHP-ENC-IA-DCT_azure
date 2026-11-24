#!/bin/sh
# Entrypoint of the `db-init` service. Runs before any SQL.
# init.sql puts the four login passwords (owner, app, test owner, test app) inside single-quoted T-SQL strings (sqlcmd variables).
# A character outside [A-Za-z0-9] (a quote, for example) would break the string or inject SQL, so refuse here.
# The message names the variable only, never its value. The passwords stay in the environment, not in argv.
set -eu

check() {
  name=$1
  eval "value=\${$name:-}"
  case $value in
    '' | *[!A-Za-z0-9]*)
      echo "db-init: $name must be non-empty and contain only letters and digits [A-Za-z0-9]. Fix it in .env (or delete the line and run 'make up' to generate a new one). No SQL ran." >&2
      exit 1
      ;;
  esac
}

check MSSQL_OWNER_PASSWORD
check MSSQL_APP_PASSWORD
check MSSQL_TEST_OWNER_PASSWORD
check MSSQL_TEST_APP_PASSWORD

exec /opt/mssql-tools18/bin/sqlcmd -S mssql -U sa -N -b -i /init/init.sql

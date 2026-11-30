#!/usr/bin/env bash
# End-to-end test of the persistence in SQL Server (development only): the state that people create survives a restart
# of the `web` container. Requires: the full stack (`make up`), bash, curl, python3 and docker compose.
# The script never reads .env: only Compose does, through `--env-file .env` (same command as the Makefile).
#
# Usage: scripts/db-e2e.sh [--failure-drill]
#   1. Actions before the restart: decision with a note, preservation, incident, scope, zone publication, export, audit.
#   2. Restart of `web` and wait until the dependencies are healthy.
#   3. Checks after the restart: every action is still there, the counters go on, the log shows load and no seed import.
#   4. The audit log has no write route.
#   5. Restore of what the test changed (the scope of a test user), so a second run starts from the same state.
#   --failure-drill adds section 6: stops SQL Server for about 60 s while the simulator produces findings, then starts it
#   again. It needs live findings (`make up OBSERVATION_PERIOD=60`) and takes about 8 min.
# APP (default http://localhost:3100) changes the address. WAIT_SEC (default 180) is the limit of every wait.
set -euo pipefail
export PYTHONIOENCODING=utf-8

ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
cd "$ROOT"
APP=${APP:-http://localhost:3100}
WAIT_SEC=${WAIT_SEC:-180}
DRILL=0
[[ "${1:-}" == "--failure-drill" ]] && DRILL=1
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT
PASS=0
FAIL=0
COMPOSE=(docker compose --env-file .env -f infra/compose.yaml -f infra/compose.sim.yaml -f infra/compose.dev.yaml)

check() { # name expected actual
  if [[ "$2" == "$3" ]]; then PASS=$((PASS + 1)); printf '  ok    %s\n' "$1"
  else FAIL=$((FAIL + 1)); printf '  FALLA %s (esperado %s, obtenido %s)\n' "$1" "$2" "$3"; fi
}
note() { printf '        %s\n' "$*"; }

# json '<expression>': evaluates a FIXED expression of this script over the JSON on stdin (`d`). Never interpolate a
# value that comes from the API or from SQL into the expression: use jsonv.
json() { python3 -c "import sys,json; d=json.load(sys.stdin); print(eval(sys.argv[1], {'d': d}))" "$1"; }
# jsonv '<expression>' value...: like json, and the values reach the expression as the list `a` (a[0], a[1], ...).
# The expression is a fixed literal of the script; the values are data, never code.
jsonv() { python3 -c "import sys,json; d=json.load(sys.stdin); print(eval(sys.argv[1], {'d': d, 'a': sys.argv[2:]}))" "$@"; }

die() { printf 'db-e2e: %s\n' "$*" >&2; exit 1; }

# num <name> <value>: prints the value when it is a plain decimal number, otherwise stops the script. Bash evaluates the
# operands of `$(( ))` and of `[[ -ge ]]` as expressions (an array subscript runs a command), so every number that comes
# from the API or from SQL passes here before it is used. Use it as `x=$(num x "$(...)")`: `set -e` stops on a failure.
num() {
  [[ "${2-}" =~ ^[0-9]{1,15}$ ]] || die "valor no numérico en '$1': ${2:0:40}"
  printf '%s' "$2"
}

# ident <kind> <name> <value>: prints the value when it has the shape of the kind, otherwise stops the script. Ids go
# into URLs and into request bodies, so they pass here first. Kinds: uuid (finding), inc, exp, point, zone, code
# (verification code: Crockford alphabet of tower-export-code.ts, format XXXX-XXXX-XX), safe (opaque id of the audit).
ident() {
  local re
  case "$1" in
    uuid)  re='^[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}$' ;;
    inc)   re='^INC-[0-9]{1,12}$' ;;
    exp)   re='^EXP-[0-9]{4}-[0-9]{1,12}$' ;;
    point) re='^P-[0-9]{2}$' ;;
    zone)  re='^Z-P[0-9]{2}-[A-Z]{2,4}$' ;;
    code)  re='^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{2}$' ;;
    safe)  re='^[A-Za-z0-9._:-]{1,64}$' ;;
    *)     die "tipo de id desconocido: $1" ;;
  esac
  [[ "${3-}" =~ $re ]] || die "id con formato inválido en '$2' (se esperaba $1): ${3:0:40}"
  printf '%s' "$3"
}

# login <user> <name> <role>: full Authorization Code + PKCE flow against the dev IdP.
login() {
  local jar="$WORK/$1.jar" authorize callback
  authorize=$(curl -s -o /dev/null -c "$jar" -w '%{redirect_url}' "$APP/auth/login?returnTo=/app/tower")
  callback=$(curl -s -o /dev/null -w '%{redirect_url}' "$authorize" \
    --data-urlencode "username=$1" \
    --data-urlencode "claims={\"name\":\"$2\",\"email\":\"$1@gchub.local\",\"roles\":[\"$3\"]}")
  curl -s -o /dev/null -b "$jar" -c "$jar" -w '%{http_code} %{redirect_url}' "$callback"
}

req() { # user method path [body] -> prints status code; body in $WORK/out.json
  local jar="$WORK/$1.jar"; shift
  local method=$1 path=$2 body=${3:-}
  local args=(-s -o "$WORK/out.json" -w '%{http_code}' -b "$jar" -c "$jar" -X "$method" -H "Origin: $APP")
  [[ -n "$body" ]] && args+=(-H 'Content-Type: application/json' --data "$body")
  curl "${args[@]}" "$APP$path"
}

# login with one retry: the rate limit of /auth is 20 requests per minute and a login costs 2, so a run that follows
# another one closely (or a smoke test) can hit it. The limit is a fixed window of 60 s.
login_retry() {
  local r
  r=$(login "$@")
  if [[ "$r" != "302 $APP/app/tower" ]]; then sleep 65; r=$(login "$@"); fi
  echo "$r"
}

# Opens the three test users of the smoke test (admin, analyst, and the specialist with a point scope).
login_all() {
  check "Login admin ($1)" "302 $APP/app/tower" "$(login_retry admin 'Ana Admin' admin)"
  check "Login analista ($1)" "302 $APP/app/tower" "$(login_retry analista 'Andrés Analista' analyst)"
  check "Login especialista ($1)" "302 $APP/app/tower" "$(login_retry u-analyst-03 'Especialista HSS 01' analyst)"
}

# Findings of the last 59 days (the maximum period is 60): the total does not depend on the sliding 30-day window.
total_findings() {
  local from to
  from=$(date -u -d '59 days ago' +%Y-%m-%dT%H:%M:%SZ)
  to=$(date -u -d '+1 hour' +%Y-%m-%dT%H:%M:%SZ)
  req admin GET "/api/tower/findings?period=custom&from=$from&to=$to&pageSize=1" >/dev/null
  num total "$(json "d['total']" < "$WORK/out.json")"
}

# Query on the database through the sqlcmd of the container (verified TLS; the password comes from the container).
sql() {
  "${COMPOSE[@]}" exec -T mssql /opt/mssql-tools18/bin/sqlcmd -S localhost -U sa -N -b -d gchub -h -1 -W \
    -Q "SET NOCOUNT ON; $1" | tr -d '\r'
}

# Count of a fixed SQL query, validated as a number.
sql_count() { num "sql: $1" "$(sql "$1")"; }

# Writes the audit entries with the given action (newest first, at most 100) into $WORK/audit.json.
audit_of() { req admin GET "/api/tower/audit?action=$1&pageSize=100" >/dev/null; cp "$WORK/out.json" "$WORK/audit.json"; }
audit_count() { # action python-condition-over-row-r (fixed literal; the data goes in the arguments, as a[0], a[1]...) [value...]
  local action=$1 cond=$2
  shift 2
  audit_of "$action"
  jsonv "len([r for r in d['items'] if $cond])" "$@" < "$WORK/audit.json"
}

# Waits until the authenticated health reports web, cache and db = ok and a data endpoint answers 200.
wait_healthy() {
  local end=$((SECONDS + WAIT_SEC)) code last_login=0 state=""
  while (( SECONDS < end )); do
    code=$(req admin GET /api/health 2>/dev/null || echo 000)
    if [[ "$code" == 401 && $((SECONDS - last_login)) -ge 10 ]]; then login admin 'Ana Admin' admin >/dev/null || true; last_login=$SECONDS; fi
    if [[ "$code" == 200 ]]; then
      state=$(json "d['web'] + ' ' + d['cache'] + ' ' + d['db']" < "$WORK/out.json" 2>/dev/null || true)
      if [[ "$state" == "ok ok ok" && "$(req admin GET /api/tower/summary 2>/dev/null || echo 000)" == 200 ]]; then return 0; fi
    fi
    sleep 3
  done
  return 1
}

echo "0. Requisitos"
login_all inicial
check "Health inicial: web, Valkey y base de datos" "ok ok ok" "$(req admin GET /api/health >/dev/null; json "d['web'] + ' ' + d['cache'] + ' ' + d['db']" < "$WORK/out.json")"
check "Consulta SQL a la base gchub" True "$([[ "$(sql 'SELECT COUNT(*) FROM tower.finding')" =~ ^[0-9]+$ ]] && echo True || echo False)"

echo "1. Acciones antes del reinicio"
START_TS=$(date -u -d '5 seconds ago' +%Y-%m-%dT%H:%M:%S)
total_before=$(total_findings)
note "Hallazgos antes: $total_before"
req analista GET '/api/tower/findings?review=pending&period=30d&pageSize=30&pointIds=P-01' >/dev/null
check "Hay al menos 3 hallazgos pendientes en P-01" True "$(json "len(d['items']) >= 3" < "$WORK/out.json")"
fid=$(ident uuid fid "$(json "d['items'][0]['id']" < "$WORK/out.json")")
xid=$(ident uuid xid "$(json "d['items'][2]['id']" < "$WORK/out.json")")
# A finding that an earlier run preserved answers 409 to a second preservation: take one that is not preserved yet.
pid=""
mapfile -t cands < <(json "'\n'.join(i['id'] for i in d['items'][3:])" < "$WORK/out.json")
for cand in "${cands[@]}"; do
  [[ -n "$cand" ]] || continue
  ident uuid cand "$cand" >/dev/null
  req admin GET "/api/tower/findings/$cand" >/dev/null
  if [[ "$(json "d['preserved']" < "$WORK/out.json")" == False ]]; then pid=$cand; break; fi
done
check "Hay un hallazgo pendiente sin preservar" True "$([[ -n "$pid" ]] && echo True || echo False)"

NOTE='Revisión de la señalética: "área" d'"'"'acceso — ñandú ✓'
body=$(python3 -c "import json,sys; print(json.dumps({'decision': 'confirm', 'note': sys.argv[1]}, ensure_ascii=False))" "$NOTE")
check "Analista confirma con una nota con tildes y comilla simple (200)" 200 "$(req analista POST "/api/tower/findings/$fid/decision" "$body")"
decided_at=$(json "d['review']['decidedAt']" < "$WORK/out.json")
decided_by=$(json "d['review']['decidedBy']['sub']" < "$WORK/out.json")
check "La respuesta trae la nota igual a la enviada" "$NOTE" "$(json "d['review']['note']" < "$WORK/out.json")"

check "Admin preserva un hallazgo (200)" 200 "$(req admin POST "/api/tower/findings/$pid/preserve" '{"reason":"investigation"}')"
check "Admin exporta la evidencia (200)" 200 "$(req admin POST "/api/tower/findings/$xid/export" '{"reason":"Prueba de persistencia db-e2e."}')"
exp1=$(ident exp exp1 "$(json "d['exportId']" < "$WORK/out.json")")
code1=$(ident code code1 "$(json "d['verificationCode']" < "$WORK/out.json")")
check "El id de exportación tiene el formato EXP-AAAA-NNNNNN" True "$([[ "$exp1" =~ ^EXP-[0-9]{4}-[0-9]{6,9}$ ]] && echo True || echo False)"
note "Exportación: $exp1, código $code1"

check "Analista registra un incidente (201 o 200)" True "$(c=$(req analista POST /api/tower/incidents '{"pointId":"P-01","component":"link","description":"Incidente de la prueba db-e2e de persistencia."}'); [[ "$c" == 200 || "$c" == 201 ]] && echo True || echo "False($c)")"
inc1=$(ident inc inc1 "$(json "d['id']" < "$WORK/out.json")")
note "Incidente: $inc1"

check "Admin fija el alcance del especialista en P-01 (200)" 200 "$(req admin PUT /api/tower/users/u-analyst-03/scope '{"pointScope":["P-01"]}')"

req admin GET '/api/tower/zones?pointId=P-02' >/dev/null
zid=$(ident zone zid "$(json "d['items'][0]['id']" < "$WORK/out.json")")
pv=$(num pv "$(json "d['publishedVersion']" < "$WORK/out.json")")
npv=$((pv + 1))
# Same idea as the smoke test: the last vertex cycles through -2..-8 (inside the site plan of P-02), so the draft always
# differs from the published zone and the test can repeat on the state of an earlier run.
last=$(num last "$(json "abs(int(d['items'][0]['polygon'][-1][1]))" < "$WORK/out.json")")
next=$(( (last >= 2 && last < 8) ? last + 1 : 2 ))
zone='{"name":"Z-Berma y señalero","kind":"monitoring","polygon":[[-20,10],[20,12],[22,-8],[-18,-'$next']],"activeEventTypeIds":["no_helmet","no_vest"],"schedule":"always"}'
ZREASON="Prueba db-e2e: persistencia de la versión $npv."
check "Admin guarda un borrador de zona (200)" "200 $npv" "$(req admin PUT "/api/tower/zones/$zid" "$zone") $(json "d['draft']['version']" < "$WORK/out.json")"
zbody=$(python3 -c "import json,sys; print(json.dumps({'pointId': 'P-02', 'reason': sys.argv[1]}, ensure_ascii=False))" "$ZREASON")
check "Admin publica la versión $npv (200)" "200 $npv" "$(req admin POST /api/tower/zones/publish "$zbody") $(json "d['publishedVersion']" < "$WORK/out.json")"

check "Admin lee la primera página de la auditoría (200)" 200 "$(req admin GET '/api/tower/audit?pageSize=100')"
audit_total_before=$(num audit_total_before "$(json "d['total']" < "$WORK/out.json")")
note "Entradas de auditoría antes: $audit_total_before"

echo "2. Reinicio de web"
RESTART_TS=$(date -u +%Y-%m-%dT%H:%M:%SZ)
started_before=$(docker inspect -f '{{.State.StartedAt}}' "$("${COMPOSE[@]}" ps -q web)")
"${COMPOSE[@]}" restart web >/dev/null 2>&1
check "web reiniciado (otra hora de inicio del contenedor)" True "$([[ "$(docker inspect -f '{{.State.StartedAt}}' "$("${COMPOSE[@]}" ps -q web)")" != "$started_before" ]] && echo True || echo False)"
if wait_healthy; then check "Health: web, Valkey y base de datos tras el reinicio, y datos (200)" ok ok; else check "Health: web, Valkey y base de datos tras el reinicio, y datos (200)" ok "no sano en ${WAIT_SEC} s"; fi

echo "3. Estado después del reinicio"
old_session=$(req admin GET /api/me)
note "La sesión anterior responde $old_session (la sesión vive en Valkey; se abre otra de todos modos)"
login_all despues
check "Hallazgo decidido: estado, usuario y hora" "confirmed $decided_by $decided_at" "$(req analista GET "/api/tower/findings/$fid" >/dev/null; json "d['review']['status'] + ' ' + d['review']['decidedBy']['sub'] + ' ' + d['review']['decidedAt']" < "$WORK/out.json")"
check "La nota vuelve byte a byte igual" "$NOTE" "$(json "d['review']['note']" < "$WORK/out.json")"
check "La segunda decisión sigue dando 409" 409 "$(req admin POST "/api/tower/findings/$fid/decision" '{"decision":"dismiss","reason":"duplicate"}')"
check "Hallazgo preservado" True "$(req admin GET "/api/tower/findings/$pid" >/dev/null; json "d['preserved']" < "$WORK/out.json")"
check "Preservar otra vez da 409" 409 "$(req admin POST "/api/tower/findings/$pid/preserve" '{"reason":"investigation"}')"
check "Incidente $inc1 presente" True "$(req admin GET '/api/tower/incidents?pageSize=100' >/dev/null; jsonv "a[0] in [i['id'] for i in d['items']]" "$inc1" < "$WORK/out.json")"
check "Alcance del especialista" "['P-01']" "$(req admin GET /api/tower/users >/dev/null; json "[u['pointScope'] for u in d['items'] if u['sub'] == 'u-analyst-03'][0]" < "$WORK/out.json")"
check "Zonas: versión publicada $npv" "$npv" "$(req admin GET '/api/tower/zones?pointId=P-02' >/dev/null; json "d['publishedVersion']" < "$WORK/out.json")"
check "Historial de zonas: versión $npv con su motivo" "$npv $ZREASON" "$(req admin GET '/api/tower/zones/versions?pointId=P-02' >/dev/null; json "str(d['items'][0]['version']) + ' ' + str(d['items'][0]['reason'])" < "$WORK/out.json")"
check "Auditoría: confirmación del hallazgo" 1 "$(audit_count finding_confirmed "r['target'] and r['target']['id'] == a[0]" "$fid")"
check "Auditoría: preservación del hallazgo" 1 "$(audit_count evidence_preserve "r['target'] and r['target']['id'] == a[0]" "$pid")"
check "Auditoría: incidente $inc1" 1 "$(audit_count incident_create "r['target'] and r['target']['id'] == a[0]" "$inc1")"
check "Auditoría: cambio de alcance" True "$(audit_of user_scope_update; jsonv "len([r for r in d['items'] if r['target']['id'] == 'u-analyst-03' and r['at'] >= a[0] and r['reason'].endswith('-> P-01')]) >= 1" "$START_TS" < "$WORK/audit.json")"
check "Auditoría: publicación de la versión $npv con su motivo" "1" "$(audit_count zone_publish "r['target'] and r['target']['id'] == a[0] and r['reason'] == a[1]" "P-02:v$npv" "$ZREASON")"
check "Auditoría: exportación con el mismo id y código" "1" "$(audit_count evidence_export "r['target'] and r['target'].get('exportId') == a[0] and r['target'].get('verificationCode') == a[1]" "$exp1" "$code1")"

check "La exportación siguiente es una más (mismo año)" "200 +1" "$(c=$(req admin POST "/api/tower/findings/$xid/export" '{"reason":"Segunda exportación de la prueba db-e2e."}'); python3 -c "
import re, sys
a = re.match(r'EXP-(\d{4})-(\d+)$', sys.argv[1]); b = re.match(r'EXP-(\d{4})-(\d+)$', sys.argv[2])
print(sys.argv[3], '+1' if a and b and a[1] == b[1] and int(b[2]) == int(a[2]) + 1 else sys.argv[2])" "$exp1" "$(json "d['exportId']" < "$WORK/out.json")" "$c")"
check "El incidente siguiente tiene un id mayor" True "$(c=$(req analista POST /api/tower/incidents '{"pointId":"P-01","component":"link","description":"Segundo incidente de la prueba db-e2e."}'); [[ "$c" == 200 || "$c" == 201 ]] && python3 -c "import sys; print(int(sys.argv[2].split('-')[1]) > int(sys.argv[1].split('-')[1]))" "$inc1" "$(json "d['id']" < "$WORK/out.json")" || echo "False($c)")"
total_after=$(total_findings)
check "El total de hallazgos no bajó ($total_before -> $total_after)" True "$([[ "$total_after" -ge "$total_before" ]] && echo True || echo False)"
audit_total_after=$(req admin GET '/api/tower/audit?pageSize=1' >/dev/null; num audit_total_after "$(json "d['total']" < "$WORK/out.json")")
check "La auditoría no perdió entradas ($audit_total_before -> $audit_total_after)" True "$([[ "$audit_total_after" -ge "$audit_total_before" ]] && echo True || echo False)"

"${COMPOSE[@]}" logs --no-color --since "$RESTART_TS" web > "$WORK/web.log" 2>&1 || true
check "Log de web desde el reinicio: tower_loaded" True "$(grep -q 'tower_loaded' "$WORK/web.log" && echo True || echo False)"
check "Log de web desde el reinicio: tower_ready" True "$(grep -q 'tower_ready' "$WORK/web.log" && echo True || echo False)"
check "Log de web desde el reinicio: sin seed_imported" 0 "$(grep -c 'seed_imported' "$WORK/web.log" || true)"
grep -E 'tower_loaded|tower_ready|seed_bundle_ignored' "$WORK/web.log" | cut -c1-220 | while IFS= read -r l; do note "$l"; done

echo "4. La auditoría no tiene ruta de escritura"
req admin GET '/api/tower/audit?pageSize=1' >/dev/null
entry=$(ident safe entry "$(json "d['items'][0]['id']" < "$WORK/out.json")")
for path in /api/tower/audit "/api/tower/audit/$entry"; do
  for method in PUT PATCH DELETE; do
    code=$(req admin "$method" "$path" '{"result":"denied"}')
    check "$method $path -> 404 o 405" True "$([[ "$code" == 404 || "$code" == 405 ]] && echo True || echo "False($code)")"
    check "$method $path sin rutas ni trazas internas" 0 "$(grep -ciE 'node_modules|/app/|\.ts:|\.mjs|"stack": *\[?"|sqlcmd|mssql' "$WORK/out.json" || true)"
  done
done
check "La entrada de auditoría sigue en su lugar" 200 "$(req admin GET '/api/tower/audit?pageSize=1')"

echo "5. Restauración del estado de la prueba"
check "Admin restaura el alcance del especialista (200)" 200 "$(req admin PUT /api/tower/users/u-analyst-03/scope '{"pointScope":["P-01","P-02"]}')"
check "Alcance restaurado" "['P-01', 'P-02']" "$(req admin GET /api/tower/users >/dev/null; json "[u['pointScope'] for u in d['items'] if u['sub'] == 'u-analyst-03'][0]" < "$WORK/out.json")"

if (( DRILL )); then
  echo "6. Falla de la base de datos (SQL Server detenido unos 60 s)"
  # Control API of the simulator, called from inside its container: the token stays in the container environment.
  simc() { # method path [body] -> prints "<status> <body>"
    "${COMPOSE[@]}" exec -T simulator node -e '
      const [m, p, b] = process.argv.slice(1)
      fetch("http://127.0.0.1:8700" + p, { method: m, headers: { authorization: "Bearer " + process.env.SIM_CONTROL_TOKEN, "content-type": "application/json" }, body: m === "GET" ? undefined : (b || "{}") })
        .then(async r => console.log(r.status + " " + (await r.text())))' "$@"
  }
  # Starts the guided demo of P-01: 3 findings at about 20 s, 45 s and 75 s.
  simc POST /api/faults/stop-all >/dev/null
  check "Simulador: escenario de demostración cargado (200)" 200 "$(simc POST /api/scenario '{"id":"p01-demo-guiado"}' | cut -d' ' -f1)"
  base=$(sql_count "SELECT COUNT(*) FROM tower.finding")
  check "Simulador: inicio de la simulación (200)" 200 "$(simc POST /api/sim/start | cut -d' ' -f1)"
  note "Hallazgos en SQL al empezar: $base; por la API: $(total_findings)"
  end=$((SECONDS + 300)); grew=0
  while (( SECONDS < end )); do
    cur=$(sql_count 'SELECT COUNT(*) FROM tower.finding')
    (( cur > base )) && { grew=1; break; }
    sleep 3
  done
  check "Llegan hallazgos en vivo antes de la falla (5 min)" 1 "$grew"
  if (( grew )); then
    count_before=$(sql_count "SELECT COUNT(*) FROM tower.finding")
    api_before=$(total_findings)
    req analista GET '/api/tower/findings?review=pending&period=30d&pageSize=30&pointIds=P-01' >/dev/null
    nid=$(ident uuid nid "$(json "d['items'][0]['id']" < "$WORK/out.json")")
    web_started=$(docker inspect -f '{{.State.StartedAt}}' "$("${COMPOSE[@]}" ps -q web)")
    note "Antes de la falla: SQL $count_before, API $api_before"
    OUT_START=$(date -u +%Y-%m-%dT%H:%M:%SZ)
    "${COMPOSE[@]}" stop mssql >/dev/null 2>&1
    note "SQL Server detenido a las $OUT_START"
    # The ingest stops after 3 retries (1, 2 and 4 s) that each wait for the connection to fail: about 35 s in total.
    end=$((SECONDS + 75))
    while (( SECONDS < end )); do
      "${COMPOSE[@]}" logs --no-color --since "$OUT_START" web > "$WORK/web-down.log" 2>&1 || true
      grep -q 'edge_ingest_stopped' "$WORK/web-down.log" && break
      sleep 3
    done
    check "Log: edge_commit_retry (3 intentos)" True "$([[ "$(grep -c 'edge_commit_retry' "$WORK/web-down.log")" -ge 3 ]] && echo True || echo False)"
    check "Log: edge_ingest_stopped" True "$(grep -q 'edge_ingest_stopped' "$WORK/web-down.log" && echo True || echo False)"
    grep -E 'edge_commit_retry|edge_ingest_stopped|edge_broker|mqtt' "$WORK/web-down.log" | head -8 | cut -c1-260 | while IFS= read -r l; do note "$l"; done
    check "Health con la base detenida: db = error" error "$(req admin GET /api/health >/dev/null; json "d['db']" < "$WORK/out.json")"
    check "Una lectura sigue respondiendo (200)" 200 "$(req admin GET /api/tower/summary)"
    wcode=$(num wcode "$(req analista POST "/api/tower/findings/$nid/notes" '{"note":"Nota durante la falla de la base."}')")
    check "Escritura humana con la base detenida: error 5xx" True "$([[ "$wcode" -ge 500 ]] && echo True || echo "False($wcode)")"
    check "El hallazgo no cambió" pending "$(req analista GET "/api/tower/findings/$nid" >/dev/null; json "d['review']['status']" < "$WORK/out.json")"
    while (( $(date +%s) < $(date -u -d "$OUT_START" +%s) + 60 )); do sleep 2; done
    "${COMPOSE[@]}" start mssql >/dev/null 2>&1
    RECOVER_TS=$(date -u +%Y-%m-%dT%H:%M:%SZ)
    note "SQL Server iniciado a las $RECOVER_TS"
    if wait_healthy; then check "Health vuelve a ok (3 min)" ok ok; else check "Health vuelve a ok (3 min)" ok "no sano"; fi
    "${COMPOSE[@]}" logs --no-color --since "$RECOVER_TS" web > "$WORK/web-up.log" 2>&1 || true
    for k in tower_reloaded edge_ingest_resumed edge_broker_connected; do check "Log: $k" True "$(grep -q "$k" "$WORK/web-up.log" && echo True || echo False)"; done
    grep -E 'tower_reloaded|edge_ingest_resumed|edge_broker' "$WORK/web-up.log" | head -8 | cut -c1-260 | while IFS= read -r l; do note "$l"; done
    # The 3 findings of the demo are delivered at the latest 90 s after the start: wait until none is pending.
    end=$((SECONDS + 180)); pending=x
    while (( SECONDS < end )); do
      simc GET /api/reconciliation | cut -d' ' -f2- > "$WORK/recon.json"
      pending=$(json "str(d['totals']['pending']) + '/' + str(d['totals']['generated'])" < "$WORK/recon.json" 2>/dev/null || echo x)
      [[ "$pending" == 0/* ]] && break
      sleep 5
    done
    note "Simulador (pendientes/generados): $pending"
    sql "SELECT CONVERT(varchar(36), finding_id) FROM tower.finding" | sort > "$WORK/sql-ids.txt"
    check "Todos los hallazgos del simulador están en SQL" 0 "$(json "'\n'.join(sorted(f['findingId'] for f in d['findings']))" < "$WORK/recon.json" | sort | comm -23 - <(tr 'A-F' 'a-f' < "$WORK/sql-ids.txt" | sort) | grep -c . || true)"
    count_after=$(sql_count "SELECT COUNT(*) FROM tower.finding")
    note "SQL: $count_before antes, $count_after después. API: $api_before antes, $(total_findings) después"
    check "Sin hallazgos duplicados (finding_id)" 0 "$(sql 'SELECT COUNT(*) FROM (SELECT finding_id FROM tower.finding GROUP BY finding_id HAVING COUNT(*) > 1) t')"
    check "Sin hallazgos duplicados (event_id)" 0 "$(sql 'SELECT COUNT(*) FROM (SELECT event_id FROM tower.finding WHERE event_id IS NOT NULL GROUP BY event_id HAVING COUNT(*) > 1) t')"
    [[ "$RECOVER_TS" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$ ]] || die "RECOVER_TS inválido: $RECOVER_TS"
    late=$(sql_count "SELECT COUNT(*) FROM tower.finding WHERE live_received_at >= DATEADD(second, -120, CONVERT(datetime2, '${RECOVER_TS%Z}', 126))")
    check "Hallazgos recibidos desde la recuperación (live_received_at)" True "$([[ "$late" -ge 1 ]] && echo True || echo "False($late)")"
    note "Hallazgos con live_received_at desde 2 min antes de la recuperación: $late"
    # New findings after the recovery: run the guided demo again (a new run of the simulator) and wait for the first one.
    c1=$(sql_count "SELECT COUNT(*) FROM tower.finding")
    simc POST /api/faults/stop-all >/dev/null
    simc POST /api/scenario '{"id":"p01-demo-guiado"}' >/dev/null
    simc POST /api/sim/start >/dev/null
    end=$((SECONDS + 150)); c2=$c1
    while (( SECONDS < end )); do
      c2=$(sql_count "SELECT COUNT(*) FROM tower.finding"); (( c2 > c1 )) && break; sleep 3
    done
    check "Llegan hallazgos nuevos después de la recuperación ($c1 -> $c2)" True "$([[ "$c2" -gt "$c1" ]] && echo True || echo False)"
    check "El proceso web no se reinició" "$web_started" "$(docker inspect -f '{{.State.StartedAt}}' "$("${COMPOSE[@]}" ps -q web)")"
  fi
fi

echo
echo "Resultado: $PASS correctas, $FAIL fallidas."
[[ $FAIL -eq 0 ]]

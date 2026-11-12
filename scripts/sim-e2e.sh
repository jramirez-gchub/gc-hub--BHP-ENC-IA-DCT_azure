#!/usr/bin/env bash
# End-to-end fault test of the simulator against the app (development only).
# Needs the stack up: make sim-app-up. It takes about 12 min: the faults run in real time.
# Requires: bash, curl and python3.
#
# Usage: scripts/sim-e2e.sh [env-file]
#   SIM_CONTROL_TOKEN comes from the environment, or from the line SIM_CONTROL_TOKEN= of the env file
#   (default: none; `make sim-e2e` passes .env). The value is never printed and never goes in a process argument.
#   APP (default http://localhost:3100) and SIM (default http://127.0.0.1:8700) change the addresses.
#
# It loads the guided demo scenario (3 findings at 20 s, 45 s and 75 s), injects faults through the control API of
# the simulator and checks the reaction of the app through its own API, logged in as the admin test user.
set -euo pipefail
umask 077

APP=${APP:-http://localhost:3100}
SIM=${SIM:-http://127.0.0.1:8700}
ENV_FILE=${1:-}
WORK=$(mktemp -d)
# On exit (also Ctrl-C) stop every fault, so the link is never left cut.
cleanup() {
  curl -s -o /dev/null -X POST -H "@$WORK/sim.hdr" -H 'Content-Type: application/json' --data '{}' "$SIM/api/faults/stop-all" 2>/dev/null || true
  rm -rf "$WORK"
}
trap cleanup EXIT
PASS=0
FAIL=0

TOKEN=${SIM_CONTROL_TOKEN:-}
if [[ -z "$TOKEN" && -n "$ENV_FILE" && -r "$ENV_FILE" ]]; then
  TOKEN=$(grep -m1 '^SIM_CONTROL_TOKEN=' "$ENV_FILE" | cut -d= -f2- || true)
fi
if [[ -z "$TOKEN" ]]; then
  echo "Falta SIM_CONTROL_TOKEN: defínelo en el entorno o pasa la ruta del archivo de entorno." >&2
  exit 2
fi
# The header goes through a file (mode 600): the token never appears in the list of processes.
printf 'Authorization: Bearer %s\n' "$TOKEN" > "$WORK/sim.hdr"
unset TOKEN

check() { # name expected actual
  if [[ "$2" == "$3" ]]; then PASS=$((PASS + 1)); printf '  ok    %s\n' "$1"
  else FAIL=$((FAIL + 1)); printf '  FALLA %s (esperado %s, obtenido %s)\n' "$1" "$2" "$3"; fi
}
note() { printf '        %s\n' "$*"; }

# json <python expression over d> < file
json() { python3 -c "import sys,json; d=json.load(sys.stdin); print(eval(sys.argv[1], {'d': d}))" "$1"; }

# ------------------------------------------------------------------ simulator API
sim() { # method path [body] -> status code; body in $WORK/sim.json
  local method=$1 path=$2 body=${3:-}
  local args=(-s -o "$WORK/sim.json" -w '%{http_code}' -X "$method" -H "@$WORK/sim.hdr")
  [[ -n "$body" ]] && args+=(-H 'Content-Type: application/json' --data "$body")
  [[ "$method" == POST && -z "$body" ]] && args+=(-H 'Content-Type: application/json' --data '{}')
  curl "${args[@]}" "$SIM$path"
}
recon() { sim GET /api/reconciliation >/dev/null; }
recon_val() { recon; json "$1" < "$WORK/sim.json"; }
edge_val() { sim GET /api/faults >/dev/null; json "d['edge']$1" < "$WORK/sim.json"; }

# ------------------------------------------------------------------ app API
JAR="$WORK/admin.jar"
app_login() {
  local authorize callback
  authorize=$(curl -s -o /dev/null -c "$JAR" -w '%{redirect_url}' "$APP/auth/login?returnTo=/app/ola1")
  callback=$(curl -s -o /dev/null -w '%{redirect_url}' "$authorize" \
    --data-urlencode "username=admin" \
    --data-urlencode 'claims={"name":"Ana Admin","email":"admin@gchub.local","roles":["admin"]}')
  curl -s -o /dev/null -b "$JAR" -c "$JAR" -w '%{http_code}' "$callback"
}
app() { # method path -> status code; body in $WORK/app.json
  curl -s -o "$WORK/app.json" -w '%{http_code}' -b "$JAR" -c "$JAR" -X "$1" -H "Origin: $APP" "$APP$2"
}
point_val() { app GET /api/ola1/points/P-01 >/dev/null; json "$1" < "$WORK/app.json"; }

# Every finding id of the app (all pages) into the file $1, sorted.
app_ids() {
  python3 - "$APP" "$JAR" "$1" <<'PY'
import json, subprocess, sys
app, jar, out = sys.argv[1:4]
ids, page = [], 1
while page <= 20:
    raw = subprocess.run(['curl', '-s', '-b', jar, '-H', 'Origin: ' + app,
                          f'{app}/api/ola1/findings?period=30d&pageSize=100&page={page}&sort=captured_desc'],
                         capture_output=True, text=True, check=True).stdout
    data = json.loads(raw)
    ids += [i['id'] for i in data['items']]
    if len(ids) >= data['total'] or not data['items']:
        break
    page += 1
open(out, 'w').write('\n'.join(sorted(ids)) + '\n')
PY
}

# Ids of the current run of the simulator (reconciliation) into the file $1, sorted.
sim_ids() { recon; json "'\n'.join(sorted(f['findingId'] for f in d['findings']))" < "$WORK/sim.json" > "$1"; echo >> "$1"; sed -i '/^$/d' "$1"; }

# Ids that the app has now and had not in the file $1 (the snapshot before the run), sorted.
new_ids() { app_ids "$WORK/now.txt"; comm -13 "$1" "$WORK/now.txt"; }

until_ok() { # timeout_sec command... : runs the command every 3 s until it succeeds
  local end=$((SECONDS + $1)); shift
  while (( SECONDS < end )); do
    if "$@" >/dev/null 2>&1; then return 0; fi
    sleep 3
  done
  return 1
}

# ------------------------------------------------------------------ conditions for until_ok
c_point_status() { [[ "$(point_val "d['status']")" == "$1" ]]; }
c_camera_online() { [[ "$(point_val "[c['online'] for c in d['cameras'] if c['id'] == '$1'][0]")" == "$2" ]]; }
c_delivered_all() { [[ "$(recon_val "d['totals']['pending']")" == 0 && "$(recon_val "d['totals']['generated']")" -ge "$1" ]]; }
c_generated() { [[ "$(recon_val "d['totals']['generated']")" -ge "$1" ]]; }
c_identity() { [[ "$(edge_val "['identity']")" == "$1" ]]; }
c_evidence_done() { [[ "$(recon_val "d['totals']['evidenceUploaded'] + d['totals']['evidenceRejected'] == 2 * d['totals']['generated']")" == True ]]; }
c_new_ids() { [[ "$(new_ids "$1" | grep -c .)" -ge "$2" ]]; }

# Loads the guided demo (or another scenario) and starts it. Takes a snapshot of the app ids first.
begin_run() { # scenario-id snapshot-file
  sim POST /api/faults/stop-all >/dev/null
  app_ids "$2"
  sim POST /api/scenario "{\"id\":\"$1\"}" >/dev/null
  sim POST /api/sim/start >/dev/null
}

echo "0. Requisitos"
check "Consola del simulador responde (200)" 200 "$(sim GET /api/faults)"
check "Catálogo de fallas completo (24)" 24 "$(json "len(d['catalog'])" < "$WORK/sim.json")"
check "Controlador del enlace alcanzable" True "$(json "d['link']['reachable']" < "$WORK/sim.json")"
check "Login del usuario de prueba en la app" 302 "$(app_login)"
check "La app responde (200)" 200 "$(app GET /api/ola1/points/P-01)"
check "P-01 en línea antes de empezar" operating "$(point_val "d['status']")"

# ------------------------------------------------------------------ (a)
echo "a. Demo guiada con eventos duplicados: la app tiene exactamente los hallazgos generados"
begin_run p01-demo-guiado "$WORK/before-a.txt"
check "Falla duplicate_events inicia (200)" 200 "$(sim POST /api/faults/duplicate_events/start '{"durationSec":300}')"
until_ok 170 c_delivered_all 3 || true
until_ok 90 c_evidence_done || true
sim_ids "$WORK/sim-a.txt"
new_ids "$WORK/before-a.txt" > "$WORK/new-a.txt"
check "El simulador generó 3 hallazgos" 3 "$(wc -l < "$WORK/sim-a.txt" | tr -d ' ')"
check "La app tiene los mismos ids (sin extras ni faltantes)" "$(cat "$WORK/sim-a.txt")" "$(cat "$WORK/new-a.txt")"
check "Cantidad en la app igual a la conciliación" "$(recon_val "d['totals']['generated']")" "$(grep -c . "$WORK/new-a.txt")"
check "Hubo copias enviadas a propósito (duplicados)" True "$(recon_val "d['totals']['duplicatesSentOnPurpose'] > 0")"
check "La app no duplicó ningún id" 0 "$(app_ids "$WORK/all-a.txt"; sort "$WORK/all-a.txt" | uniq -d | grep -c . || true)"
check "Toda la evidencia subió" 6 "$(recon_val "d['totals']['evidenceUploaded']")"
note "copias enviadas: $(recon_val "d['totals']['duplicatesSentOnPurpose']")"
sim POST /api/faults/stop-all >/dev/null

# ------------------------------------------------------------------ (b)
echo "b. Solo el broker caído 75 s: punto sin enlace, luego operativo; hallazgos con entrega consistente"
begin_run p01-demo-guiado "$WORK/before-b.txt"
sleep 3
check "Falla mqtt_only_down inicia (200)" 200 "$(sim POST /api/faults/mqtt_only_down/start '{"durationSec":75}')"
check "P-01 pasa a offline en menos de 30 s" 0 "$(until_ok 30 c_point_status offline; echo $?)"
sim GET /api/faults >/dev/null
check "Solo el proxy del broker está cortado" "mqtt:False web:True relay:True" "$(json "' '.join(n + ':' + str(e) for n, e in [(n, [p['enabled'] for p in d['link']['proxies'] if p['name'] == n][0]) for n in ('mqtt', 'web', 'relay')])" < "$WORK/sim.json")"
until_ok 60 c_generated 1 || true
check "Durante el corte hay hallazgos pendientes de entrega" True "$(recon_val "d['totals']['pending'] >= 1")"
check "P-01 vuelve a operating después del corte" 0 "$(until_ok 120 c_point_status operating; echo $?)"
until_ok 170 c_delivered_all 3 || true
until_ok 90 c_evidence_done || true
recon
cp "$WORK/sim.json" "$WORK/recon-b.json"
app GET '/api/ola1/findings?period=30d&pageSize=100&sort=captured_desc' >/dev/null
cp "$WORK/app.json" "$WORK/app-b.json"
check "Los 3 hallazgos llegaron" 3 "$(json "d['totals']['delivered']" < "$WORK/recon-b.json")"
check "La latencia de la app coincide con la demora medida (±6 s)" True "$(python3 - "$WORK/recon-b.json" "$WORK/app-b.json" <<'PY'
import json, sys
recon = json.load(open(sys.argv[1])); items = {i['id']: i for i in json.load(open(sys.argv[2]))['items']}
print(all(f['findingId'] in items and items[f['findingId']]['latencySeconds'] is not None
          and abs(items[f['findingId']]['latencySeconds'] - f['delaySec']) <= 6 for f in recon['findings']))
PY
)"
check "publishedOnTime es consistente con la latencia (plazo de 120 s)" True "$(python3 - "$WORK/recon-b.json" "$WORK/app-b.json" <<'PY'
import json, sys
recon = json.load(open(sys.argv[1])); items = {i['id']: i for i in json.load(open(sys.argv[2]))['items']}
print(all(items[f['findingId']]['publishedOnTime'] == (items[f['findingId']]['latencySeconds'] <= 120) for f in recon['findings']))
PY
)"
check "Hubo demora real (al menos un hallazgo con más de 15 s)" True "$(json "max(f['delaySec'] for f in d['findings']) > 15" < "$WORK/recon-b.json")"
note "demoras (s): $(json "sorted(f['delaySec'] for f in d['findings'])" < "$WORK/recon-b.json")"

# ------------------------------------------------------------------ (c)
echo "c. Cámara caída: la cámara aparece fuera de línea en el detalle del punto y vuelve"
begin_run p01-turno-normal "$WORK/before-c.txt"
sleep 3
check "Falla camera_down inicia (200)" 200 "$(sim POST /api/faults/camera_down/start '{"cameraId":"p01-ptz1","durationSec":60}')"
check "P-01-PTZ-1 aparece fuera de línea (≤ 45 s)" 0 "$(until_ok 45 c_camera_online P-01-PTZ-1 False; echo $?)"
check "Las otras cámaras siguen en línea" True "$(point_val "all(c['online'] for c in d['cameras'] if c['id'] != 'P-01-PTZ-1')")"
check "El punto pasa a atención por la cámara" attention "$(point_val "d['status']")"
check "P-01-PTZ-1 vuelve a línea al terminar la falla" 0 "$(until_ok 120 c_camera_online P-01-PTZ-1 True; echo $?)"
check "P-01 vuelve a operating" 0 "$(until_ok 60 c_point_status operating; echo $?)"

# ------------------------------------------------------------------ (d)
echo "d. Evidencia alterada: la nube rechaza el clip y el hallazgo queda sin clip"
begin_run p01-demo-guiado "$WORK/before-d.txt"
check "Falla evidence_tamper inicia (200)" 200 "$(sim POST /api/faults/evidence_tamper/start '{"kind":"clip","count":1,"durationSec":300}')"
until_ok 170 c_delivered_all 3 || true
until_ok 90 c_evidence_done || true
recon
check "El simulador registra 1 clip rechazado" 1 "$(json "d['totals']['evidenceRejected']" < "$WORK/sim.json")"
rejected=$(json "[f['findingId'] for f in d['findings'] if f['evidence']['clip'] == 'rejected'][0]" < "$WORK/sim.json")
check "La app tiene el hallazgo (200)" 200 "$(app GET "/api/ola1/findings/$rejected")"
check "El hallazgo no tiene clip (clipUrl vacío)" None "$(json "d['evidence']['clipUrl']" < "$WORK/app.json")"
check "El hallazgo conserva su miniatura" 200 "$(app GET "/api/ola1/findings/$rejected/evidence/image")"
check "El archivo de clip no existe en la app (404)" 404 "$(app GET "/api/ola1/findings/$rejected/evidence/clip")"
other=$(recon_val "[f['findingId'] for f in d['findings'] if f['evidence']['clip'] == 'uploaded'][0]")
app GET "/api/ola1/findings/$other" >/dev/null
check "Un hallazgo sin alterar sí tiene clip" True "$(json "d['evidence']['clipUrl'] is not None" < "$WORK/app.json")"

# ------------------------------------------------------------------ (e)
echo "e. Certificado de otro punto: la app no acepta datos de P-01 mientras la falla está activa"
begin_run p01-demo-guiado "$WORK/before-e.txt"
sleep 3
check "Falla cert_wrong_point inicia (200)" 200 "$(sim POST /api/faults/cert_wrong_point/start '{"durationSec":50}')"
check "El borde reconecta con la identidad de otro punto" 0 "$(until_ok 20 c_identity wrong-point; echo $?)"
sleep 6
signal_before=$(point_val "d['lastSignalAt']")
until_ok 60 c_generated 1 || true
sleep 12
check "El simulador generó hallazgos durante la falla" True "$(recon_val "d['totals']['generated'] >= 1")"
check "Ninguno de ellos fue confirmado por el broker" True "$(recon_val "d['totals']['delivered'] == 0")"
check "La app no recibió hallazgos nuevos" 0 "$(new_ids "$WORK/before-e.txt" | grep -c . || true)"
check "La app no recibió ninguna señal del punto" "$signal_before" "$(point_val "d['lastSignalAt']")"
check "Al terminar la falla el borde vuelve a su identidad" 0 "$(until_ok 90 c_identity point; echo $?)"
until_ok 170 c_delivered_all 3 || true
sim_ids "$WORK/sim-e.txt"
check "Con la identidad correcta llegan todos los hallazgos" "$(cat "$WORK/sim-e.txt")" "$(new_ids "$WORK/before-e.txt")"

# ------------------------------------------------------------------ (f)
echo "f. Mensaje malformado y muy grande: la app sigue en marcha y no aparece nada nuevo"
begin_run p01-turno-normal "$WORK/before-f.txt"
sleep 5
check "Falla malformed_message se ejecuta (200)" 200 "$(sim POST /api/faults/malformed_message/start)"
note "$(sim GET /api/faults >/dev/null; json "d['history'][0]['detail']" < "$WORK/sim.json")"
sleep 8
check "La app sigue respondiendo (200)" 200 "$(app GET /api/ola1/summary)"
check "El punto sigue o vuelve a operating" 0 "$(until_ok 60 c_point_status operating; echo $?)"
check "No aparece ningún hallazgo nuevo" 0 "$(new_ids "$WORK/before-f.txt" | grep -c . || true)"

# ------------------------------------------------------------------ (g)
echo "g. Reloj con desfase de 300 s: el hallazgo queda marcado y sin latencia"
begin_run p01-demo-guiado "$WORK/before-g.txt"
check "Falla clock_skew inicia (200)" 200 "$(sim POST /api/faults/clock_skew/start '{"offsetSec":300,"durationSec":150}')"
check "El borde informa 300 s de desfase" 300 "$(edge_val "['clockOffsetSec']")"
until_ok 120 c_new_ids "$WORK/before-g.txt" 1 || true
until_ok 60 c_delivered_all 1 || true
app GET '/api/ola1/findings?period=30d&pageSize=100&sort=captured_desc' >/dev/null
sim_ids "$WORK/sim-g.txt"
check "El hallazgo llegó a la app" True "$(json "any(i['id'] in set(open('$WORK/sim-g.txt').read().split()) for i in d['items'])" < "$WORK/app.json")"
check "Los hallazgos del desfase no tienen latencia ni puntualidad" True "$(json "all(i['latencySeconds'] is None and i['publishedOnTime'] is None for i in d['items'] if i['id'] in set(open('$WORK/sim-g.txt').read().split()))" < "$WORK/app.json")"

# ------------------------------------------------------------------ cleanup
echo "Limpieza"
sim POST /api/faults/stop-all >/dev/null
sim POST /api/scenario '{"id":"p01-turno-normal"}' >/dev/null
sim POST /api/sim/start >/dev/null
check "Sin fallas activas" 0 "$(sim GET /api/faults >/dev/null; json "len(d['active'])" < "$WORK/sim.json")"

echo
printf 'Resultado: %d correctas, %d con falla.\n' "$PASS" "$FAIL"
[[ "$FAIL" -eq 0 ]]

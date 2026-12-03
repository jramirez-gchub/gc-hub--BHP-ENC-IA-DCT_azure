#!/usr/bin/env bash
# End-to-end test of the simulated world against the app (development only): faults (a-g), evidence boxes (h) and
# origin of the data (i) and the edge update (j, ADR 0028). Needs the stack up with a short observation period: `make up OBSERVATION_PERIOD=60`.
# With `make up OBSERVATION_PERIOD=60 HEARTBEAT=15` it takes about 7 min (the faults run in real time); with the default
# heartbeat of 30 s, about 8 min. Requires: bash, curl, python3, sha256sum and docker compose (to read the heartbeat).
#
# Usage: scripts/sim-e2e.sh [env-file]
#   SIM_CONTROL_TOKEN comes from the environment, or from the line SIM_CONTROL_TOKEN= of the env file
#   (default: none; `make sim-e2e` passes .env). The value is never printed and never goes in a process argument.
#   APP (default http://localhost:3100) and SIM (default http://127.0.0.1:8700) change the addresses.
#
# Groups a-g act on point P-01: they load the scenario p01-e2e-rapido (the 3 situations of the guided demo, captured in
# the first 15 s), or p01-turno-normal when they need no finding, inject faults
# through the control API of the simulator and check the reaction of the app through its own API, logged in as the
# admin test user. The ids of P-01 are filtered by point: the other 3 operating points keep their own life.
#   h. boxes: the image and the first box that the app serves equal the ground truth of the simulator.
#   i. origin: a worker of P-02 takes the helmet off and the data of P-02 changes in P1, P2, P3, P5 and P6; the data of
#      P-01 does not change. OBS_WAIT_SEC (default 150) is how long it waits for the next observation period.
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

# Heartbeat of the live ingestion (`make up HEARTBEAT=<s>`): 2 periods without a message set a point offline. The waits
# and the length of the broker cut of group b follow it. The value comes from the running container (30 if unknown).
ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
HEARTBEAT=$(cd "$ROOT" && docker compose --env-file "${ENV_FILE:-.env}" -f infra/compose.yaml -f infra/compose.sim.yaml \
  -f infra/compose.dev.yaml exec -T web printenv NUXT_TOWER_EDGE_HEARTBEAT_SECONDS 2>/dev/null | tr -dc '0-9' || true)
# 10# reads a value with a leading zero (08) as decimal, like the app does.
if [[ ! "$HEARTBEAT" =~ ^[0-9]{1,4}$ ]] || (( 10#$HEARTBEAT < 5 || 10#$HEARTBEAT > 3600 )); then HEARTBEAT=30; fi
HEARTBEAT=$((10#$HEARTBEAT))
OFFLINE_WAIT=$((2 * HEARTBEAT + 15))
MQTT_DOWN_SEC=$((4 * HEARTBEAT > 40 ? 4 * HEARTBEAT : 40))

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
  authorize=$(curl -s -o /dev/null -c "$JAR" -w '%{redirect_url}' "$APP/auth/login?returnTo=/app/tower")
  callback=$(curl -s -o /dev/null -w '%{redirect_url}' "$authorize" \
    --data-urlencode "username=admin" \
    --data-urlencode 'claims={"name":"Ana Admin","email":"admin@gchub.local","roles":["admin"]}')
  curl -s -o /dev/null -b "$JAR" -c "$JAR" -w '%{http_code}' "$callback"
}
# Login with one retry, like scripts/db-e2e.sh: the rate limit of /auth is 20 requests per minute (fixed window of 60 s),
# so a run right after the smoke test or db-e2e can hit it.
app_login_retry() {
  local r
  r=$(app_login)
  if [[ "$r" != 302 ]]; then sleep 65; r=$(app_login); fi
  echo "$r"
}
app() { # method path -> status code; body in $WORK/app.json
  curl -s -o "$WORK/app.json" -w '%{http_code}' -b "$JAR" -c "$JAR" -X "$1" -H "Origin: $APP" "$APP$2"
}
point_val() { app GET /api/tower/points/P-01 >/dev/null; json "$1" < "$WORK/app.json"; }

# Every finding id of the app (all pages) into the file $1, sorted.
app_ids() {
  python3 - "$APP" "$JAR" "$1" <<'PY'
import json, subprocess, sys
app, jar, out = sys.argv[1:4]
ids, page = [], 1
while page <= 20:
    raw = subprocess.run(['curl', '-s', '-b', jar, '-H', 'Origin: ' + app,
                          f'{app}/api/tower/findings?period=30d&pageSize=100&page={page}&sort=captured_desc&pointIds=P-01'],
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
# until_operating <timeout_sec>: waits for P-01 in operating. On a timeout it prints the status and its reason (stderr).
until_operating() {
  until_ok "$1" c_point_status operating && return 0
  printf '        P-01 sigue en %s\n' "$(point_val "d['status'] + ': ' + str(d.get('statusReason'))")" >&2
  return 1
}
c_camera_online() { [[ "$(point_val "[c['online'] for c in d['cameras'] if c['id'] == '$1'][0]")" == "$2" ]]; }
c_delivered_all() { [[ "$(recon_val "d['totals']['pending']")" == 0 && "$(recon_val "d['totals']['generated']")" -ge "$1" ]]; }
c_generated() { [[ "$(recon_val "d['totals']['generated']")" -ge "$1" ]]; }
c_clock_ok() { [[ "$(point_val "d['status']")" == operating && "$(edge_val "['clockOffsetSec']")" == 0 ]]; }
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
check "Catálogo de fallas completo (25)" 25 "$(json "len(d['catalog'])" < "$WORK/sim.json")"
check "Controlador del enlace alcanzable" True "$(json "d['link']['reachable']" < "$WORK/sim.json")"
check "Login del usuario de prueba en la app" 302 "$(app_login_retry)"
check "La app responde (200)" 200 "$(app GET /api/tower/points/P-01)"
check "La app lista los 10 puntos de la faena y 4 activados" "10 4" "$(app GET /api/tower/points >/dev/null; json "str(len(d['items'])) + ' ' + str(len([p for p in d['items'] if p['status'] != 'not_activated']))" < "$WORK/app.json")"
check "El simulador aloja 4 mundos con vida y 10 puntos" "4 10" "$(sim GET /api/points >/dev/null; json "str(len([p for p in d['points'] if p['world']])) + ' ' + str(len(d['points']))" < "$WORK/sim.json")"
note "latido de la ingesta: $HEARTBEAT s (offline en ≤ $OFFLINE_WAIT s; corte del broker de $MQTT_DOWN_SEC s)"
# A run right after another one can find P-01 still in attention (a camera of the last scenario coming back): wait for it.
check "P-01 en línea antes de empezar (≤ 120 s)" 0 "$(until_operating 120; echo $?)"

# ------------------------------------------------------------------ (a)
echo "a. Demo guiada con eventos duplicados: la app tiene exactamente los hallazgos generados"
begin_run p01-e2e-rapido "$WORK/before-a.txt"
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
echo "b. Solo el broker caído $MQTT_DOWN_SEC s: punto sin enlace, luego operativo; hallazgos con entrega consistente"
begin_run p01-e2e-rapido "$WORK/before-b.txt"
sleep 3
check "Falla mqtt_only_down inicia (200)" 200 "$(sim POST /api/faults/mqtt_only_down/start "{\"durationSec\":$MQTT_DOWN_SEC}")"
# The Will of the broker or 2 heartbeat periods without a message set the point offline: up to 2 periods and a few seconds.
check "P-01 pasa a offline en menos de $OFFLINE_WAIT s" 0 "$(until_ok "$OFFLINE_WAIT" c_point_status offline; echo $?)"
sim GET /api/faults >/dev/null
check "Solo el proxy del broker está cortado" "mqtt:False web:True relay:True" "$(json "' '.join(n + ':' + str(e) for n, e in [(n, [p['enabled'] for p in d['link']['proxies'] if p['name'] == n][0]) for n in ('mqtt', 'web', 'relay')])" < "$WORK/sim.json")"
until_ok 60 c_generated 1 || true
check "Durante el corte hay hallazgos pendientes de entrega" True "$(recon_val "d['totals']['pending'] >= 1")"
check "P-01 vuelve a operating después del corte" 0 "$(until_operating 150; echo $?)"
until_ok 170 c_delivered_all 3 || true
until_ok 90 c_evidence_done || true
recon
cp "$WORK/sim.json" "$WORK/recon-b.json"
app GET '/api/tower/findings?period=30d&pageSize=100&sort=captured_desc' >/dev/null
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
check "P-01 vuelve a operating" 0 "$(until_operating 60; echo $?)"

# ------------------------------------------------------------------ (d)
echo "d. Evidencia alterada: la nube rechaza el clip alterado y solo sirve un clip verificado"
begin_run p01-e2e-rapido "$WORK/before-d.txt"
check "Falla evidence_tamper inicia (200)" 200 "$(sim POST /api/faults/evidence_tamper/start '{"kind":"clip","count":1,"durationSec":300}')"
until_ok 170 c_delivered_all 3 || true
until_ok 90 c_evidence_done || true
recon
check "El simulador registra 1 clip rechazado" 1 "$(json "d['totals']['evidenceRejected']" < "$WORK/sim.json")"
rejected=$(json "[f['findingId'] for f in d['findings'] if f['evidence']['clip'] == 'rejected'][0]" < "$WORK/sim.json")
check "La app tiene el hallazgo (200)" 200 "$(app GET "/api/tower/findings/$rejected")"
check "La nube no guardó el clip alterado (queda en el borde, a pedido)" "on_demand stored" "$(json "d['evidence']['clip'] + ' ' + d['evidence']['image']" < "$WORK/app.json")"
check "El hallazgo conserva su miniatura" 200 "$(app GET "/api/tower/findings/$rejected/evidence/image")"
# The cloud did not keep the altered clip. A request of that clip makes the app ask the edge for it again (evidence.fetch):
# the fault alters only the upload of a live finding, so the new file passes the hash check and the app serves it.
c_clip_served() { [[ "$(app GET "/api/tower/findings/$rejected/evidence/clip")" == 200 ]]; }
check "Al pedir el clip, la app lo obtiene del borde y lo sirve verificado (≤ 120 s)" 0 "$(until_ok 120 c_clip_served; echo $?)"
check "El simulador registra ese clip como entregado después del pedido" uploaded "$(recon_val "[f['evidence']['clip'] for f in d['findings'] if f['findingId'] == '$rejected'][0]")"
other=$(recon_val "[f['findingId'] for f in d['findings'] if f['evidence']['clip'] == 'uploaded'][0]")
app GET "/api/tower/findings/$other" >/dev/null
check "Un hallazgo sin alterar sí tiene su clip guardado" stored "$(json "d['evidence']['clip']" < "$WORK/app.json")"

# ------------------------------------------------------------------ (e)
echo "e. Certificado de otro punto: la app no acepta datos de P-01 mientras la falla está activa"
begin_run p01-e2e-rapido "$WORK/before-e.txt"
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
check "La app sigue respondiendo (200)" 200 "$(app GET /api/tower/summary)"
check "El punto sigue o vuelve a operating" 0 "$(until_operating 60; echo $?)"
check "No aparece ningún hallazgo nuevo" 0 "$(new_ids "$WORK/before-f.txt" | grep -c . || true)"

# ------------------------------------------------------------------ (g)
echo "g. Reloj con desfase de 300 s: el hallazgo queda marcado y sin latencia"
begin_run p01-e2e-rapido "$WORK/before-g.txt"
check "Falla clock_skew inicia (200)" 200 "$(sim POST /api/faults/clock_skew/start '{"offsetSec":300,"durationSec":150}')"
check "El borde informa 300 s de desfase" 300 "$(edge_val "['clockOffsetSec']")"
until_ok 120 c_new_ids "$WORK/before-g.txt" 1 || true
until_ok 60 c_delivered_all 1 || true
app GET '/api/tower/findings?period=30d&pageSize=100&sort=captured_desc' >/dev/null
sim_ids "$WORK/sim-g.txt"
check "El hallazgo llegó a la app" True "$(json "any(i['id'] in set(open('$WORK/sim-g.txt').read().split()) for i in d['items'])" < "$WORK/app.json")"
check "Los hallazgos del desfase no tienen latencia ni puntualidad" True "$(json "all(i['latencySeconds'] is None and i['publishedOnTime'] is None for i in d['items'] if i['id'] in set(open('$WORK/sim-g.txt').read().split()))" < "$WORK/app.json")"


# ------------------------------------------------------------------ (h)
echo "h. Recuadros: la imagen y el primer recuadro que sirve la app coinciden con la verdad-terreno del simulador"
# The fault of group g can still be running: a skewed edge clock makes the edge refuse the signed command that asks for
# the evidence. Stop every fault and wait for P-01 and its clock before asking for evidence.
sim POST /api/faults/stop-all >/dev/null
check "P-01 vuelve a operating y su reloj sin desfase" 0 "$(until_ok 120 c_clock_ok; echo $?)"
# 8 historical findings (4 points, every type that the history has) and 4 live ones produced in this run (groups a and e).
pick_historical() { # prints 8 ids: every type once, spread over the points, then the points without a pair
  python3 - "$APP" "$JAR" "$SIM" "$WORK/sim.hdr" <<'PY'
import json, subprocess, sys, time
app, jar, sim, hdr = sys.argv[1:5]
def known(fid):
    # The state persists across runs: reviewed findings of earlier runs (live ones) stay in the app, but the simulator
    # only knows the ground truth of its own run and of the seed. Keep the findings that the simulator knows.
    for _ in range(15):
        code = subprocess.run(['curl', '-s', '-o', '/dev/null', '-w', '%{http_code}', '-H', '@' + hdr, f'{sim}/api/truth/evidence/{fid}'], capture_output=True, text=True).stdout
        if code != '503':
            return code == '200'
        time.sleep(2)
    return False
def get(path):
    return json.loads(subprocess.run(['curl', '-s', '-b', jar, '-H', 'Origin: ' + app, app + path], capture_output=True, text=True, check=True).stdout)
points = ['P-01', 'P-02', 'P-03', 'P-04']
TYPES = ['no_helmet', 'no_vest', 'restricted_zone_entry', 'phone_use', 'person_vehicle_proximity', 'phone_in_prohibited_zone']
index = {}  # (point, type) -> ids of reviewed findings of the seed (the ones of earlier live runs have no ground truth)
for pt in points:
    for t in TYPES:
        for item in get(f'/api/tower/findings?pointIds={pt}&typeIds={t}&period=30d&review=confirmed,dismissed&pageSize=30&sort=captured_desc')['items']:
            if len(index.get((pt, t), [])) >= 3:
                break
            if known(item['id']):
                index.setdefault((pt, t), []).append(item['id'])
types = sorted({t for (_, t) in index})
chosen, used = [], set()
for i, t in enumerate(types):
    for k in range(len(points)):
        pt = points[(i + k) % len(points)]
        ids = [x for x in index.get((pt, t), []) if x not in used]
        if ids:
            chosen.append((pt, ids[0])); used.add(ids[0]); break
per_point = {pt: sum(1 for c, _ in chosen if c == pt) for pt in points}
while len(chosen) < 8:
    pt = min(points, key=lambda q: per_point[q])
    pool = [x for (c, _t), v in index.items() if c == pt for x in v if x not in used]
    if not pool:
        break
    chosen.append((pt, pool[0])); used.add(pool[0]); per_point[pt] += 1
for _, fid in chosen[:8]:
    print(fid)
PY
}

# Polls the status endpoint until the file is ready (at most 40 s). The last answer stays in $WORK/app.json.
wait_ready() { # finding id
  local i state=""
  for i in $(seq 1 40); do
    app GET "/api/tower/findings/$1/evidence/image/status" >/dev/null
    state=$(json "d['state']" < "$WORK/app.json")
    [[ "$state" == ready ]] && break
    sleep 1
  done
  echo "$state"
}

# Ground truth of a finding from the simulator into $WORK/truth.json (retries while it is busy).
sim_truth() { # finding id
  local i code=""
  for i in $(seq 1 15); do
    code=$(curl -s -o "$WORK/truth.json" -w '%{http_code}' -X GET -H "@$WORK/sim.hdr" "$SIM/api/truth/evidence/$1")
    [[ "$code" != 503 ]] && break
    sleep 2
  done
  echo "$code"
}

box_case() { # label finding-id
  local label=$2 id=$3 hash
  note "$1: $label ($id)"
  check "  $label: la imagen llega a la app (ready)" ready "$(wait_ready "$id")"
  cp "$WORK/app.json" "$WORK/status-h.json"
  check "  $label: la app sirve la imagen (200)" 200 "$(curl -s -o "$WORK/img-h.jpg" -w '%{http_code}' -b "$JAR" "$APP/api/tower/findings/$id/evidence/image")"
  hash=$(sha256sum "$WORK/img-h.jpg" | cut -d' ' -f1)
  check "  $label: la verdad-terreno existe en el simulador (200)" 200 "$(sim_truth "$id")"
  check "  $label: SHA-256 de la imagen = miniatura del simulador" "$(json "d['thumbnailSha256']" < "$WORK/truth.json")" "$hash"
  check "  $label: el primer recuadro de persona = recuadro del sujeto (±1 px)" True "$(python3 - "$WORK/status-h.json" "$WORK/truth.json" <<'PY'
import json, sys
status = json.load(open(sys.argv[1])); truth = json.load(open(sys.argv[2]))
w, h = truth['frame']['width'], truth['frame']['height']
subject = truth.get('subject')
people = [b for b in status['boxes'] if b['kind'] == 'person']
if subject is None or not people:
    print(False); sys.exit()
x, y, bw, bh = people[0]['bbox']
app_box = [x * w, y * h, bw * w, bh * h]
print(all(abs(a - t) <= 1.0 for a, t in zip(app_box, subject['bbox'])))
PY
)"
  check "  $label: los recuadros de la app son los del simulador (cantidad y tipo)" True "$(python3 - "$WORK/status-h.json" "$WORK/truth.json" <<'PY'
import json, sys
status = json.load(open(sys.argv[1])); truth = json.load(open(sys.argv[2]))
print([b['kind'] for b in status['boxes']] == [b['kind'] for b in truth['boxes']])
PY
)"
}

: > "$WORK/hist-ids.txt"
pick_historical > "$WORK/hist-ids.txt" || true
check "Muestra: 8 hallazgos históricos (4 puntos, todos los tipos)" 8 "$(grep -c . "$WORK/hist-ids.txt" || true)"
n=0
while read -r id; do
  [[ -z "$id" ]] && continue
  n=$((n + 1))
  app GET "/api/tower/findings/$id" >/dev/null
  box_case h "histórico $n $(json "d['pointId'] + ' ' + d['typeId']" < "$WORK/app.json")" "$id"
done < "$WORK/hist-ids.txt"
{ head -3 "$WORK/sim-a.txt"; head -1 "$WORK/sim-e.txt"; } > "$WORK/live-ids.txt"
check "Muestra: 4 hallazgos en vivo de esta prueba" 4 "$(grep -c . "$WORK/live-ids.txt" || true)"
n=0
while read -r id; do
  [[ -z "$id" ]] && continue
  n=$((n + 1))
  app GET "/api/tower/findings/$id" >/dev/null
  box_case h "en vivo $n $(json "d['pointId'] + ' ' + d['typeId']" < "$WORK/app.json")" "$id"
done < "$WORK/live-ids.txt"

# ------------------------------------------------------------------ (i)
echo "i. Origen del dato: un trabajador de P-02 se quita el casco y solo cambian los datos de P-02"
# snap <point> <file>: the values of P1, P2, P3, P5 and P6 for one point, as JSON.
snap() {
  python3 - "$APP" "$JAR" "$1" "$2" <<'PY'
import json, subprocess, sys
app, jar, pt, out = sys.argv[1:5]
def get(path):
    return json.loads(subprocess.run(['curl', '-s', '-b', jar, '-H', 'Origin: ' + app, app + path], capture_output=True, text=True, check=True).stdout)
kpi = lambda d, k: next(x['value'] for x in d['kpis'] if x['id'] == k)
p1 = get(f'/api/tower/summary?period=today&pointIds={pt}')
p1_all = get('/api/tower/summary?period=today')
p2 = get(f'/api/tower/findings?pointIds={pt}&period=today&pageSize=1')
p3 = get(f'/api/tower/spatial?pointId={pt}&period=today')
p5 = get(f'/api/tower/points/{pt}')
p6 = get(f'/api/tower/analytics/compliance?period=today&pointIds={pt}')
json.dump({
    'p1Critical': kpi(p1, 'IND-01'), 'p1Pending': kpi(p1, 'IND-10'), 'p1CriticalSite': kpi(p1_all, 'IND-01'),
    'p2First': p2['items'][0]['id'] if p2['items'] else None, 'p2Total': p2['total'],
    'p3Events': [e['id'] for e in p3['events']], 'p3Zones': {z['id']: z['polygon'] for z in p3['zones']}, 'p3EventPos': {e['id']: [e['x'], e['y'], e['zoneId']] for e in p3['events']},
    'p5First': p5['recentFindings'][0]['id'] if p5['recentFindings'] else None,
    'p6NoHelmetFindings': next((t['count'] for t in p6['byType'] if t['typeId'] == 'no_helmet'), 0),
    'p6Observations': kpi(p6, 'IND-09'), 'p6NonCompliance': kpi(p6, 'IND-04'),
}, open(out, 'w'))
PY
}
jval() { json "$2" < "$1"; }

begin_run p01-turno-normal "$WORK/before-i.txt"
sleep 3
snap P-01 "$WORK/i-p01-before.json"
snap P-02 "$WORK/i-p02-before.json"
check "Hay un trabajador de P-02 con casco" True "$(sim GET '/api/state?point=P-02' >/dev/null; json "any(p['helmet'] and not p['walking'] for p in d['world']['persons'])" < "$WORK/sim.json")"
worker=$(json "[p['id'] for p in d['world']['persons'] if p['helmet'] and not p['walking']][0]" < "$WORK/sim.json")
t0=$(date -u +%Y-%m-%dT%H:%M:%S.000Z)
check "El trabajador $worker de P-02 se quita el casco (200)" 200 "$(sim POST '/api/persons/'"$worker"'/flag?point=P-02' '{"flag":"helmet","value":false}')"
c_p02_new_finding() { app GET '/api/tower/findings?pointIds=P-02&period=today&pageSize=5' >/dev/null; json "any(i['typeId'] == 'no_helmet' and i['capturedAt'] >= '$t0' for i in d['items'])" < "$WORK/app.json" | grep -q True; }
check "P2: aparece un hallazgo no_helmet nuevo de P-02 (≤ 90 s)" 0 "$(until_ok 90 c_p02_new_finding; echo $?)"
app GET '/api/tower/findings?pointIds=P-02&period=today&pageSize=5' >/dev/null
nf=$(json "[i['id'] for i in d['items'] if i['typeId'] == 'no_helmet' and i['capturedAt'] >= '$t0'][0]" < "$WORK/app.json")
check "P2: es el primero de la lista de P-02" "$nf" "$(json "d['items'][0]['id']" < "$WORK/app.json")"
check "P2: el hallazgo es de P-02 y crítico" "P-02 critical" "$(app GET "/api/tower/findings/$nf" >/dev/null; json "d['pointId'] + ' ' + d['severity']" < "$WORK/app.json")"
sleep 2
snap P-02 "$WORK/i-p02-mid.json"
check "P1: los críticos de P-02 suben (+1 o más)" True "$(python3 -c "import json; a=json.load(open('$WORK/i-p02-before.json')); b=json.load(open('$WORK/i-p02-mid.json')); print(b['p1Critical'] >= a['p1Critical'] + 1)")"
check "P1: los críticos de la faena suben (+1 o más)" True "$(python3 -c "import json; a=json.load(open('$WORK/i-p02-before.json')); b=json.load(open('$WORK/i-p02-mid.json')); print(b['p1CriticalSite'] >= a['p1CriticalSite'] + 1)")"
check "P1: los pendientes de P-02 suben" True "$(python3 -c "import json; a=json.load(open('$WORK/i-p02-before.json')); b=json.load(open('$WORK/i-p02-mid.json')); print(b['p1Pending'] >= a['p1Pending'] + 1)")"
check "P3: los eventos de P-02 contienen el hallazgo" True "$(jval "$WORK/i-p02-mid.json" "'$nf' in d['p3Events']")"
check "P3: su posición cae dentro de su zona" True "$(python3 - "$WORK/i-p02-mid.json" "$nf" <<'PY'
import json, sys
d = json.load(open(sys.argv[1])); x, y, zone = d['p3EventPos'][sys.argv[2]]
poly = d['p3Zones'][zone]
inside = False
for (x1, y1), (x2, y2) in zip(poly, poly[1:] + poly[:1]):
    if (y1 > y) != (y2 > y) and x < (x2 - x1) * (y - y1) / (y2 - y1) + x1:
        inside = not inside
print(inside)
PY
)"
check "P5: el hallazgo es el más reciente del detalle de P-02" "$nf" "$(jval "$WORK/i-p02-mid.json" "d['p5First']")"
check "P6: los hallazgos sin casco de P-02 suben (+1 o más)" True "$(python3 -c "import json; a=json.load(open('$WORK/i-p02-before.json')); b=json.load(open('$WORK/i-p02-mid.json')); print(b['p6NoHelmetFindings'] >= a['p6NoHelmetFindings'] + 1)")"
c_p02_obs() { snap P-02 "$WORK/i-p02-after.json"; python3 -c "import json; a=json.load(open('$WORK/i-p02-before.json')); b=json.load(open('$WORK/i-p02-after.json')); raise SystemExit(0 if b['p6Observations'] > a['p6Observations'] and b['p6NonCompliance'] >= a['p6NonCompliance'] + 1 else 1)"; }
check "P6: el siguiente período de observación suma observaciones e incumplimientos de P-02 (≤ ${OBS_WAIT_SEC:-150} s)" 0 "$(until_ok "${OBS_WAIT_SEC:-150}" c_p02_obs; echo $?)"
note "P-02 antes: observaciones $(jval "$WORK/i-p02-before.json" "d['p6Observations']"), incumplimientos $(jval "$WORK/i-p02-before.json" "d['p6NonCompliance']")"
[[ -f "$WORK/i-p02-after.json" ]] && note "P-02 después: observaciones $(jval "$WORK/i-p02-after.json" "d['p6Observations']"), incumplimientos $(jval "$WORK/i-p02-after.json" "d['p6NonCompliance']")"
sim POST '/api/persons/'"$worker"'/flag?point=P-02' '{"flag":"helmet","value":true}' >/dev/null
snap P-01 "$WORK/i-p01-after.json"
# The world of P-01 is alive: it can produce its own findings during this test. P-01 must change ONLY by its own
# events: the finding of P-02 never appears in P-01, every new finding of P-01 belongs to P-01, and the totals of
# P-01 grow exactly by its own new findings.
new_ids "$WORK/before-i.txt" > "$WORK/i-p01-new.txt" || true
own=$(grep -c . "$WORK/i-p01-new.txt" || true)
note "P-01 produjo $own hallazgo(s) propio(s) durante la prueba"
check "El hallazgo de P-02 no aparece en P-01" 0 "$(grep -c -F "$nf" "$WORK/i-p01-new.txt" || true)"
foreign=0; own_helmet=0
while read -r id; do
  [[ -z "$id" ]] && continue
  app GET "/api/tower/findings/$id" >/dev/null
  [[ "$(json "d['pointId']" < "$WORK/app.json")" == "P-01" ]] || foreign=$((foreign + 1))
  [[ "$(json "d['typeId']" < "$WORK/app.json")" == "no_helmet" ]] && own_helmet=$((own_helmet + 1))
done < "$WORK/i-p01-new.txt"
check "Todo hallazgo nuevo de P-01 es de P-01" 0 "$foreign"
check "P2: el total de P-01 sube solo por sus hallazgos propios" "$own" "$(python3 -c "import json; a=json.load(open('$WORK/i-p01-before.json')); b=json.load(open('$WORK/i-p01-after.json')); print(b['p2Total'] - a['p2Total'])")"
check "P6: los hallazgos sin casco de P-01 suben solo por los propios" "$own_helmet" "$(python3 -c "import json; a=json.load(open('$WORK/i-p01-before.json')); b=json.load(open('$WORK/i-p01-after.json')); print(b['p6NoHelmetFindings'] - a['p6NoHelmetFindings'])")"
if [[ "$own" == "0" ]]; then
  for key in p1Critical p1Pending p2First p3Events p5First p6NonCompliance; do
    check "P-01 no cambia por el evento de P-02: $key" "$(jval "$WORK/i-p01-before.json" "d['$key']")" "$(jval "$WORK/i-p01-after.json" "d['$key']")"
  done
fi

# ------------------------------------------------------------------ (j)
echo "j. Actualización del borde: versión firmada, descarga, A/B y vuelta atrás (ADR 0028)"
# Publishes a release of P-01 as the admin test user, then waits for its end in GET /api/tower/releases.
app_post() { # path body -> status code; body in $WORK/app.json
  curl -s -o "$WORK/app.json" -w '%{http_code}' -b "$JAR" -c "$JAR" -X POST -H "Origin: $APP" -H 'Content-Type: application/json' --data "$2" "$APP$1"
}
P01="[i for i in d['items'] if i['pointId'] == 'P-01'][0]"
release_val() { app GET /api/tower/releases >/dev/null; json "$1" < "$WORK/app.json"; }
c_release_final() { [[ "$(release_val "($P01)['latest']['status'] if ($P01)['latest'] else ''")" =~ ^(applied|rolled_back|rejected|failed)$ ]]; }
publish_release() { # software model -> status code
  app_post /api/tower/releases/publish "{\"pointIds\":[\"P-01\"],\"softwareVersion\":\"$1\",\"modelVersion\":\"$2\",\"minBatteryPct\":0,\"reason\":\"Prueba de extremo a extremo de la actualización\"}"
}
sim POST /api/faults/stop-all >/dev/null
until_ok 120 c_point_status operating || true
check "El catálogo de versiones está disponible" True "$(release_val "d['catalog'] is not None and any(s['version'] == 'sim-edge/0.2.0' for s in d['catalog']['software'])")"
FROM_SW=$(release_val "($P01)['softwareVersion']"); FROM_MODEL=$(release_val "($P01)['modelVersion']")
note "P-01 corre $FROM_SW con el modelo $FROM_MODEL"
check "Publicar la versión sim-edge/0.2.0 + epp-v1.4 (200)" 200 "$(publish_release sim-edge/0.2.0 epp-v1.4)"
SEQ1=$(json "($P01)['latest']['sequence']" < "$WORK/app.json")
until_ok 300 c_release_final || true
check "La versión termina aplicada" applied "$(release_val "($P01)['latest']['status']")"
check "La aplicación ve el software nuevo en P-01" sim-edge/0.2.0 "$(release_val "($P01)['softwareVersion']")"
check "La aplicación ve el modelo nuevo en P-01" epp-v1.4 "$(release_val "($P01)['modelVersion']")"
check "El borde informa la versión activa en la consola" sim-edge/0.2.0 "$(edge_val "['release']['activeSoftware']")"
check "Falla update_health_fails inicia (200)" 200 "$(sim POST /api/faults/update_health_fails/start '{}')"
check "Publicar otra versión con la prueba de salud rota (200)" 200 "$(publish_release "$FROM_SW" "$FROM_MODEL")"
SEQ2=$(json "($P01)['latest']['sequence']" < "$WORK/app.json")
check "La secuencia crece" True "$([[ "$SEQ2" -gt "$SEQ1" ]] && echo True || echo False)"
until_ok 300 c_release_final || true
check "La versión vuelve atrás" rolled_back "$(release_val "($P01)['latest']['status']")"
check "El código de error es health_check_failed" health_check_failed "$(release_val "($P01)['latest']['errorCode']")"
check "P-01 sigue con la versión anterior" sim-edge/0.2.0 "$(release_val "($P01)['softwareVersion']")"
sim POST /api/faults/stop-all >/dev/null
check "Volver a la versión inicial (200)" 200 "$(publish_release "$FROM_SW" "$FROM_MODEL")"
until_ok 300 c_release_final || true
check "P-01 vuelve a la versión inicial" "applied $FROM_SW $FROM_MODEL" "$(release_val "' '.join([($P01)['latest']['status'], ($P01)['softwareVersion'], ($P01)['modelVersion']])")"
check "La auditoría tiene las 3 publicaciones" True "$(app GET '/api/tower/audit?action=release_publish&pageSize=50' >/dev/null; json "len(d['items']) >= 3" < "$WORK/app.json")"

# ------------------------------------------------------------------ cleanup
echo "Limpieza"
sim POST /api/faults/stop-all >/dev/null
# P-01 goes back to the world of the faena (faena/faena.json). The scenarios of groups a-i replaced it.
sim POST /api/scenario '{"id":"p01-frente-carguio"}' >/dev/null
sim POST /api/sim/start >/dev/null
check "Sin fallas activas" 0 "$(sim GET /api/faults >/dev/null; json "len(d['active'])" < "$WORK/sim.json")"

echo
printf 'Resultado: %d correctas, %d con falla.\n' "$PASS" "$FAIL"
[[ "$FAIL" -eq 0 ]]

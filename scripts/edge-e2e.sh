#!/usr/bin/env bash
# End-to-end test of stage 3 of ADR 0033 (development only, simulated video only): the virtual camera p01-pan1 of the
# simulated world -> camera-lab with the visionkit stand-in -> hss-edge (source camera-lab, point P-11) -> MQTT and
# HTTPS -> the app. Local only: the CI has no camera-lab.
# Needs the stack and the bench: `make up OBSERVATION_PERIOD=60 HEARTBEAT=15` and `make edge CAMERA_LAB_DIR=<path>`.
# About 3 min. Requires: bash, curl, python3, sha256sum and docker compose.
#
# Usage: scripts/edge-e2e.sh [env-file]   (default .env; `make edge-e2e` passes .env)
#   The env file goes to docker compose only (interpolation of the compose files). This script never reads it and
#   prints no secret. APP (default http://localhost:3100) changes the address of the app.
#
# Groups:
#   a. a scripted event of the stand-in becomes a finding of P-11 in the app API, with its thumbnail. The SHA-256 of the
#      image that the app serves equals the SHA-256 of the `evt/evidence` message and of the photo of the bench.
#   b. the `obs` messages of P-11 reach the cloud and the EPP compliance of P-11 (P6, IND-09) counts them.
#   c. privacy: no MQTT message of P-11 carries `trackId`, `track_id` or `personId`, and the log of hss-edge neither.
#   d. fail closed: the bench without VISIONKIT_STANDIN_SIMULATED_ONLY=1 gives no video; hss-edge sends no finding and
#      reports the camera offline. Then the script starts the bench again with the variable and the drawings on.
#   e. fail closed on the drawings: with the drawings of the bench on (CAMERA_LAB_OVERLAYS=1), the event photos carry
#      the tracking numbers. The bench has the photos, and hss-edge sends the findings without thumbnail and without
#      `evt/evidence`. Then the script starts the bench again as `make edge` does (also on Ctrl-C).
# The MQTT messages come from a read-only observer with the cloud identity (service edge-observer,
# apps/edge/dev/mqtt_observe.py): it only subscribes to gchub/v2/P-11/#.
set -euo pipefail
umask 077

APP=${APP:-http://localhost:3100}
ENV_FILE=${1:-.env}
ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
cd "$ROOT"
WORK=$(mktemp -d)
OBSERVER=gchub-edge-e2e-observer
# Same files and profiles as LAB_COMPOSE of the Makefile.
LAB=(docker compose --env-file "$ENV_FILE" -f infra/compose.yaml -f infra/compose.sim.yaml -f infra/compose.dev.yaml
  -f infra/compose.edge.yaml -f infra/compose.camera-lab.yaml --profile edge --profile camera-lab --profile edge-e2e)
GUARD_CHANGED=0
PASS=0
FAIL=0

# start_bench <simulated-only 0|1> [drawings 0|1]: a new camera-lab container (a new bench: empty data folder, new
# event ids). Drawings 0 (default): the entrypoint turns them off, as with `make edge`.
start_bench() {
  CAMERA_LAB_SIMULATED_ONLY=$1 CAMERA_LAB_OVERLAYS=${2:-0} "${LAB[@]}" up --detach --no-deps --force-recreate camera-lab \
    >/dev/null 2>&1
}
cleanup() {
  docker stop --time 2 "$OBSERVER" >/dev/null 2>&1 || true
  if [[ "$GUARD_CHANGED" == 1 ]]; then start_bench 1 || true; fi
  rm -rf "$WORK"
}
trap cleanup EXIT

check() { # name expected actual
  if [[ "$2" == "$3" ]]; then PASS=$((PASS + 1)); printf '  ok    %s\n' "$1"
  else FAIL=$((FAIL + 1)); printf '  FALLA %s (esperado %s, obtenido %s)\n' "$1" "$2" "$3"; fi
}
note() { printf '        %s\n' "$*"; }
# `json <python expression> [arg]`: the expression is a fixed text of this script. A value goes in `arg` (sys.argv),
# never into the expression.
json() { python3 -c "import sys,json; d=json.load(sys.stdin); print(eval(sys.argv[1], {'d': d, 'arg': sys.argv[2]}))" "$1" "${2:-}"; }
until_ok() { # timeout_sec command... : runs the command every 3 s until it succeeds
  local end=$((SECONDS + $1)); shift
  while (( SECONDS < end )); do
    if "$@" >/dev/null 2>&1; then return 0; fi
    sleep 3
  done
  return 1
}

# ------------------------------------------------------------------ app API (same helpers as scripts/sim-e2e.sh)
JAR="$WORK/admin.jar"
app_login() {
  local authorize callback
  authorize=$(curl -s -o /dev/null -c "$JAR" -w '%{redirect_url}' "$APP/auth/login?returnTo=/app/tower")
  callback=$(curl -s -o /dev/null -w '%{redirect_url}' "$authorize" \
    --data-urlencode "username=admin" \
    --data-urlencode 'claims={"name":"Ana Admin","email":"admin@gchub.local","roles":["admin"]}')
  curl -s -o /dev/null -b "$JAR" -c "$JAR" -w '%{http_code}' "$callback"
}
app_login_retry() {
  local r
  r=$(app_login)
  if [[ "$r" != 302 ]]; then sleep 65; r=$(app_login); fi
  echo "$r"
}
app() { # method path -> status code; body in $WORK/app.json
  curl -s -o "$WORK/app.json" -w '%{http_code}' -b "$JAR" -c "$JAR" -X "$1" -H "Origin: $APP" "$APP$2"
}
# Every finding id of P-11 today (up to 500), sorted, into the file $1.
p11_ids() {
  app GET '/api/tower/findings?period=today&pageSize=100&sort=captured_desc&pointIds=P-11' >/dev/null
  json "'\n'.join(sorted(i['id'] for i in d['items']))" < "$WORK/app.json" > "$1"
  sed -i '/^$/d' "$1"
}
new_p11_ids() { p11_ids "$WORK/now.txt"; comm -13 "$1" "$WORK/now.txt"; }
camera_online() { app GET /api/tower/points/P-11 >/dev/null; json "[c['online'] for c in d['cameras'] if c['id'] == 'P-11-PAN-1'][0]" < "$WORK/app.json"; }
c_camera() { [[ "$(camera_online)" == "$1" ]]; }
observations() {
  app GET '/api/tower/analytics/compliance?period=today&pointIds=P-11' >/dev/null
  json "next(x['value'] for x in d['kpis'] if x['id'] == 'IND-09')" < "$WORK/app.json"
}

# ------------------------------------------------------------------ edge side
# Log lines of hss-edge since a time (RFC 3339).
edge_log() { "${LAB[@]}" logs --since "$1" --no-log-prefix hss-edge 2>/dev/null; }
# Bench API, read from inside hss-edge (same network namespace, the trusted image): `bench <path>` prints the body.
bench() {
  "${LAB[@]}" exec -T hss-edge python -c 'import sys, urllib.request
with urllib.request.urlopen("http://127.0.0.1:8765" + sys.argv[1], timeout=5) as r:
    sys.stdout.write(r.read().decode("utf-8"))' "$1"
}
bench_code() { # path -> HTTP status of the bench, 000 when it does not answer
  "${LAB[@]}" exec -T hss-edge python -c 'import sys, urllib.error, urllib.request
try:
    with urllib.request.urlopen("http://127.0.0.1:8765" + sys.argv[1], timeout=5) as r:
        print(r.status)
except urllib.error.HTTPError as e:
    print(e.code)
except OSError:
    print("000")' "$1"
}
# SHA-256 of the bench photo of the event behind a finding id: hss-edge maps the bench event id with the same function.
bench_photo_sha() {
  "${LAB[@]}" exec -T hss-edge python -c 'import hashlib, json, sys, urllib.request
from hss_edge.mapping import finding_id
base = "http://127.0.0.1:8765"
events = json.load(urllib.request.urlopen(base + "/api/epp/eventos?limit=100", timeout=5))
match = [e["id"] for e in events if finding_id("P-11", e["id"]) == sys.argv[1]]
if not match:
    print("sin-evento")
    raise SystemExit
with urllib.request.urlopen(base + "/api/epp/eventos/" + match[0] + ".jpg", timeout=5) as r:
    print(hashlib.sha256(r.read()).hexdigest())' "$1"
}
# Finding ids of the events of the current bench (hss-edge maps them with the same function), one per line, sorted.
bench_finding_ids() {
  "${LAB[@]}" exec -T hss-edge python -c 'import json, urllib.request
from hss_edge.mapping import finding_id
events = json.load(urllib.request.urlopen("http://127.0.0.1:8765/api/epp/eventos?limit=100", timeout=5))
print("\n".join(sorted(finding_id("P-11", e["id"]) for e in events)))' | sed '/^$/d'
}
c_bench_live() { [[ "$(bench /api/status | json "d['state']")" == live ]]; }
# Value of the MQTT messages seen so far: `mqtt <python expression> [arg]`. msgs: list of {topic, payload}; keys(v):
# every object key of a JSON value, at any depth; arg: a value (sys.argv), never pasted into the expression; ids: the
# lines of the file $WORK/ids.txt.
mqtt() {
  python3 - "$WORK/mqtt.ndjson" "$1" "${2:-}" "$WORK/ids.txt" <<'PY'
import json, sys
msgs = []
for line in open(sys.argv[1], encoding='utf-8'):
    line = line.strip()
    if line:
        msgs.append(json.loads(line))
def keys(value):
    if isinstance(value, dict):
        return [k for k in value] + [k for v in value.values() for k in keys(v)]
    if isinstance(value, list):
        return [k for v in value for k in keys(v)]
    return []
try:
    ids = [line.strip() for line in open(sys.argv[4], encoding='utf-8') if line.strip()]
except OSError:
    ids = []
print(eval(sys.argv[2], {'msgs': msgs, 'keys': keys, 'arg': sys.argv[3], 'ids': ids}))
PY
}
c_mqtt() { [[ "$(mqtt "$1" "${2:-}")" == True ]]; }

echo "0. Requisitos"
check "Login del usuario de prueba en la app" 302 "$(app_login_retry)"
check "hss-edge corre con la fuente camera-lab" camera-lab "$("${LAB[@]}" exec -T hss-edge printenv HSS_EDGE_SOURCE 2>/dev/null || true)"
check "hss-edge usa períodos de observación de 60 s (make up OBSERVATION_PERIOD=60, luego make edge)" 60 "$("${LAB[@]}" exec -T hss-edge printenv HSS_EDGE_OBSERVATION_PERIOD_SEC 2>/dev/null || true)"
check "El contenedor camera-lab está en marcha" running "$(docker inspect --format '{{.State.Status}}' "$("${LAB[@]}" ps -q camera-lab 2>/dev/null)" 2>/dev/null || true)"
check "El banco tiene la variable del doble en 1" 1 "$("${LAB[@]}" exec -T camera-lab printenv VISIONKIT_STANDIN_SIMULATED_ONLY 2>/dev/null || true)"
check "El banco no expone la credencial RTSP en su entorno" 0 "$("${LAB[@]}" exec -T camera-lab sh -c 'tr "\0" "\n" < /proc/1/environ | grep -c "^CAMERA_LAB_RTSP_" || true' 2>/dev/null)"
"${LAB[@]}" run --rm -T --no-deps --name "$OBSERVER" -e OBSERVE_SECONDS=900 edge-observer \
  > "$WORK/mqtt.ndjson" 2> "$WORK/mqtt.err" &
c_observer() { grep -q '"connected"' "$WORK/mqtt.err"; }
check "El observador MQTT (identidad cloud, solo lectura) se conecta (≤ 30 s)" 0 "$(until_ok 30 c_observer; echo $?)"
p11_ids "$WORK/before.txt"
obs_before=$(observations)
note "hallazgos de P-11 hoy antes de la prueba: $(grep -c . "$WORK/before.txt" || true); observaciones (IND-09): $obs_before"

echo "1. Banco nuevo: el contenedor camera-lab inicia otra vez (eventos nuevos)"
t1=$(date -u +%Y-%m-%dT%H:%M:%SZ)
start_bench 1
check "El banco entrega video en vivo (≤ 90 s)" 0 "$(until_ok 90 c_bench_live; echo $?)"
check "El banco informa la anonimización activa (doble de prueba)" activa "$(bench /api/anonimizacion | json "d['state']")"
c_drawings() { [[ "$(bench /api/status | json "d.get('overlays')")" == "$1" ]]; }
check "El banco informa los dibujos apagados (overlays false; la foto no lleva números de seguimiento) (≤ 30 s)" 0 \
  "$(until_ok 30 c_drawings False; echo $?)"
check "El banco tiene la zona Z-P11-MON" Z-P11-MON "$(bench /api/epp/zonas | json "','.join(z['name'] for z in d)")"
check "El banco usa el doble para personas, casco, chaleco y celular" "visionkit visionkit visionkit visionkit" \
  "$(bench /api/epp/fuentes | json "' '.join(d['seleccion']['panorama'][k] for k in ('personas', 'casco', 'chaleco', 'celular'))" 2>/dev/null || echo error)"
check "La app ve la cámara P-11-PAN-1 en línea (≤ 120 s)" 0 "$(until_ok 120 c_camera True; echo $?)"

echo "a. Hallazgo del doble -> hallazgo de P-11 en la app, con miniatura y el mismo SHA-256"
c_new_finding() { [[ "$(new_p11_ids "$WORK/before.txt" | grep -c .)" -ge 1 ]]; }
check "Llega al menos 1 hallazgo nuevo de P-11 (≤ 150 s)" 0 "$(until_ok 150 c_new_finding; echo $?)"
new_p11_ids "$WORK/before.txt" > "$WORK/new.txt" || true
note "hallazgos nuevos de P-11: $(grep -c . "$WORK/new.txt" || true)"
# A new finding of an event of the current bench whose evidence manifest the observer saw. A finding of the bench
# before the restart can also be new (it arrived after the snapshot): its photo is gone with that bench.
c_evidence_seen() {
  local id
  new_p11_ids "$WORK/before.txt" > "$WORK/new.txt" || true
  bench_finding_ids > "$WORK/bench.txt" || return 1
  while read -r id; do
    [[ -z "$id" ]] && continue
    if c_mqtt "any(m['topic'].endswith('/evt/evidence') and m['payload']['data']['findingId'] == arg for m in msgs)" "$id"; then
      echo "$id" > "$WORK/chosen.txt"; return 0
    fi
  done < <(comm -12 "$WORK/new.txt" "$WORK/bench.txt")
  return 1
}
check "El observador vio el manifiesto evt/evidence de un hallazgo nuevo del banco actual (≤ 90 s)" 0 "$(until_ok 90 c_evidence_seen; echo $?)"
fid=$(cat "$WORK/chosen.txt" 2>/dev/null || true)
if [[ -n "$fid" ]]; then
  note "hallazgo elegido: $fid"
  app GET "/api/tower/findings/$fid" >/dev/null
  check "  el hallazgo es de P-11, cámara P-11-PAN-1" "P-11 P-11-PAN-1" "$(json "d['pointId'] + ' ' + str(d.get('cameraId'))" < "$WORK/app.json")"
  note "tipo: $(json "d['typeId']" < "$WORK/app.json")"
  c_image_ready() { app GET "/api/tower/findings/$fid/evidence/image/status" >/dev/null; [[ "$(json "d['state']" < "$WORK/app.json")" == ready ]]; }
  check "  la imagen llega a la app por HTTPS (ready, ≤ 60 s)" 0 "$(until_ok 60 c_image_ready; echo $?)"
  check "  la app sirve la imagen (200)" 200 "$(curl -s -o "$WORK/image.jpg" -w '%{http_code}' -b "$JAR" "$APP/api/tower/findings/$fid/evidence/image")"
  app_sha=$(sha256sum "$WORK/image.jpg" | cut -d' ' -f1)
  check "  SHA-256 de la imagen de la app = SHA-256 del mensaje evt/evidence" \
    "$(mqtt "[m['payload']['data']['files'][0]['sha256'] for m in msgs if m['topic'].endswith('/evt/evidence') and m['payload']['data']['findingId'] == arg][0]" "$fid")" "$app_sha"
  check "  SHA-256 de la imagen de la app = SHA-256 de evt/finding (evidence.thumbnail)" \
    "$(mqtt "[m['payload']['data']['evidence']['thumbnail']['sha256'] for m in msgs if m['topic'].endswith('/evt/finding') and m['payload']['data']['findingId'] == arg][0]" "$fid")" "$app_sha"
  check "  SHA-256 de la imagen de la app = SHA-256 de la foto del banco" "$app_sha" "$(bench_photo_sha "$fid")"
  check "  el hallazgo declara anonimización en el borde" "True edge" "$(mqtt "[str(m['payload']['data']['anonymized']) + ' ' + m['payload']['data']['anonymizedAt'] for m in msgs if m['topic'].endswith('/evt/finding') and m['payload']['data']['findingId'] == arg][0]" "$fid")"
fi

echo "b. Observaciones EPP de P-11 llegan a la nube"
check "El observador ve un mensaje obs de P-11 (≤ 150 s)" 0 "$(until_ok 150 c_mqtt "any(m['topic'] == 'gchub/v2/P-11/obs' for m in msgs)"; echo $?)"
note "obs: $(mqtt "[{k: m['payload']['data'][k] for k in ('zoneId', 'observations', 'compliant', 'noHelmet', 'noVest', 'dataGap')} for m in msgs if m['topic'] == 'gchub/v2/P-11/obs'][:2]")"
c_obs_count() { (( $(observations) > obs_before )); }
check "P6 (IND-09) de P-11 suma las observaciones nuevas (≤ 90 s)" 0 "$(until_ok 90 c_obs_count; echo $?)"
note "observaciones (IND-09) de P-11: antes $obs_before, ahora $(observations)"

echo "c. Privacidad: ningún mensaje ni log de P-11 lleva números de seguimiento"
check "Mensajes de P-11 observados (más de 0)" True "$(mqtt "len(msgs) > 0")"
note "mensajes por tema: $(mqtt "sorted({m['topic'].split('/', 3)[3]: 0 for m in msgs}.keys())") (total $(mqtt "len(msgs)"))"
check "Ningún mensaje tiene trackId, track_id ni personId (claves, a cualquier profundidad)" 0 \
  "$(mqtt "sum(1 for m in msgs for k in keys(m['payload']) if k in ('trackId', 'track_id', 'personId'))")"
check "Ningún mensaje contiene los textos trackId, track_id ni personId" 0 "$(grep -c -E 'trackId|track_id|personId' "$WORK/mqtt.ndjson" || true)"
check "El log de hss-edge no contiene esos textos" 0 "$(edge_log "$t1" | grep -c -E 'trackId|track_id|personId' || true)"

echo "d. Falla cerrada: el banco sin VISIONKIT_STANDIN_SIMULATED_ONLY=1 no da video ni hallazgos"
p11_ids "$WORK/before-d.txt"
mqtt "len([m for m in msgs if m['topic'].endswith('/evt/finding')])" > "$WORK/findings-before-d.txt"
td=$(date -u +%Y-%m-%dT%H:%M:%SZ)
GUARD_CHANGED=1
start_bench 0
check "El banco corre con la variable del doble en 0" 0 "$("${LAB[@]}" exec -T camera-lab printenv VISIONKIT_STANDIN_SIMULATED_ONLY 2>/dev/null || true)"
c_bench_up() { [[ "$(bench_code /api/health/live)" == 200 ]]; }
check "El banco responde otra vez (≤ 90 s)" 0 "$(until_ok 90 c_bench_up; echo $?)"
# The window: 60 s with the bench up and the guard off.
sleep 60
check "El banco no entrega cuadros (/api/frame.jpg distinto de 200)" True "$(code=$(bench_code /api/frame.jpg); [[ "$code" != 200 ]] && echo True || echo "False ($code)")"
check "El banco no informa la anonimización activa (la condición de hss-edge para la cámara en línea)" True \
  "$(bench /api/anonimizacion | json "d['state'] != 'activa'")"
note "banco: decodificador $(bench /api/status | json "d['state']"), anonimización «$(bench /api/anonimizacion | json "d['state']")»"
check "hss-edge informa la cámara offline" True "$(grep -q '"camera-lab camera offline"' <<<"$(edge_log "$td")" && echo True || echo False)"
check "hss-edge no vuelve a poner la cámara en línea" 0 "$(edge_log "$td" | grep -c '"camera-lab camera online"' || true)"
check "La app ve la cámara P-11-PAN-1 offline" False "$(camera_online)"
check "Ningún hallazgo nuevo de P-11 en la app" 0 "$(new_p11_ids "$WORK/before-d.txt" | grep -c . || true)"
check "Ningún mensaje evt/finding nuevo de P-11" "$(cat "$WORK/findings-before-d.txt")" "$(mqtt "len([m for m in msgs if m['topic'].endswith('/evt/finding')])")"
# The bench comes back with the variable and with the drawings on: group e uses it.
mqtt "len(msgs)" > "$WORK/msgs-before-e.txt"
te=$(date -u +%Y-%m-%dT%H:%M:%SZ)
start_bench 1 1
check "Con la variable en 1 la app ve otra vez la cámara en línea (≤ 150 s)" 0 "$(until_ok 150 c_camera True; echo $?)"

echo "e. Falla cerrada de los dibujos: con los dibujos del banco encendidos, ninguna foto sale del borde"
check "El banco informa los dibujos encendidos (overlays true)" 0 "$(until_ok 30 c_drawings True; echo $?)"
# Findings of the events of the current bench (drawings on since its start) that the observer saw.
c_findings_e() {
  bench_finding_ids > "$WORK/ids.txt" || return 1
  c_mqtt "any(m['topic'].endswith('/evt/finding') and m['payload']['data']['findingId'] in ids for m in msgs[int(arg):])" \
    "$(cat "$WORK/msgs-before-e.txt")"
}
check "El observador ve al menos 1 evt/finding de un evento del banco con dibujos (≤ 150 s)" 0 "$(until_ok 150 c_findings_e; echo $?)"
bench_finding_ids > "$WORK/ids.txt" || true
note "eventos del banco: $(grep -c . "$WORK/ids.txt" || true); evt/finding vistos de ellos: $(mqtt "len([m for m in msgs if m['topic'].endswith('/evt/finding') and m['payload']['data']['findingId'] in ids])")"
first_e=$(mqtt "next(m['payload']['data']['findingId'] for m in msgs if m['topic'].endswith('/evt/finding') and m['payload']['data']['findingId'] in ids)" 2>/dev/null || true)
check "  el banco sí tiene la foto de ese evento (la foto existe y lleva dibujos)" 64 \
  "$(bench_photo_sha "$first_e" | tr -d '\n' | wc -c | tr -d ' ')"
check "  ningún evt/finding de esos eventos lleva miniatura" 0 \
  "$(mqtt "len([m for m in msgs if m['topic'].endswith('/evt/finding') and m['payload']['data']['findingId'] in ids and m['payload']['data']['evidence']['thumbnail'] is not None])")"
check "  ningún evt/evidence de esos eventos" 0 \
  "$(mqtt "len([m for m in msgs if m['topic'].endswith('/evt/evidence') and m['payload']['data']['findingId'] in ids])")"
check "  hss-edge registra el motivo drawings_not_confirmed_off" True \
  "$(grep -q '"reason":"drawings_not_confirmed_off"' <<<"$(edge_log "$te")" && echo True || echo False)"
start_bench 1
GUARD_CHANGED=0
check "El banco vuelve como lo deja make edge: dibujos apagados y cámara en línea en la app (≤ 150 s)" 0 \
  "$( { until_ok 90 c_drawings False && until_ok 150 c_camera True; }; echo $?)"

echo
echo "Resultado: $PASS ok, $FAIL fallas"
[[ "$FAIL" == 0 ]]

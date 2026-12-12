#!/usr/bin/env bash
# End-to-end smoke test of the local stack (development only): security controls and data of the simulated world.
# Requires: the full stack (`make up`, or `make dev`). The app has no data without the simulator (ADR 0020).
# Every id (findings, zones, reports, cameras) is looked up from the API: nothing depends on a fixed id of the world.
set -euo pipefail

APP=${APP:-http://localhost:3100}
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT
PASS=0
FAIL=0

check() { # name expected actual
  if [[ "$2" == "$3" ]]; then PASS=$((PASS + 1)); printf '  ok    %s\n' "$1"
  else FAIL=$((FAIL + 1)); printf '  FALLA %s (esperado %s, obtenido %s)\n' "$1" "$2" "$3"; fi
}

json() { python3 -c "import sys,json; d=json.load(sys.stdin); print(eval(sys.argv[1], {'d': d}))" "$1"; }

# wait_evidence <user> <finding id> <kind>: polls the status endpoint until the file is ready (at most 30 s). Prints the last state.
wait_evidence() {
  local state="" i
  for i in $(seq 1 30); do
    req "$1" GET "/api/tower/findings/$2/evidence/$3/status" >/dev/null
    state=$(json "d['state']" < "$WORK/out.json")
    [[ "$state" == ready ]] && break
    sleep 1
  done
  echo "$state"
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

echo "1. Cabeceras y acceso anónimo"
headers=$(curl -s -D - -o /dev/null "$APP/login")
check "CSP con nonce en /login" 1 "$(grep -ci "content-security-policy:.*nonce-" <<<"$headers")"
check "X-Frame-Options DENY" 1 "$(grep -ci "x-frame-options: DENY" <<<"$headers")"
check "Sin X-Powered-By" 0 "$(grep -ci "x-powered-by" <<<"$headers" || true)"
check "/api/tower/findings sin sesión -> 401" 401 "$(curl -s -o /dev/null -w '%{http_code}' "$APP/api/tower/findings")"
check "/api/health sin sesión -> 401" 401 "$(curl -s -o /dev/null -w '%{http_code}' "$APP/api/health")"
check "Ruta con ../ sin sesión -> 401" 401 "$(curl -s -o /dev/null -w '%{http_code}' --path-as-is "$APP/foo/../api/tower/findings")"

echo "2. Login OIDC (admin, analista, lector)"
check "Login admin -> /app/tower" "302 $APP/app/tower" "$(login admin 'Ana Admin' admin)"
check "Login analista" "302 $APP/app/tower" "$(login analista 'Andrés Analista' analyst)"
check "Login lector" "302 $APP/app/tower" "$(login lector 'Laura Lectora' viewer)"
check "Cookie de sesión HttpOnly" 1 "$(grep -c '#HttpOnly_localhost.*gchub-session' "$WORK/admin.jar")"

check "API de sesión no expone el sid" 0 "$(curl -s -b "$WORK/lector.jar" "$APP/api/_auth/session" | grep -c '"sid"' || true)"

echo "3. Permisos por rol"
check "/api/me admin" 200 "$(req admin GET /api/me)"
check "admin tiene tower-audit:read" True "$(json "'tower-audit:read' in d['permissions']" < "$WORK/out.json")"
check "Sin permisos de proyectos" 0 "$(json "len([p for p in d['permissions'] if p.startswith('projects:')])" < "$WORK/out.json")"
check "/api/me lector" 200 "$(req lector GET /api/me)"
check "Lector sin tower-findings:review" False "$(json "'tower-findings:review' in d['permissions']" < "$WORK/out.json")"
check "Módulo Proyectos retirado (404)" 404 "$(req admin GET /api/projects)"
check "Módulo Análisis IA retirado (404)" 404 "$(req admin GET /api/ai/jobs)"
check "Health de dependencias (web, Valkey, base de datos)" "ok ok ok" "$(req admin GET /api/health >/dev/null; json "' '.join([d['web'], d['cache'], d['db']])" < "$WORK/out.json")"
check "Health con las claves cache, db y web" "['cache', 'db', 'web']" "$(json "sorted(d)" < "$WORK/out.json")"

echo "4. CSRF (verificación de origen)"
incident='{"pointId":"P-01","component":"link","description":"Prueba CSRF desde el smoke test"}'
check "POST sin Origin -> 403" 403 "$(curl -s -o /dev/null -w '%{http_code}' -b "$WORK/analista.jar" -X POST -H 'Content-Type: application/json' --data "$incident" "$APP/api/tower/incidents")"
check "POST con Origin ajeno -> 403" 403 "$(curl -s -o /dev/null -w '%{http_code}' -b "$WORK/analista.jar" -X POST -H 'Origin: https://evil.example' -H 'Content-Type: application/json' --data "$incident" "$APP/api/tower/incidents")"

echo "5. Torre de Control HSS (mundo simulado)"
check "Torre de Control HSS sin sesión -> 401" 401 "$(curl -s -o /dev/null -w '%{http_code}' "$APP/api/tower/findings")"
check "Lector ve el resumen (200)" 200 "$(req lector GET /api/tower/summary)"
check "Resumen marca datos simulados y 6 KPI" "True 6" "$(json "str(d['simulated']) + ' ' + str(len(d['kpis']))" < "$WORK/out.json")"
check "Resumen sin campos por persona" 0 "$(grep -cE '"(personId|faceId|workerId|syntheticSource)"' "$WORK/out.json" || true)"
check "Período de 61 días rechazado (400)" 400 "$(req lector GET '/api/tower/findings?period=custom&from=2026-01-01T00:00:00Z&to=2026-03-03T00:00:00Z')"
check "Hallazgos pendientes de P-01 (200)" 200 "$(req analista GET '/api/tower/findings?review=pending&period=30d&pageSize=5&pointIds=P-01')"
check "Hay hallazgos pendientes en P-01" True "$(json "d['total'] > 0" < "$WORK/out.json")"
fid=$(json "d['items'][0]['id']" < "$WORK/out.json")
check "Lector no decide (403)" 403 "$(req lector POST "/api/tower/findings/$fid/decision" '{"decision":"confirm"}')"
check "Descartar sin motivo (400)" 400 "$(req analista POST "/api/tower/findings/$fid/decision" '{"decision":"dismiss"}')"
check "Analista confirma (200)" 200 "$(req analista POST "/api/tower/findings/$fid/decision" '{"decision":"confirm"}')"
check "Decisión con usuario y hora" "confirmed True" "$(json "d['review']['status'] + ' ' + str(d['review']['decidedBy'] is not None)" < "$WORK/out.json")"
check "Segunda decisión -> 409" 409 "$(req admin POST "/api/tower/findings/$fid/decision" '{"decision":"dismiss","reason":"duplicate"}')"
check "Hallazgo inexistente (404)" 404 "$(req admin GET /api/tower/findings/00000000-0000-4000-8000-000000000000)"
echo "   Evidencia bajo demanda de un hallazgo histórico"
req lector GET '/api/tower/findings?review=confirmed&period=30d&pageSize=1&pointIds=P-02' >/dev/null
hid=$(json "d['items'][0]['id']" < "$WORK/out.json")
check "Evidencia: el hallazgo histórico existe en P-02" True "$(json "d['total'] > 0" < "$WORK/out.json")"
check "Evidencia: la imagen llega del borde (estado ready)" ready "$(wait_evidence lector "$hid" image)"
check "Evidencia: los recuadros vienen con la imagen" True "$(json "len(d['boxes']) > 0 and all(0 <= v <= 1 for b in d['boxes'] for v in b['bbox']) and all(b['kind'] in ('person', 'vehicle') for b in d['boxes'])" < "$WORK/out.json")"
check "Evidencia: la imagen anonimizada se sirve (200)" 200 "$(curl -s -o "$WORK/evidence.jpg" -w '%{http_code}' -b "$WORK/lector.jar" "$APP/api/tower/findings/$hid/evidence/image")"
check "Evidencia: es un JPEG con contenido" "ffd8ff True" "$(head -c 3 "$WORK/evidence.jpg" | od -An -tx1 | tr -d ' \n') $([[ $(wc -c < "$WORK/evidence.jpg") -gt 2000 ]] && echo True || echo False)"
check "Evidencia sin sesión -> 401" 401 "$(curl -s -o /dev/null -w '%{http_code}' "$APP/api/tower/findings/$hid/evidence/image")"
check "Lector no preserva (403)" 403 "$(req lector POST "/api/tower/findings/$fid/preserve" '{"reason":"incident"}')"
check "Analista no preserva (403)" 403 "$(req analista POST "/api/tower/findings/$fid/preserve" '{"reason":"incident"}')"
check "Login especialista (alcance P-01 y P-02)" "302 $APP/app/tower" "$(login u-analyst-03 'Especialista HSS 01' analyst)"
check "Alcance: punto fuera de alcance (404)" 404 "$(req u-analyst-03 GET /api/tower/points/P-03)"
req admin GET '/api/tower/findings?pointIds=P-03&period=30d&pageSize=1' >/dev/null
p3=$(json "d['items'][0]['id']" < "$WORK/out.json")
check "Alcance: hallazgo de P-03 (404)" 404 "$(req u-analyst-03 GET "/api/tower/findings/$p3")"
check "Alcance: lista sin P-03" 0 "$(req u-analyst-03 GET '/api/tower/findings?pointIds=P-03&period=30d' >/dev/null; json "d['total']" < "$WORK/out.json")"
check "Alcance: imagen de un hallazgo de P-03 (404)" 404 "$(req u-analyst-03 GET "/api/tower/findings/$p3/evidence/image")"
check "Alcance: estado de evidencia de P-03 (404)" 404 "$(req u-analyst-03 GET "/api/tower/findings/$p3/evidence/image/status")"
check "Alcance: clip de un hallazgo de P-03 (404)" 404 "$(req u-analyst-03 GET "/api/tower/findings/$p3/evidence/clip")"
check "PTZ: analista toma control (200)" 200 "$(req analista POST /api/tower/cameras/P-01-PTZ-1/ptz/lock)"
check "PTZ: admin bloqueado (423)" 423 "$(req admin POST /api/tower/cameras/P-01-PTZ-1/ptz/lock)"
check "PTZ: comando ajeno bloqueado (423)" 423 "$(req admin POST /api/tower/cameras/P-01-PTZ-1/ptz/command '{"action":"home"}')"
check "PTZ: comando del dueño (200)" 200 "$(req analista POST /api/tower/cameras/P-01-PTZ-1/ptz/command '{"action":"move","panDelta":10}')"
check "PTZ: movimiento excesivo (400)" 400 "$(req analista POST /api/tower/cameras/P-01-PTZ-1/ptz/command '{"action":"move","panDelta":400}')"
check "PTZ: lector sin permiso (403)" 403 "$(req lector POST /api/tower/cameras/P-01-PTZ-1/ptz/lock)"
check "PTZ: analista libera (200)" 200 "$(req analista DELETE /api/tower/cameras/P-01-PTZ-1/ptz/lock)"
check "Vivo: cámara de un punto sin activar (404)" 404 "$(req analista POST /api/tower/cameras/P-05-PTZ-1/live-session)"
# The simulated site has the points P-01 to P-10. `make edge` adds the test point P-11 of the real edge (ADR 0033), and
# the database keeps it until `make reset`: the counts of the site leave out every point after P-10.
check "Flota con los 10 puntos del mundo simulado" 10 "$(req lector GET /api/tower/points >/dev/null; json "len([p for p in d['items'] if p['id'] <= 'P-10'])" < "$WORK/out.json")"
check "Flota: 4 puntos activados y 6 sin activar" "4 6" "$(json "str(len([p for p in d['items'] if p['id'] <= 'P-10' and p['status'] != 'not_activated'])) + ' ' + str(len([p for p in d['items'] if p['id'] <= 'P-10' and p['status'] == 'not_activated']))" < "$WORK/out.json")"
check "Flota: los puntos sin activar no traen datos de cámaras" 0 "$(json "len([p for p in d['items'] if p['status'] == 'not_activated' and p.get('cameras')])" < "$WORK/out.json")"
check "Flota: los 6 KPI de la fila superior" 6 "$(json "len(d['kpis'])" < "$WORK/out.json")"
check "Flota: las 5 cámaras de P-01 (2 panorámicas y 3 PTZ) y su plano" "200 5" "$(req lector GET /api/tower/points/P-01) $(json "len(d['cameras'])" < "$WORK/out.json")"
check "Escalar con texto libre (400)" 400 "$(req analista POST "/api/tower/findings/$fid/decision" '{"decision":"escalate","escalatedTo":"Juan Pérez","note":"x"}')"
check "SSE sin sesión -> 401" 401 "$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 "$APP/api/tower/stream")"
check "Telemetría 24 h (200)" 200 "$(req lector GET '/api/tower/points/P-01/telemetry?hours=24')"
check "Alcance: telemetría de P-03 (404)" 404 "$(req u-analyst-03 GET /api/tower/points/P-03/telemetry)"
check "Alcance: incidente en P-03 (404)" 404 "$(req u-analyst-03 POST /api/tower/incidents '{"pointId":"P-03","component":"link","description":"Prueba de alcance desde el smoke test"}')"
check "Lector no registra incidentes (403)" 403 "$(req lector POST /api/tower/incidents '{"pointId":"P-01","component":"link","description":"Prueba de permisos desde el smoke test"}')"
check "Vivo: analista abre sesión (200)" 200 "$(req analista POST /api/tower/cameras/P-01-PTZ-1/live-session)"
stream=$(json "d['streamUrl']" < "$WORK/out.json")
check "Vivo: otra persona no usa la sesión (404)" 404 "$(req admin GET "$stream")"
check "Vivo: analista cierra sesión (204)" 204 "$(req analista DELETE /api/tower/cameras/P-01-PTZ-1/live-session)"
check "Exportar flota CSV (200)" 200 "$(req lector POST /api/tower/points/export)"
check "CSV con los 10 puntos del mundo simulado y cabecera" 11 "$(grep -c -v -E '^"?P-(1[1-9]|[2-9][0-9])' "$WORK/out.json")"
check "P3: plano de P-01 con zonas" "200 True" "$(req lector GET '/api/tower/spatial?pointId=P-01&period=30d') $(json "len(d['zones']) > 0" < "$WORK/out.json")"
check "P3: el plano mide cientos de metros, no miles" True "$(json "0 < d['plan']['extent']['xMax'] - d['plan']['extent']['xMin'] < 400 and 0 < d['plan']['extent']['yMax'] - d['plan']['extent']['yMin'] < 400" < "$WORK/out.json")"
check "P3: eventos y zonas dentro del plano" True "$(json "all(d['plan']['extent']['xMin'] <= e['x'] <= d['plan']['extent']['xMax'] and d['plan']['extent']['yMin'] <= e['y'] <= d['plan']['extent']['yMax'] for e in d['events']) and len(d['events']) > 0" < "$WORK/out.json")"
check "P3: cada cobertura nace en su cámara y hay mapa de calor" True "$(json "len(d['coverage']) == 5 and len(d['heatmap']['cells']) > 0" < "$WORK/out.json")"
check "P3: sin pointId (400)" 400 "$(req lector GET /api/tower/spatial)"
check "P3: alcance, plano de P-03 (404)" 404 "$(req u-analyst-03 GET '/api/tower/spatial?pointId=P-03')"
check "P6: analítica con 6 KPI y sin datos por persona" "200 6 False" "$(req lector GET '/api/tower/analytics/compliance?period=7d') $(json "str(len(d['kpis'])) + ' ' + str(d['privacy']['personLevelData'])" < "$WORK/out.json")"
check "P6: condición inválida (400)" 400 "$(req lector GET '/api/tower/analytics/compliance?condition=rain')"
check "P6: alcance, solo zonas de P-01 y P-02" "['P-01', 'P-02']" "$(req u-analyst-03 GET /api/tower/analytics/compliance >/dev/null; json "sorted({z['pointId'] for z in d['byZone']})" < "$WORK/out.json")"
check "P6: exportar CSV agregado (200)" 200 "$(req lector POST '/api/tower/analytics/compliance/export?period=7d')"
# The CSV starts with the UTF-8 BOM (EF BB BF) so that Excel reads the accents; the header comes right after it.
check "P6: CSV con BOM UTF-8, cabecera y sin columnas por persona" "efbbbf 1" "$(head -c 3 "$WORK/out.json" | od -An -tx1 | tr -d ' \n') $(tail -c +4 "$WORK/out.json" | head -1 | grep -c '^"seccion","punto","zona","hora_local"')"
req lector GET '/api/tower/zones?pointId=P-03' >/dev/null
z3=$(json "d['items'][0]['id']" < "$WORK/out.json")
check "P2: filtro por hora y zona (200)" 200 "$(req lector GET "/api/tower/findings?period=30d&zoneIds=$z3&hour=13")"
this_month=$(date -u +%Y-%m)
prev_month=$(date -u -d "$(date -u +%Y-%m-01) -1 month" +%Y-%m)
check "P7: KPI del mes actual (200)" "200 $this_month open" "$(req lector GET /api/tower/kpis) $(json "d['month'] + ' ' + d['status']" < "$WORK/out.json")"
check "P7: mes cerrado" "closed" "$(req lector GET "/api/tower/kpis?month=$prev_month" >/dev/null; json "d['status']" < "$WORK/out.json")"
check "P7: mes sin datos (404)" 404 "$(req lector GET '/api/tower/kpis?month=2026-01')"
check "P7: mes inválido (400)" 400 "$(req lector GET '/api/tower/kpis?month=2027-13')"
check "P7: alcance parcial no ve los KPI agregados (404)" 404 "$(req u-analyst-03 GET /api/tower/kpis)"
check "P7: exportar paquete de datos y evidencia (200)" "200 gchub.tower.kpi-package/1" "$(req lector POST "/api/tower/kpis/export?month=$this_month") $(json "d['format']" < "$WORK/out.json")"
check "P8: lista de reportes con KPI-05" "200 KPI-05" "$(req lector GET '/api/tower/reports?type=daily') $(json "d['kpi']['id']" < "$WORK/out.json")"
rid=$(json "[r['id'] for r in d['items'] if r['generatedAt']][0]" < "$WORK/out.json")
check "P8: vista previa de un reporte (200)" 200 "$(req lector GET "/api/tower/reports/$rid")"
check "P8: descarga PDF (200)" 200 "$(req lector GET "/api/tower/reports/$rid/download?format=pdf")"
check "P8: el archivo es un PDF" 1 "$(head -c 8 "$WORK/out.json" | grep -c '^%PDF-1.4')"
check "P8: reporte inexistente (404)" 404 "$(req lector GET /api/tower/reports/RPT-D-1999-01-01)"
check "P8: alcance parcial no ve el contenido (404)" 404 "$(req u-analyst-03 GET "/api/tower/reports/$rid")"
check "P8: lector no programa (403)" 403 "$(req lector PUT /api/tower/report-schedules '{"type":"daily","time":"06:30","language":"es","recipients":["role:hss_bhp"],"publishToSharePoint":true,"active":true}')"
check "P8: analista no genera reportes (403)" 403 "$(req analista POST /api/tower/reports/generate '{"type":"daily"}')"
check "P8: destinatario con nombre de persona (400)" 400 "$(req admin PUT /api/tower/report-schedules '{"type":"daily","time":"06:30","language":"es","recipients":["Juan Pérez"],"publishToSharePoint":true,"active":true}')"
check "P8: admin guarda la programación (200)" "200 06:30" "$(req admin PUT /api/tower/report-schedules '{"type":"daily","time":"06:30","language":"es","recipients":["role:hss_bhp","role:control_tower"],"publishToSharePoint":true,"active":true}') $(json "[s['time'] for s in d['items'] if s['type'] == 'daily'][0]" < "$WORK/out.json")"
check "P8: time-lapse por definir (409)" 409 "$(req admin POST /api/tower/reports/generate '{"type":"timelapse"}')"
check "P8: admin genera un reporte (202)" 202 "$(req admin POST /api/tower/reports/generate '{"type":"weekly"}')"
check "P9: zonas de P-02 (200)" "200 True" "$(req lector GET '/api/tower/zones?pointId=P-02') $(json "len(d['items']) > 0" < "$WORK/out.json")"
# The zone named like the draft below, so the rename never collides with another zone of the point.
zid=$(json "next((z['id'] for z in d['items'] if z['name'] == 'Z-Berma y señalero'), d['items'][0]['id'])" < "$WORK/out.json")
pv=$(json "d['publishedVersion']" < "$WORK/out.json")
npv=$((pv + 1))
# The last vertex changes in every run, so the draft always differs from the published zone and the run can repeat on
# the state that an earlier run left (the published zones persist). It cycles through 41..49: a vertex equal to the
# published one is not a change (no draft), and 41 to 49 never equals the 40 of the scenario.
# The polygon keeps the shape of the berma of P-02: the zone stays in the simulator volume, and `make sim-e2e` needs the
# stationary workers of P-02 inside it (a smaller polygon breaks it).
# The vertex is read from the same zone as `zid` (the berma is not the first zone of the list).
last=$(json "abs(int(next((z for z in d['items'] if z['name'] == 'Z-Berma y señalero'), d['items'][0])['polygon'][-1][1]))" < "$WORK/out.json")
next=$(( (last >= 41 && last < 49) ? last + 1 : 41 ))
zone='{"name":"Z-Berma y señalero","kind":"monitoring","polygon":[[-110,14],[110,18],[110,46],[-110,'$next']],"activeEventTypeIds":["no_helmet","no_vest"],"schedule":"always"}'
check "P9: alcance, zonas de P-03 (404)" 404 "$(req u-analyst-03 GET '/api/tower/zones?pointId=P-03')"
check "P9: analista no guarda zonas (403)" 403 "$(req analista PUT /api/tower/zones/$zid "$zone")"
check "P9: polígono con 2 vértices (400)" 400 "$(req admin PUT /api/tower/zones/$zid '{"name":"Z-Berma","kind":"monitoring","polygon":[[0,0],[1,1]],"activeEventTypeIds":[],"schedule":"always"}')"
check "P9: admin guarda un borrador (200)" "200 $npv" "$(req admin PUT /api/tower/zones/$zid "$zone") $(json "d['draft']['version']" < "$WORK/out.json")"
check "P9: el borrador no cambia la versión publicada" "$pv" "$(req lector GET '/api/tower/zones?pointId=P-02' >/dev/null; json "d['publishedVersion']" < "$WORK/out.json")"
check "P9: publicar sin motivo (400)" 400 "$(req admin POST /api/tower/zones/publish '{"pointId":"P-02"}')"
check "P9: admin publica la versión (200)" "200 $npv None" "$(req admin POST /api/tower/zones/publish '{"pointId":"P-02","reason":"Prueba del smoke test."}') $(json "str(d['publishedVersion']) + ' ' + str(d['draft'])" < "$WORK/out.json")"
check "P9: publicar sin cambios (409)" 409 "$(req admin POST /api/tower/zones/publish '{"pointId":"P-02","reason":"Sin cambios nuevos."}')"
check "P9: historial de versiones" "$npv" "$(req lector GET '/api/tower/zones/versions?pointId=P-02' >/dev/null; json "d['items'][0]['version']" < "$WORK/out.json")"
check "P9: reglas de eventos (200)" "200 6" "$(req lector GET /api/tower/event-rules) $(json "len([r for r in d['items'] if not r.get('draft')])" < "$WORK/out.json")"
check "P9: confianza mínima fuera de rango (400)" 400 "$(req admin PUT /api/tower/event-rules '{"id":"no_helmet","severity":"critical","minConfidence":0.2,"active":true}')"
check "P9: el lector no ve el borrador de zonas" None "$(req lector GET '/api/tower/zones?pointId=P-02' >/dev/null; json "d['draft']" < "$WORK/out.json")"
check "P9: lector no cambia reglas (403)" 403 "$(req lector PUT /api/tower/event-rules '{"id":"no_helmet","severity":"critical","minConfidence":0.85,"active":true}')"
check "P9: admin cambia una regla (200)" "200 0.85" "$(req admin PUT /api/tower/event-rules '{"id":"no_helmet","severity":"critical","minConfidence":0.85,"active":true}') $(json "[r['minConfidence'] for r in d['items'] if r['id'] == 'no_helmet'][0]" < "$WORK/out.json")"
check "P9: modelos (200)" 200 "$(req lector GET /api/tower/models)"
check "P9: analista no ve usuarios (403)" 403 "$(req analista GET /api/tower/users)"
check "P9: admin ve usuarios (200)" 200 "$(req admin GET /api/tower/users)"
check "P9: alcance con punto desconocido (400)" 400 "$(req admin PUT /api/tower/users/u-analyst-03/scope '{"pointScope":["P-09"]}')"
check "P9: admin cambia el alcance (200)" 200 "$(req admin PUT /api/tower/users/u-analyst-03/scope '{"pointScope":["P-01"]}')"
check "P9: admin restaura el alcance (200)" 200 "$(req admin PUT /api/tower/users/u-analyst-03/scope '{"pointScope":["P-01","P-02"]}')"
check "P9: analista no ve la auditoría (403)" 403 "$(req analista GET /api/tower/audit)"
check "P9: auditoría con la publicación de zonas" True "$(req admin GET '/api/tower/audit?action=zone_publish' >/dev/null; json "len([r for r in d['items'] if r['reason'] == 'Prueba del smoke test.']) >= 1" < "$WORK/out.json")"
check "P9: auditoría sin direcciones IP" 0 "$(grep -c '"ip"' "$WORK/out.json" || true)"
check "P9: exportar auditoría CSV (200)" 200 "$(req admin POST '/api/tower/audit/export?result=ok')"
check "Respuestas Torre de Control HSS sin caché" 1 "$(curl -s -D - -o /dev/null -b "$WORK/lector.jar" "$APP/api/tower/points" | grep -ci '^cache-control: no-store')"

echo "6. Logout y revocación"
cp "$WORK/admin.jar" "$WORK/stolen.jar"
check "Logout (200)" 200 "$(req admin POST /auth/logout)"
check "Cookie robada tras logout -> 401" 401 "$(curl -s -o /dev/null -w '%{http_code}' -b "$WORK/stolen.jar" "$APP/api/me")"

echo "7. Rate limit (X-Forwarded-For falso no evade el límite; se ejecuta al final)"
last=0
for i in $(seq 1 25); do
  last=$(curl -s -o /dev/null -w '%{http_code}' -H "X-Forwarded-For: 203.0.113.$i" "$APP/auth/login?returnTo=/app")
done
check "Login 25 veces en 1 min -> 429" 429 "$last"

echo
echo "Resultado: $PASS correctas, $FAIL fallidas."
[[ $FAIL -eq 0 ]]

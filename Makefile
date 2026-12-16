# Local development. `make dev` prepares what is missing and starts the app together with the simulated world.
# Requirements: Docker with Compose 2.23 or later, and GNU Make. Node is not required on the host.
# The app has one data source: the simulated world (ADR 0020). No target starts the app without it.
.PHONY: help dev up down logs ps reset sim smoke db-e2e sim-e2e e2e e2e-changed sim-env db-migrate test-db clean-images scan-images edge edge-test edge-e2e

# Optional: length in seconds of a PPE observation period of the simulated worlds (60 or more; the default is 300).
# Example: `make up OBSERVATION_PERIOD=60`. The origin test of `make sim-e2e` needs 60.
OBSERVATION_PERIOD ?=
ifneq ($(OBSERVATION_PERIOD),)
export SIM_OBSERVATION_PERIOD_SEC := $(OBSERVATION_PERIOD)
endif

# Optional: heartbeat period in seconds of the live ingestion (5 to 3600; the default is 30). 2 periods without a message
# from the edge set a point offline. Example: `make up OBSERVATION_PERIOD=60 HEARTBEAT=15` (the faster `make sim-e2e`).
HEARTBEAT ?=
ifneq ($(HEARTBEAT),)
export SIM_EDGE_HEARTBEAT_SEC := $(HEARTBEAT)
endif

# Optional: `make up E2E=1` raises the limit of /api to 3000 requests per minute and IP for the browser tests (ADR 0031).
# The limit of the login (/auth) does not change. Example: `make up E2E=1 OBSERVATION_PERIOD=60 HEARTBEAT=15`.
E2E ?=
ifneq ($(E2E),)
export SIM_RATE_LIMIT_API := 3000
endif

# One Compose project: Valkey, SQL Server and IdP, the simulated world, and the app with the cloud media relay.
# infra/compose.edge.yaml adds the real edge `hss-edge` (P-11) with the profile `edge`: only `make edge` starts it.
# `make down` and `make reset` pass `--profile edge`: without it, `down` keeps the hss-edge container.
COMPOSE := docker compose --env-file .env -f infra/compose.yaml -f infra/compose.sim.yaml -f infra/compose.dev.yaml -f infra/compose.edge.yaml
# Stage 3 of ADR 0033: infra/compose.camera-lab.yaml adds the camera-lab bench (with the visionkit stand-in), the TLS
# endpoint of the upload and the MQTT observer of the test, and switches hss-edge to the source `camera-lab`. Only
# `make edge CAMERA_LAB_DIR=<path>`, `make edge-e2e`, `make down` and `make reset` use it. Development only.
LAB_COMPOSE := $(COMPOSE) -f infra/compose.camera-lab.yaml --profile edge --profile camera-lab --profile edge-e2e
# ADR 0036: infra/compose.edge-api.yaml switches hss-edge to the source `api` (the input API of the edge), publishes
# its port on 127.0.0.1:8780 and adds the example sender. Only `make edge SOURCE=api` starts it. Development only.
API_COMPOSE := $(COMPOSE) -f infra/compose.edge-api.yaml --profile edge --profile edge-api --profile edge-sender
# Every file and profile: only to stop and remove the containers (`make down`, `make reset`) and to remove the
# containers of another source in `make edge`. Never to start hss-edge: 2 files set its source.
ALL_COMPOSE := $(LAB_COMPOSE) -f infra/compose.edge-api.yaml --profile edge-api --profile edge-sender
# The simulated world alone, for work on the simulator.
SIM_COMPOSE := docker compose --env-file .env -f infra/compose.sim.yaml
# Removes the untagged development images of this project (label set in the Dockerfiles). Prints the reclaimed space.
PRUNE_DEV_IMAGES := docker image prune --force --filter "label=cl.gchub.dev-image" | tail -n 1
# Same image and digest as apps/web/Dockerfile.
NODE_IMAGE := node:24-alpine@sha256:116b800c3754b440ee0aa3ed2f20f5bf3d99a554bfd9adeea09ea8017f6e85f5
# Browser tests (ADR 0031). Same version as @playwright/test in e2e/package.json (e2e/checks/versions.spec.ts checks it).
PLAYWRIGHT_IMAGE := mcr.microsoft.com/playwright:v1.65.1-noble@sha256:1507cbfc550a63a6b7396791ca4f00df17beb56342d2447b3f106c306f525579

help:
	@echo "make dev      Levanta la aplicación y el mundo simulado con hot reload (http://localhost:3100, consola del simulador en :8700). Ctrl+C detiene"
	@echo "make up       Lo mismo en segundo plano, sin hot reload. Espera que todo esté sano"
	@echo "make down     Detiene los contenedores (los volúmenes se conservan)"
	@echo "make reset    Detiene los contenedores y borra los volúmenes (PKI, historial, sesiones y la base de datos SQL Server)"
	@echo "make logs     Muestra los logs de todos los servicios"
	@echo "make ps       Muestra el estado de los servicios"
	@echo "make clean-images  Borra las imágenes de desarrollo sin etiqueta de este proyecto (up, down, reset y test-db ya lo hacen)"
	@echo "make sim      Levanta solo el simulador, sin la aplicación (RTSP en rtsp://127.0.0.1:8554, Ctrl+C detiene)"
	@echo "make db-migrate  Ejecuta otra vez las migraciones de la base de datos (necesita make up)"
	@echo "make test-db  Tests de integración con SQL Server en la base gchub_test (la borra; nunca toca gchub). Levanta mssql si falta"
	@echo "make smoke    Smoke test de seguridad y de datos contra http://localhost:3100 (necesita make up)"
	@echo "make db-e2e   Prueba que el estado persiste tras reiniciar web: decisión, preservación, incidente, alcance, zonas, exportación y auditoría (necesita make up). Con FAILURE_DRILL=1 agrega la falla de la base"
	@echo "make sim-e2e  Prueba de fallas, recuadros y origen del dato de extremo a extremo (necesita make up OBSERVATION_PERIOD=60 HEARTBEAT=15; unos 7 min)"
	@echo "make e2e      Pruebas de navegador (Playwright) de todas las pantallas (necesita make up E2E=1 OBSERVATION_PERIOD=60 HEARTBEAT=15). AREAS=p2,p5 ejecuta solo esas áreas"
	@echo "make e2e-changed  Pruebas de navegador solo de las áreas que cambian contra origin/main (e2e/impact-map.json)"
	@echo "make scan-images  Construye las imágenes runtime, migrate y edge y las escanea con Grype, igual que el CI (unos 4 min; no necesita el stack)"
	@echo "make edge     Construye y levanta el borde real hss-edge como punto P-11 (necesita make up). Espera la conexión MQTT"
	@echo "make edge CAMERA_LAB_DIR=<ruta>  Lo mismo con la fuente camera-lab: construye gchub-camera-lab:dev desde ese clon y levanta el banco con el doble de visionkit (solo video simulado)"
	@echo "make edge SOURCE=api  Lo mismo con la API de entrada del borde (ADR 0036): hss-edge escucha en http://127.0.0.1:8780 y un emisor de ejemplo le envía los datos de la cámara virtual p01-pan1. Con SENDER=0, sin el emisor"
	@echo "make edge-e2e  Prueba de extremo a extremo: cámara virtual, camera-lab, hss-edge y nube (necesita make up OBSERVATION_PERIOD=60 HEARTBEAT=15 y make edge CAMERA_LAB_DIR=<ruta>; unos 3 min)"
	@echo "make edge-test  Verificaciones de apps/edge en contenedores: uv lock, ruff, mypy y pytest en Python 3.10 y 3.12, y vectores del contrato"
	@echo "Variable OBSERVATION_PERIOD=<s>  Período de observación EPP del simulador (60 o más; por defecto 300). Ejemplo: make up OBSERVATION_PERIOD=60"
	@echo "Variable E2E=1  Sube el límite de /api a 3000 peticiones por minuto para las pruebas de navegador (ADR 0031). Ejemplo: make up E2E=1"
	@echo "Variable HEARTBEAT=<s>  Latido de la ingesta en vivo (5 a 3600; por defecto 30). 2 latidos sin mensajes dejan el punto offline"
	@echo "Variable WAIT_TIMEOUT=<s>  Espera máxima de make up hasta que los servicios están sanos, después del build (por defecto 900)"

# Random development secrets. Runs only if .env does not exist.
.env:
	docker run --rm --user "$$(id -u):$$(id -g)" --volume "$(CURDIR):/repo" --workdir /repo \
		$(NODE_IMAGE) node scripts/generate-dev-env.mjs

# Creates .env if missing, or appends only the missing SIM_* and MSSQL_* variables. Prints no values.
sim-env:
	docker run --rm --user "$$(id -u):$$(id -g)" --volume "$(CURDIR):/repo" --workdir /repo \
		$(NODE_IMAGE) node scripts/generate-dev-env.mjs --add-missing

# Every build with changed code leaves the development image of before without a tag. These targets remove those
# images again (`clean-images`): `dev` and `sim` before they start (they block the terminal), the others at the end.
dev: .env sim-env clean-images
	$(COMPOSE) up --build --watch

# WAIT_TIMEOUT: seconds that `up` waits for every service to be healthy, after the build. A service that does not get
# healthy fails the command; without the limit it waits until someone stops it (a CI job: until the job timeout).
WAIT_TIMEOUT ?= 900
up: .env sim-env
	$(COMPOSE) up --build --detach --wait --wait-timeout $(WAIT_TIMEOUT)
	@$(PRUNE_DEV_IMAGES)

down:
	$(ALL_COMPOSE) down
	@$(PRUNE_DEV_IMAGES)

reset:
	$(ALL_COMPOSE) down --volumes
	@$(PRUNE_DEV_IMAGES)

# Removes the untagged development images of this project only: the label is set in apps/web/Dockerfile (stage `dev`)
# and apps/simulator/Dockerfile. An image that a container still uses stays. Images of other projects are not touched.
clean-images:
	@$(PRUNE_DEV_IMAGES)

logs:
	$(COMPOSE) logs --follow

ps:
	$(COMPOSE) ps

db-migrate: .env sim-env
	$(COMPOSE) run --rm db-migrate

# Integration tests of the database (ADR 0025 section 11). Database gchub_test only: the tests wipe it. Rebuilds the
# dev image so the tests run the current code. Service `db-test`, profile `test`.
test-db: .env sim-env
	@$(COMPOSE) --profile test run --rm --build db-test; status=$$?; $(PRUNE_DEV_IMAGES); exit $$status

sim: .env sim-env clean-images
	$(SIM_COMPOSE) up --build --watch

smoke:
	./scripts/smoke-test.sh

# Persistence test: the state that people create survives a restart of `web`. Needs `make up`. About 3 min. With
# FAILURE_DRILL=1 it also stops SQL Server for about 60 s (needs live findings: `make up OBSERVATION_PERIOD=60`).
db-e2e:
	./scripts/db-e2e.sh $(if $(FAILURE_DRILL),--failure-drill)

# End-to-end test (faults, boxes, origin of the data). Needs `make up OBSERVATION_PERIOD=60`; with `HEARTBEAT=15` it takes
# about 7 minutes (faults run in real time; with the default heartbeat of 30 s, about 8 minutes). It reads SIM_CONTROL_TOKEN from .env and never prints it. Uses the admin test user of the dev IdP.
sim-e2e: .env
	./scripts/sim-e2e.sh .env

# Browser tests (Playwright, ADR 0031). Need `make up E2E=1 OBSERVATION_PERIOD=60 HEARTBEAT=15`. They write to the dev
# database (decisions, incidents, zone drafts), like db-e2e. AREAS=p2,p5 runs only the tests with the tags @p2 and @p5.
e2e: .env
	./scripts/e2e.sh $(AREAS)

e2e-changed: .env
	./scripts/e2e.sh --changed

# The real edge `hss-edge` as point P-11 (ADR 0033), on a running stack (`make up` or `make dev`). Builds gchub-edge:dev,
# starts only the edge services (--no-deps: the stack is already up) and waits up to 60 s for the log line `mqtt connected`.
# Without CAMERA_LAB_DIR: the source `fake` (no camera, never a finding). It first removes the containers of an earlier
# `make edge CAMERA_LAB_DIR=...`: the bench lives in the network namespace of hss-edge.
# With CAMERA_LAB_DIR=<path to a clone of camera-lab>: builds gchub-camera-lab:dev from that folder with
# scripts/camera-lab-image.sh (camera-lab never enters this repository), starts edge-upload, hss-edge with the source
# `camera-lab` and the bench, and also waits up to EDGE_LAB_WAIT s for the log line `camera-lab camera online` (video
# live and anonymization reported active). The bench reads the coded stream lab-p01-pan1 and the truth routes of the
# simulator (SIM_TRUTH_TOKEN): `sim-env` adds the token to an old .env, `up --no-build --no-deps simulator` recreates the simulator
# only if its image or its configuration changed (a stack started before the token), and MediaMTX starts again if its
# running configuration (API on 127.0.0.1:9997 inside its container) has no lab- path.
EDGE_WAIT ?= 60
EDGE_LAB_WAIT ?= 180
CAMERA_LAB_DIR ?=
# The path reaches the shell only through the environment, quoted ("$$CAMERA_LAB_DIR"), never pasted into a command
# line: scripts/camera-lab-image.sh resolves it to an absolute folder and refuses anything else. A value with `$` is
# refused while Make reads this file, before any expansion of the value: Make would run a `$(shell ...)` in it.
ifneq ($(findstring $$,$(value CAMERA_LAB_DIR)),)
$(error CAMERA_LAB_DIR must be a plain folder path, without $$)
endif
export CAMERA_LAB_DIR
# SOURCE=api: the input API of the edge (ADR 0036, docs/borde/07_api-de-entrada.md). It starts edge-upload, hss-edge
# with the source `api` (port 127.0.0.1:8780 of the host) and the example sender, which reads the truth route
# /truth/p01-pan1/latest of the simulator (SIM_TRUTH_TOKEN) and sends it to the API. It waits up to EDGE_API_WAIT s for
# the log line `api camera state` with the status `ok` (the sender reported the camera). SENDER=0 starts no sender and does not wait for
# the camera: another process sends the data. The source changes: the containers of another source are removed first.
# The simulator is not built here, so the simulated world does not start again. A simulator started before this change
# has no route /truth/<camera>/latest: the target checks the route and asks for `make up`.
SOURCE ?=
SENDER ?= 1
EDGE_API_WAIT ?= 90
ifneq ($(filter-out api,$(SOURCE)),)
$(error SOURCE must be empty or api)
endif
ifneq ($(filter-out 0 1,$(SENDER)),)
$(error SENDER must be 0 or 1)
endif
ifeq ($(SOURCE),api)
ifneq ($(strip $(value CAMERA_LAB_DIR)),)
$(error Use SOURCE=api or CAMERA_LAB_DIR, not both)
endif
endif
# The edge follows the periods of the running stack (`make up OBSERVATION_PERIOD=60 HEARTBEAT=15`) unless this call
# gives its own: the observation period of the simulator and the heartbeat of the app. Empty: the defaults (300 s, 30 s).
edge: export SIM_OBSERVATION_PERIOD_SEC ?= $(shell $(COMPOSE) exec -T simulator printenv SIM_OBSERVATION_PERIOD_SEC 2>/dev/null)
edge: export SIM_EDGE_HEARTBEAT_SEC ?= $(shell $(COMPOSE) exec -T web printenv NUXT_TOWER_EDGE_HEARTBEAT_SECONDS 2>/dev/null)
edge: .env sim-env
	@$(COMPOSE) ps --status running --services | grep -qx mqtt || { echo "El stack no está en marcha: ejecuta make up primero"; exit 1; }
ifeq ($(SOURCE),api)
	$(COMPOSE) up --no-build --detach --no-deps --wait --wait-timeout 300 simulator
	@$(COMPOSE) exec -T simulator sh -c 'test -n "$$SIM_TRUTH_TOKEN"' || { echo "El simulador corre sin SIM_TRUTH_TOKEN: ejecuta make up y otra vez make edge SOURCE=api"; exit 1; }
	@$(COMPOSE) exec -T simulator node -e "fetch('http://127.0.0.1:8710/truth/p01-pan1/latest', { headers: { authorization: 'Bearer ' + process.env.SIM_TRUTH_TOKEN } }).then(r => process.exit(r.status === 200 || r.status === 204 ? 0 : 1), () => process.exit(1))" || { echo "El simulador en marcha no tiene la ruta /truth/<cámara>/latest (imagen anterior): ejecuta make up y otra vez make edge SOURCE=api"; exit 1; }
	$(COMPOSE) --profile edge build hss-edge
	$(ALL_COMPOSE) rm --stop --force camera-lab edge-sender
	$(API_COMPOSE) up --detach --no-deps --wait --wait-timeout 60 edge-upload
	@since=$$(date -u +%Y-%m-%dT%H:%M:%SZ); \
	$(API_COMPOSE) up --detach --no-deps --force-recreate hss-edge || exit 1; \
	if [ "$(SENDER)" = 0 ]; then echo "hss-edge (P-11) escucha la API de entrada en http://127.0.0.1:8780 (sin el emisor de ejemplo)"; exit 0; fi; \
	$(API_COMPOSE) up --detach --no-deps --force-recreate edge-sender || exit 1; \
	for i in $$(seq 1 $(EDGE_API_WAIT)); do \
		if $(API_COMPOSE) logs --since "$$since" --no-log-prefix hss-edge 2>/dev/null | grep '"api camera state"' | grep -q '"status":"ok"'; then echo "hss-edge (P-11) recibe los datos del emisor de ejemplo: cámara en línea"; break; fi; \
		if [ "$$i" = $(EDGE_API_WAIT) ]; then echo "El emisor no informó la cámara en $(EDGE_API_WAIT) s. Revisa: $(API_COMPOSE) logs edge-sender hss-edge"; exit 1; fi; \
		sleep 1; \
	done
else ifeq ($(strip $(value CAMERA_LAB_DIR)),)
	$(COMPOSE) --profile edge build hss-edge
	$(ALL_COMPOSE) rm --stop --force camera-lab edge-upload edge-sender
	$(COMPOSE) --profile edge up --detach --no-deps hss-edge
else
	./scripts/camera-lab-image.sh "$$CAMERA_LAB_DIR"
	$(COMPOSE) up --no-build --detach --no-deps --wait --wait-timeout 300 simulator
	@$(COMPOSE) exec -T simulator sh -c 'test -n "$$SIM_TRUTH_TOKEN"' || { echo "El simulador corre sin SIM_TRUTH_TOKEN: ejecuta make up y otra vez make edge CAMERA_LAB_DIR=<ruta>"; exit 1; }
	@$(COMPOSE) exec -T mediamtx wget -q -O - http://127.0.0.1:9997/v3/config/paths/list | grep -q '"name":"~^lab-' || $(COMPOSE) up --detach --no-deps --wait --wait-timeout 120 --force-recreate mediamtx
	$(COMPOSE) --profile edge build hss-edge
	$(ALL_COMPOSE) rm --stop --force camera-lab edge-sender
	$(LAB_COMPOSE) up --detach --no-deps --wait --wait-timeout 60 edge-upload
	$(LAB_COMPOSE) up --detach --no-deps hss-edge
	@since=$$(date -u +%Y-%m-%dT%H:%M:%SZ); \
	$(LAB_COMPOSE) up --detach --no-deps --force-recreate camera-lab || exit 1; \
	for i in $$(seq 1 $(EDGE_LAB_WAIT)); do \
		if $(LAB_COMPOSE) logs --since "$$since" --no-log-prefix hss-edge 2>/dev/null | grep -q '"camera-lab camera online"'; then echo "hss-edge (P-11) lee el banco de camera-lab: cámara en línea"; break; fi; \
		if [ "$$i" = $(EDGE_LAB_WAIT) ]; then echo "El banco no quedó en línea en $(EDGE_LAB_WAIT) s. Revisa: $(LAB_COMPOSE) logs camera-lab hss-edge"; exit 1; fi; \
		sleep 1; \
	done
endif
	@for i in $$(seq 1 $(EDGE_WAIT)); do \
		if $(COMPOSE) --profile edge logs --no-log-prefix hss-edge 2>/dev/null | grep -q '"mqtt connected"'; then echo "hss-edge (P-11) conectado al broker"; exit 0; fi; \
		sleep 1; \
	done; \
	echo "hss-edge no se conectó en $(EDGE_WAIT) s. Revisa: $(COMPOSE) --profile edge logs hss-edge"; exit 1
	@$(PRUNE_DEV_IMAGES)

# End-to-end test of stage 3 (ADR 0033): virtual camera -> camera-lab with the stand-in -> hss-edge -> MQTT and HTTPS ->
# app. Needs `make up OBSERVATION_PERIOD=60 HEARTBEAT=15` and `make edge CAMERA_LAB_DIR=<path>`. About 3 min. It restarts
# the camera-lab container (once without the guard variable of the stand-in, once with the drawings of the bench on)
# and leaves it running as `make edge` does. Local only: the CI has no camera-lab.
edge-e2e: .env
	./scripts/edge-e2e.sh .env

# Checks of apps/edge in containers (no Python or Node on the host), the same as the job `edge` of the ci workflow.
# PYTHON=3.10 or PYTHON=3.12 runs one version only.
edge-test:
	./scripts/edge-test.sh $(PYTHON)

# Same image scan as .github/workflows/containers.yml: Grype, advisories with a fix only, fails on high or critical.
# Builds the images without a tag and removes them at the end. Does not need the stack.
scan-images:
	./scripts/scan-images.sh

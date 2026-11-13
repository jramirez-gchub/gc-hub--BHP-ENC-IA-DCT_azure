# Local development. `make dev` prepares what is missing and starts the full stack in Docker.
# Requirements: Docker with Compose 2.23 or later, and GNU Make. Node is not required on the host.
.PHONY: help media dev up down logs ps smoke sim-e2e sim sim-up sim-down sim-reset sim-logs sim-env sim-app sim-app-up sim-app-down sim-app-logs

COMPOSE := docker compose --env-file .env -f infra/compose.yaml -f infra/compose.dev.yaml
SIM_COMPOSE := docker compose --env-file .env -f infra/compose.sim.yaml
# Simulator plus the Nuxt app in data mode `sim` (one Compose project: the app reaches the broker).
SIM_APP_COMPOSE := docker compose --env-file .env -f infra/compose.yaml -f infra/compose.dev.yaml -f infra/compose.sim.yaml -f infra/compose.sim-web.yaml
# Example media of the Ola 1 (mock mode): rendered by the 3D simulator into infra/ola1-media (git-ignored, ADR 0011).
MEDIA_DIR := infra/ola1-media
MEDIA_IMAGE := gchub-simulator:media
# The last scene is the last file written: when it exists, the whole pack exists. Targets that need the pack depend on it.
MEDIA_STAMP := $(MEDIA_DIR)/V10_celular_zona_y_oclusion.json
MEDIA_ARGS ?=
# Same image and digest as apps/web/Dockerfile.
NODE_IMAGE := node:24-alpine@sha256:a34ab6d7f6f4813f4d0c5469d74685604b962fbdbf5793a7bc7b4998ecb867c8

help:
	@echo "make dev      Levanta todo el stack en Docker con hot reload en http://localhost:3100 (Ctrl+C detiene)"
	@echo "make up       Levanta todo el stack en segundo plano, sin hot reload"
	@echo "make down     Detiene los contenedores (los datos se conservan)"
	@echo "make logs     Muestra los logs de todos los servicios"
	@echo "make ps       Muestra el estado de los servicios"
	@echo "make media    Genera los videos, miniaturas y anotaciones de ejemplo de la Ola 1 en infra/ola1-media (MEDIA_ARGS=--force los reemplaza)"
	@echo "make smoke    Ejecuta el smoke test contra http://localhost:3100"
	@echo "make sim      Levanta el simulador de cámaras (RTSP en rtsp://127.0.0.1:8554, Ctrl+C detiene)"
	@echo "make sim-up   Levanta el simulador de cámaras en segundo plano y espera que esté sano"
	@echo "make sim-down Detiene el simulador de cámaras"
	@echo "make sim-reset Detiene el simulador y borra sus volúmenes (datos, PKI, sesiones MQTT)"
	@echo "make sim-logs Muestra los logs del simulador de cámaras"
	@echo "make sim-app  Levanta el simulador y la aplicación en modo sim (http://localhost:3100 y consola en :8700)"
	@echo "make sim-app-up / sim-app-down / sim-app-logs  Lo mismo en segundo plano, detener y ver logs"
	@echo "make sim-e2e   Prueba de fallas de extremo a extremo (necesita make sim-app-up; dura unos 12 min)"

# Random development secrets. Runs only if .env does not exist.
.env:
	docker run --rm --user "$$(id -u):$$(id -g)" --volume "$(CURDIR):/repo" --workdir /repo \
		$(NODE_IMAGE) node scripts/generate-dev-env.mjs

# Renders the example media with the simulator image: no Node on the host, no service started, no network.
# The container runs as the invoking user, so the files belong to that user. Same Dockerfile as the simulator service.
media:
	docker build --quiet --file apps/simulator/Dockerfile --tag $(MEDIA_IMAGE) .
	docker run --rm --user "$$(id -u):$$(id -g)" --network none --read-only --cap-drop ALL --security-opt no-new-privileges:true \
		--volume "$(CURDIR)/$(MEDIA_DIR):/out" $(MEDIA_IMAGE) node src/cli.ts media-pack --out /out $(MEDIA_ARGS)

# Runs once: it does nothing when the pack exists. A failure only warns: the app shows placeholder images.
$(MEDIA_STAMP):
	@echo "Generando los medios de ejemplo de la Ola 1 (solo la primera vez, cerca de 1 a 2 min)..."
	@$(MAKE) --no-print-directory media || echo "ADVERTENCIA: no se generaron los medios de ejemplo. La app muestra imágenes de reemplazo. Ejecuta 'make media' para reintentar."

dev: .env $(MEDIA_STAMP)
	$(COMPOSE) up --build --watch

up: .env $(MEDIA_STAMP)
	$(COMPOSE) up --build --detach --wait

down:
	$(COMPOSE) down

logs:
	$(COMPOSE) logs --follow

ps:
	$(COMPOSE) ps

smoke:
	./scripts/smoke-test.sh

# Creates .env if missing, or appends only the missing SIM_* variables. Prints no values.
sim-env:
	docker run --rm --user "$$(id -u):$$(id -g)" --volume "$(CURDIR):/repo" --workdir /repo \
		$(NODE_IMAGE) node scripts/generate-dev-env.mjs --add-missing

sim: sim-env
	$(SIM_COMPOSE) up --build --watch

sim-up: sim-env
	$(SIM_COMPOSE) up --build --detach --wait

sim-down:
	$(SIM_COMPOSE) down

sim-reset:
	$(SIM_COMPOSE) down --volumes

sim-logs:
	$(SIM_COMPOSE) logs --follow

# Simulator and the Nuxt app in data mode `sim`. Do not run it together with `make dev`: both use port 3100.
sim-app: .env sim-env $(MEDIA_STAMP)
	$(SIM_APP_COMPOSE) up --build --watch

sim-app-up: .env sim-env $(MEDIA_STAMP)
	$(SIM_APP_COMPOSE) up --build --detach --wait

sim-app-down:
	$(SIM_APP_COMPOSE) down

sim-app-logs:
	$(SIM_APP_COMPOSE) logs --follow

# End-to-end fault test (Fase 7). Needs the stack up (`make sim-app-up`). It takes about 12 minutes: faults run in real time.
# It reads SIM_CONTROL_TOKEN from .env and never prints it. Uses the admin test user of the development IdP.
sim-e2e: .env
	./scripts/sim-e2e.sh .env

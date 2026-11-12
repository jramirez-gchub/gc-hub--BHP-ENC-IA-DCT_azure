# Local development. `make dev` prepares what is missing and starts the full stack in Docker.
# Requirements: Docker with Compose 2.23 or later, and GNU Make. Node is not required on the host.
.PHONY: help dev up down logs ps smoke sim sim-up sim-down sim-logs sim-env

COMPOSE := docker compose --env-file .env -f infra/compose.yaml -f infra/compose.dev.yaml
SIM_COMPOSE := docker compose --env-file .env -f infra/compose.sim.yaml
# Same image and digest as apps/web/Dockerfile.
NODE_IMAGE := node:24-alpine@sha256:a34ab6d7f6f4813f4d0c5469d74685604b962fbdbf5793a7bc7b4998ecb867c8

help:
	@echo "make dev      Levanta todo el stack en Docker con hot reload en http://localhost:3100 (Ctrl+C detiene)"
	@echo "make up       Levanta todo el stack en segundo plano, sin hot reload"
	@echo "make down     Detiene los contenedores (los datos se conservan)"
	@echo "make logs     Muestra los logs de todos los servicios"
	@echo "make ps       Muestra el estado de los servicios"
	@echo "make smoke    Ejecuta el smoke test contra http://localhost:3100"
	@echo "make sim      Levanta el simulador de cámaras (RTSP en rtsp://127.0.0.1:8554, Ctrl+C detiene)"
	@echo "make sim-up   Levanta el simulador de cámaras en segundo plano y espera que esté sano"
	@echo "make sim-down Detiene el simulador de cámaras"
	@echo "make sim-logs Muestra los logs del simulador de cámaras"

# Random development secrets. Runs only if .env does not exist.
.env:
	docker run --rm --user "$$(id -u):$$(id -g)" --volume "$(CURDIR):/repo" --workdir /repo \
		$(NODE_IMAGE) node scripts/generate-dev-env.mjs

dev: .env
	$(COMPOSE) up --build --watch

up: .env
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
	$(SIM_COMPOSE) up --build

sim-up: sim-env
	$(SIM_COMPOSE) up --build --detach --wait

sim-down:
	$(SIM_COMPOSE) down

sim-logs:
	$(SIM_COMPOSE) logs --follow

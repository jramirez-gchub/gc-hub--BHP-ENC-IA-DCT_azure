# GC-HUB

Sistema web interno: Torre de Control HSS. Aplicación Nuxt 4 (web, BFF OIDC y API de datos). El registro durable es SQL Server 2025 en desarrollo y Azure SQL Database como destino de producción (ADR 0025). Todo dato de los dashboards nace en un mundo simulado de 10 puntos y entra por el mismo contrato que usará el mundo real (ADR 0020).

- Reglas para agentes y personas: [AGENTS.md](AGENTS.md)
- Decisiones de arquitectura: [docs/adr](docs/adr/README.md)
- Plan de dashboards HSS de la Torre de Control HSS: [docs/dashboards/tower](docs/dashboards/tower/README.md)
- Reglas de Nuxt y del layer `tower`: [apps/web/AGENTS.md](apps/web/AGENTS.md)
- Borde real `hss-edge` (Python, ADR 0033): [apps/edge/README.md](apps/edge/README.md) y [apps/edge/AGENTS.md](apps/edge/AGENTS.md)
- Requerimientos de la Torre de Control HSS: [docs/requerimientos/ola1](docs/requerimientos/ola1/README.md)
- Simulador de borde y cámaras (búsqueda de arte previo, protocolo, plan y mundo 3D): [docs/simulador](docs/simulador/README.md)
- Presentación de la arquitectura, del stack y de la conexión con el borde (protocolos, formatos, seguridad y 3 diagramas interactivos): [docs/presentacion/arquitectura-y-stack.html](docs/presentacion/arquitectura-y-stack.html). Abre el archivo en un navegador.
- Presentación de seguridad (controles actuales, brechas, normativa de Chile y prioridades): [docs/presentacion/seguridad-estado-y-brechas.html](docs/presentacion/seguridad-estado-y-brechas.html). Informe completo: [docs/seguridad](docs/seguridad/README.md). Abre el archivo en un navegador. Las 2 presentaciones deben estar siempre al día (`AGENTS.md` sección 4, regla 10).
- Propuesta de stack: <https://claude.ai/artifact/FpJJjnRbAqKbBckXokJRDi>. El enlace es privado: pide acceso a su autor. Describe la propuesta inicial. Los ADR tienen el estado vigente.

Licencia: propietaria de GC-HUB SpA. Lee [LICENSE](LICENSE) y el [ADR 0027](docs/adr/0027-valkey-y-licencias-del-nucleo.md).

ADVERTENCIA: `docs/requerimientos`, `docs/dashboards`, `docs/simulador`, `docs/presentacion`, `docs/seguridad` y `fixtures/seed` son confidenciales (NDA). No copies su contenido fuera del repositorio.

## Estructura

```text
apps/web/            Nuxt 4: Torre de Control HSS, BFF OIDC y API de datos (SQL Server y almacén en memoria)
apps/simulator/      Mundo simulado: 10 puntos, cámaras, borde, historial de 1 mes, consola. Solo desarrollo
apps/edge/           Borde real hss-edge en Python (ADR 0033): canal MQTT 5 con la nube y fuente camera-lab. Punto de prueba P-11
packages/edge-contract/ Contrato de mensajes entre el borde y la nube (v0.2, ADR 0018 y 0020)
e2e/                 Pruebas de navegador (Playwright) de las pantallas P1 a P9 (ADR 0031). Ver e2e/README.md
infra/               Docker Compose local: compose.yaml (Valkey, SQL Server e IdP), compose.sim.yaml (mundo simulado), compose.dev.yaml (app y relé), compose.edge.yaml (borde real, solo con make edge), compose.camera-lab.yaml y camera-lab/ (banco de camera-lab con el doble de visionkit, solo con make edge CAMERA_LAB_DIR=<ruta>)
docs/adr/            Decisiones de arquitectura y de seguridad
docs/dashboards/     Plan de pantallas, indicadores y contrato de API de los dashboards
docs/requerimientos/ Requerimientos de la Torre de Control HSS y matriz de trazabilidad
fixtures/seed/       Semilla congelada del historial (fecha fija). Solo la usan los tests de la aplicación
scripts/             Generador de .env, smoke test (smoke-test.sh) y pruebas de extremo a extremo (db-e2e.sh, sim-e2e.sh)
Makefile             Comandos de desarrollo (make dev: la aplicación y el mundo simulado)
AGENTS.md            Reglas para agentes y personas. apps/web/AGENTS.md agrega las reglas de Nuxt
CONTRIBUTING.md      Guía para contribuir: flujo, tamaño de los pull requests, evidencia y revisión
CLAUDE.md, .claude/  Configuración de Claude Code: importa AGENTS.md, bloquea la lectura de .env, define el revisor de seguridad y el skill prove-it-validation
.github/workflows/   CI y controles de seguridad (acciones fijadas por SHA)
```

## Arranque local (recomendado)

Requisitos:

- Docker con Docker Compose 2.23 o superior y GNU Make. No necesitas Node en el equipo.
- Linux, macOS o Windows con WSL 2. El `Makefile` usa comandos de shell POSIX.
- Acceso a internet en la primera ejecución: Docker Hub, `ghcr.io` y el registro de npm.
- Memoria: SQL Server usa hasta 2.560 MiB (`mem_limit` de `mssql`). La imagen es solo `amd64`.
- Puertos 3100, 8090, 56379, 51433, 8700, 8554, 8889, 8189/udp, 8190/udp y 8883 libres en `127.0.0.1`.

La primera construcción de las imágenes tarda varios minutos. La descarga de las imágenes base depende de la red.

1. Ejecuta `make dev` desde la raíz del repositorio.
2. Abre <http://localhost:3100> y elige un usuario de prueba en el IdP local.

| Usuario | Rol | Permisos |
| --- | --- | --- |
| Ana Admin | `admin` | Todo, incluida la configuración y la auditoría de la Torre de Control HSS |
| Andrés Analista | `analyst` | Revisión de hallazgos, video en vivo y PTZ de la Torre de Control HSS |
| Laura Lectora | `viewer` | Torre de Control HSS (solo leer) |
| Especialista HSS 01 | `analyst` | Como Andrés, pero en la Torre de Control HSS solo ve P-01 y P-02 |

`make dev` hace estos pasos:

1. Si `.env` no existe, lo crea con secretos aleatorios de desarrollo. Si faltan variables `SIM_*`, las agrega.
2. Construye las imágenes de desarrollo.
3. Levanta 13 servicios: Valkey, SQL Server, el IdP, el mundo simulado (4 puntos con vida y 6 sin activar) y Nuxt. Cuatro servicios terminan al cumplir su tarea: `mssql-tls`, `pki`, `db-init` y `db-migrate`.
4. `mssql-tls` crea la CA de desarrollo. `db-init` crea las bases `gchub` y `gchub_test` y sus logins. `db-migrate` aplica las migraciones como `gchub_owner`.
5. El simulador escribe un historial de 1 mes en el volumen `sim-seed`. Nuxt comprueba que la base tiene la última migración. Después espera el paquete completo e importa el historial en 1 transacción, 1 sola vez y solo en desarrollo (ADR 0025). La importación tarda unos 20 s.
6. Nuxt carga el almacén desde la base. Cuando termina, abre sus endpoints de datos y conecta la ingesta en vivo con el broker. Hasta ese momento, los endpoints de datos responden 503.
7. Copia cada cambio de código al contenedor de Nuxt y del simulador (hot reload).

No existe un modo de la aplicación sin el mundo simulado. Para detener todo, presiona Ctrl+C o ejecuta `make down`. Los volúmenes se conservan, también el de la base de datos (`mssqldata`).

| Comando | Acción |
| --- | --- |
| `make dev` | Levanta la aplicación y el mundo simulado con hot reload (logs en la terminal) |
| `make up` | Lo mismo en segundo plano, sin hot reload. Espera que todo esté sano |
| `make down` | Detiene los contenedores. Conserva los volúmenes |
| `make reset` | Detiene los contenedores y borra los volúmenes (PKI, historial, sesiones y base de datos) |
| `make logs` | Muestra los logs |
| `make ps` | Muestra el estado de los servicios |
| `make clean-images` | Borra las imágenes de desarrollo sin etiqueta de este proyecto. `make up`, `make down`, `make reset` y `make test-db` ya lo ejecutan |
| `make db-migrate` | Aplica las migraciones pendientes a la base `gchub` como `gchub_owner` |
| `make test-db` | Tests de integración contra SQL Server real. Usan solo la base `gchub_test` |
| `make sim` | Levanta solo el simulador, sin la aplicación. Sirve para trabajar en el simulador |
| `make smoke` | Smoke test de seguridad y de datos. Necesita `make up` |
| `make db-e2e` | Prueba que el estado de las personas sobrevive a un reinicio de `web` (59 comprobaciones, unos 3 min). Necesita `make up` |
| `make db-e2e FAILURE_DRILL=1` | Lo anterior y una falla de la base: detiene `mssql` unos 60 s durante la ingesta (unos 8 min). Necesita `make up OBSERVATION_PERIOD=60` |
| `make sim-e2e` | Prueba de fallas, recuadros y origen del dato (unos 7 min). Necesita `make up OBSERVATION_PERIOD=60 HEARTBEAT=15` |
| `make e2e` | Pruebas de navegador de todas las pantallas (Playwright, ADR 0031). Necesita `make up E2E=1 OBSERVATION_PERIOD=60 HEARTBEAT=15`. `AREAS=p2,p5` ejecuta solo esas áreas; `make e2e-changed`, solo las áreas cambiadas |
| `make scan-images` | Construye las imágenes `runtime`, `migrate` y `edge` y las escanea con Grype, igual que el job `containers` del CI (unos 4 min). No necesita el stack |
| `make edge` | Construye y levanta el borde real `hss-edge` como punto `P-11` (ADR 0033), con la fuente `fake`. Necesita `make up` o `make dev` |
| `make edge CAMERA_LAB_DIR=<ruta>` | Lo mismo con la fuente `camera-lab`: construye `gchub-camera-lab:dev` desde un clon local de `camera-lab` y levanta el banco con el doble de `visionkit`, sobre el flujo codificado `lab-p01-pan1` de la cámara virtual `p01-pan1`. El doble toma las personas y las cabezas del simulador. Solo video simulado ([docs/borde/05_integracion-camera-lab-con-doble.md](docs/borde/05_integracion-camera-lab-con-doble.md)) |
| `make edge-e2e` | Prueba de extremo a extremo de cámara virtual, `camera-lab`, `hss-edge` y nube: hallazgo con miniatura, concordancia del hallazgo y de la miniatura con la verdad del mundo simulado (recuadro, falta y cabezas ocultas), observaciones, privacidad, falla cerrada del doble y falla cerrada con los dibujos del banco encendidos. Necesita `make up OBSERVATION_PERIOD=60 HEARTBEAT=15` y `make edge CAMERA_LAB_DIR=<ruta>`. Unos 3 min. Solo en el equipo |
| `make edge-test` | Verificaciones de `apps/edge` en contenedores: `uv lock --check`, `ruff`, `mypy` y `pytest` en Python 3.10 y 3.12, y vectores del contrato. No necesita Python ni Node en el equipo |

`make up OBSERVATION_PERIOD=60` fija en 60 s el período de observación EPP del simulador (por defecto 300 s). Usa la variable `OBSERVATION_PERIOD` con cualquier comando que levante el stack.

PRECAUCIÓN: Safari no siempre resuelve `idp.localhost`. Usa Chrome, Edge o Firefox (ADR 0010).

### Dashboards de la Torre de Control HSS

- Abre <http://localhost:3100/app/tower>. El menú lateral tiene las 9 pantallas (P1 a P9).
- Diseños de las pantallas: [docs/dashboards/tower/diseno](docs/dashboards/tower/diseno/README.md). Estado del arte: `docs/dashboards/tower/08_estado_del_arte.md`.
- Los datos salen solo del mundo simulado (ADR 0020). La interfaz muestra la marca "Datos simulados".
- Al arrancar, la aplicación tiene 1 mes de historial. Las fotos y los clips del historial se piden al simulador cuando una persona abre el hallazgo.
- Los hallazgos en vivo de los 4 puntos activos llegan por el contrato de borde (MQTT y HTTPS).
- SQL Server guarda las decisiones, la auditoría, los borradores y las versiones de zonas, las reglas, la programación de reportes, el alcance de usuarios y la secuencia `EXP-`. Un reinicio de Nuxt no los pierde (ADR 0025).
- PRECAUCIÓN: un reinicio de Nuxt pierde el estado efímero: bloqueos y posiciones PTZ, sesiones de video en vivo, cuotas por usuario, presencia de los puntos, última telemetría y archivos de evidencia en subida. Los archivos de evidencia del hallazgo en vivo están en un `tmpfs` del contenedor `web` y también se pierden. El detalle está en `docs/dashboards/tower/09_modelo_de_datos.md`, sección 10.
- El estado de la base de datos se acumula en desarrollo. Para volver a un historial nuevo, ejecuta `make reset`.
- Para probar el alcance por punto, entra en el IdP local como "Especialista HSS 01". Ese usuario ve solo P-01 y P-02.

## Simulador de cámaras y borde

El simulador reemplaza a las cámaras y al borde mientras no hay hardware. Es solo para desarrollo y demostración (ADR 0016).

1. Ejecuta `make dev` o `make up` desde la raíz del repositorio.
2. Abre <http://127.0.0.1:8700> y escribe el token (`SIM_CONTROL_TOKEN` en `.env`).

`make sim` levanta solo el simulador, sin la aplicación. Los puertos 8700, 8554, 8889, 8189/udp y 8883 quedan en `127.0.0.1`. `make dev` agrega el 3100 y el 8190/udp. La guía completa está en [docs/simulador/05_guia_de_uso.md](docs/simulador/05_guia_de_uso.md).

## Puertos locales (solo 127.0.0.1)

| Servicio | Puerto |
| --- | --- |
| Nuxt | 3100 |
| IdP de desarrollo (OIDC), `http://idp.localhost:8090` | 8090 |
| Valkey | 56379 |
| SQL Server (`mssql`) | 51433 |
| Consola del simulador | 8700 |
| Video crudo (RTSP), WebRTC y broker MQTT del simulador | 8554, 8889, 8189/udp y 8883 |
| Relé de medios en la nube (WebRTC) | 8190/udp |

## Verificación

| Comando | Qué valida |
| --- | --- |
| `pnpm lint` | ESLint |
| `pnpm typecheck` | vue-tsc |
| `pnpm test` | Vitest: esquemas, cálculos y cada handler de la API (401, 403, 404, 400 y caso correcto). No necesita SQL Server y no ejecuta la suite de la base de datos |
| `make test-db` | Suite de integración (`*.db.spec.ts`) contra SQL Server 2025 real, en la base `gchub_test`. Ejecútala si un cambio toca el esquema o la persistencia |
| `pnpm --filter simulator test` | Tests del simulador. Para `lint` y `typecheck`, cambia el comando |
| `pnpm --filter @gchub/edge-contract test` | Tests del contrato borde–nube. Para `lint` y `typecheck`, cambia el comando |
| `make edge-test` o `./scripts/edge-test.sh [3.10\|3.12]` | Borde real `hss-edge`: lockfile, lint, tipos y tests de Python, vectores de conformidad y validación de los eventos de los tests con el contrato TypeScript |
| `make smoke` o `./scripts/smoke-test.sh` | Flujo completo con el mundo simulado: OIDC, permisos, CSRF, alcance por punto (IDOR), Torre de Control HSS, evidencia bajo demanda, revocación de sesión y rate limit |
| `make db-e2e` o `./scripts/db-e2e.sh` | Persistencia: decisión, preservación, incidente, alcance, zonas y exportación sobreviven a un reinicio de `web`, y el registro de auditoría no tiene ruta de escritura. Con `FAILURE_DRILL=1` (`--failure-drill` en el script) detiene `mssql` durante la ingesta |
| `make sim-e2e` o `./scripts/sim-e2e.sh .env` | Fallas del simulador (a a g), recuadros contra la verdad-terreno (h) y origen del dato entre puntos (i) |
| `make e2e` o `./scripts/e2e.sh [p2,p5 \| --changed]` | Pantallas en un navegador (Chromium): login, filtros, roles y alcance, y los casos de uso de P1 a P9. Corre en la imagen de Playwright. Ver `e2e/README.md` |
| `make scan-images` o `./scripts/scan-images.sh [runtime\|migrate\|edge]` | Escaneo de vulnerabilidades de las imágenes, con las mismas opciones del CI: solo avisos con corrección, falla con avisos altos o críticos. Ejecútalo antes de un push que cambia el `Dockerfile`, el lockfile o la imagen base |

- `pnpm lint`, `pnpm typecheck` y `pnpm test` necesitan Node en el equipo y `pnpm install --frozen-lockfile`.
- Sin Node en el equipo, ejecuta las mismas pruebas dentro del contenedor, con `make dev` en marcha: `docker exec gchub-web-1 pnpm test`. Cambia `test` por `lint` o `typecheck`.
- El smoke test y la prueba de extremo a extremo necesitan `bash`, `curl` y `python3` en el equipo, y el stack en marcha (`make up`).
- PRECAUCIÓN: el último paso del smoke test activa el rate limit. El login queda bloqueado cerca de 1 min.
- PRECAUCIÓN: `make e2e` escribe en la base de desarrollo: decisiones, notas, incidentes y borradores de zonas. Esos datos quedan hasta `make reset`.
- PRECAUCIÓN: `make db-e2e` escribe en la base de desarrollo. Cada ejecución crea 1 incidente, decide y preserva hallazgos, publica 1 versión de zonas y exporta evidencia. Esos datos quedan hasta `make reset`. El script restaura solo el alcance del usuario de prueba.
- `make db-e2e` necesita `bash`, `curl`, `python3` y `docker compose`. Con `FAILURE_DRILL=1` necesita hallazgos en vivo: ejecuta `make up OBSERVATION_PERIOD=60` antes.

## Problemas comunes

| Síntoma | Causa y solución |
| --- | --- |
| `make dev` falla con "port is already allocated" | Otro proceso usa uno de los puertos de la tabla anterior. Detén ese proceso o ejecuta `make down`. |
| El login responde 429 | El rate limit está activo, por ejemplo después del smoke test. Espera 1 min. |
| El contenedor `web` se reconstruye solo | Cambiaste `apps/web/package.json`, `pnpm-lock.yaml` o `pnpm-workspace.yaml`. Espera el fin de la construcción. |
| Un cambio no llega al contenedor | `make dev` sincroniza `app`, `layers`, `server`, `shared`, `nuxt.config.ts` y `fixtures/seed`. Para otro archivo, ejecuta `make dev` otra vez. |
| Las decisiones o las zonas publicadas desaparecen | Ejecutaste `make reset`: borra el volumen de la base de datos. Un reinicio de Nuxt no las borra. |
| `mssql` no queda sano o se cierra | SQL Server necesita unos 2.560 MiB de memoria y una CPU `amd64`. Libera memoria en Docker y revisa `make logs`. |
| `/api/health` informa `db: error` | La base de datos no responde, el esquema no coincide con la última migración, la ingesta está detenida por una falla o la importación de la semilla quedó parcial. Ejecuta `make ps` y `make logs`. Si el log dice `db_schema_mismatch`, ejecuta `make db-migrate`. Si dice `seed_import_partial`, sigue la fila siguiente. |
| El log dice `seed_import_partial` y los endpoints de datos responden 503 | La base tiene filas de una semilla importada a medias por una versión anterior del código. La aplicación no importa encima. Ejecuta `make reset` (borra los volúmenes, también la base) y después `make dev`. |
| La aplicación muestra "sin datos" o responde 503 | La aplicación espera la semilla o la carga desde la base. Espera hasta 60 s (`NUXT_TOWER_SEED_WAIT_SECONDS`) o ejecuta `make ps` y `make logs`. Si el log dice `db_startup_failed` o `db_schema_mismatch`, revisa la fila de `db: error`. |
| Después de actualizar al contrato v2, la aplicación no muestra puntos y el log dice `load_rows_invalid` | La base de datos tiene la semilla del contrato v1 (ID de cámara `TOP`, campo `kind`). La aplicación no importa encima y descarta esos puntos. Ejecuta `make reset` (borra los volúmenes, también la base de datos) y después `make dev` (ADR 0024, modelo de datos sección 1.4). |
| El navegador no abre `idp.localhost` | Usa Chrome, Edge o Firefox (ADR 0010). |
| `pnpm setup:env` dice ".env already exists" | El archivo ya existe. Bórralo solo si necesitas secretos nuevos. |

## Cómo contribuir

Lee [CONTRIBUTING.md](CONTRIBUTING.md). La guía explica el flujo de trabajo, el tamaño de los pull requests, la validación con evidencia y la revisión entre pares.

ADVERTENCIA: el IdP de `infra/idp` es solo para desarrollo. Acepta cualquier usuario y no valida tokens en el intercambio. No lo uses en otro entorno.

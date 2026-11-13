# GC-HUB

Sistema web interno: Torre de Control HSS de la Ola 1. Aplicación Nuxt 4 (web, BFF OIDC y API de datos). Hoy no tiene base de datos: los dashboards usan datos simulados (ADR 0011, ADR 0013). El modo `sim` usa un borde simulado.

- Reglas para agentes y personas: [AGENTS.md](AGENTS.md)
- Decisiones de arquitectura: [docs/adr](docs/adr/README.md)
- Plan de dashboards HSS de la Ola 1: [docs/dashboards/ola1](docs/dashboards/ola1/README.md)
- Reglas de Nuxt y del layer `ola1`: [apps/web/AGENTS.md](apps/web/AGENTS.md)
- Requerimientos de la Ola 1: [docs/requerimientos/ola1](docs/requerimientos/ola1/README.md)
- Simulador de borde y cámaras (búsqueda de arte previo, protocolo, plan y mundo 3D): [docs/simulador](docs/simulador/README.md)
- Propuesta de stack: <https://claude.ai/artifact/FpJJjnRbAqKbBckXokJRDi>. El enlace es privado: pide acceso a su autor. Describe la propuesta inicial. Los ADR tienen el estado vigente.

ADVERTENCIA: `docs/requerimientos`, `docs/dashboards`, `docs/simulador` y `fixtures/ola1` son confidenciales (NDA). No copies su contenido fuera del repositorio.

## Estructura

```text
apps/web/            Nuxt 4: Torre de Control HSS, BFF OIDC y API de datos (modo mock)
apps/simulator/      Simulador de cámaras y borde (mundo 3D, RTSP, ONVIF, consola). Solo desarrollo
packages/edge-contract/ Contrato de mensajes entre el borde y la nube (borrador v0, ADR 0018)
infra/               Docker Compose local (Valkey e IdP de desarrollo)
infra/compose.sim.yaml Compose del simulador (make sim). compose.sim-web.yaml agrega la app en modo sim
docs/adr/            Decisiones de arquitectura y de seguridad
docs/dashboards/     Plan de pantallas, indicadores y contrato de API de los dashboards
docs/requerimientos/ Requerimientos de la Ola 1 y matriz de trazabilidad
fixtures/ola1/       Datos simulados de la Ola 1 con el formato de la API
scripts/             Generador de .env, smoke test y generador de datos simulados (ola1-fixtures)
Makefile             Comandos de desarrollo (make dev)
AGENTS.md            Reglas para agentes y personas. apps/web/AGENTS.md agrega las reglas de Nuxt
CLAUDE.md, .claude/  Configuración de Claude Code: importa AGENTS.md, bloquea la lectura de .env y define el revisor de seguridad
.github/workflows/   CI y controles de seguridad (acciones fijadas por SHA)
```

## Arranque local (recomendado)

Requisitos:

- Docker con Docker Compose 2.23 o superior y GNU Make. No necesitas Node en el equipo.
- Linux, macOS o Windows con WSL 2. El `Makefile` usa comandos de shell POSIX.
- Acceso a internet en la primera ejecución: Docker Hub, `ghcr.io` y el registro de npm.
- Puertos 3100, 8090 y 56379 libres en `127.0.0.1`.

La primera construcción de la imagen tarda cerca de 80 s. La descarga de las imágenes base depende de la red.

1. Ejecuta `make dev` desde la raíz del repositorio.
2. Abre <http://localhost:3100> y elige un usuario de prueba en el IdP local.

| Usuario | Rol | Permisos |
| --- | --- | --- |
| Ana Admin | `admin` | Todo, incluida la configuración y la auditoría de la Ola 1 |
| Andrés Analista | `analyst` | Revisión de hallazgos, video en vivo y PTZ de la Ola 1 |
| Laura Lectora | `viewer` | Ola 1 (solo leer) |
| Especialista HSS 01 | `analyst` | Como Andrés, pero en la Ola 1 solo ve P-01 y P-02 |

`make dev` hace estos pasos:

1. Si `.env` no existe, lo crea con secretos aleatorios de desarrollo.
2. Construye las imágenes de desarrollo.
3. Levanta Valkey, el IdP y Nuxt.
4. Copia cada cambio de código al contenedor de Nuxt (hot reload).

Para detener todo, presiona Ctrl+C o ejecuta `make down`. Las sesiones de Valkey se conservan.

| Comando | Acción |
| --- | --- |
| `make dev` | Levanta todo con hot reload (logs en la terminal) |
| `make up` | Levanta todo en segundo plano, sin hot reload |
| `make down` | Detiene los contenedores |
| `make logs` | Muestra los logs |
| `make ps` | Muestra el estado de los servicios |
| `make smoke` | Ejecuta el smoke test |
| `make sim` | Levanta el simulador de cámaras con logs en la terminal |
| `make sim-up` | Levanta el simulador en segundo plano |
| `make sim-down` | Detiene el simulador |
| `make sim-reset` | Detiene el simulador y borra sus volúmenes |
| `make sim-logs` | Muestra los logs del simulador |
| `make sim-app` | Levanta el simulador y la aplicación en modo de datos `sim` (puerto 3100) |
| `make sim-app-up`, `make sim-app-down`, `make sim-app-logs` | Lo mismo en segundo plano, detenerlo y ver sus logs |
| `make sim-e2e` | Prueba de fallas de extremo a extremo (unos 12 min). Necesita `make sim-app-up` |

PRECAUCIÓN: Safari no siempre resuelve `idp.localhost`. Usa Chrome, Edge o Firefox (ADR 0010).

### Dashboards de la Ola 1 (Torre de Control HSS)

- Abre <http://localhost:3100/app/ola1>. El menú lateral tiene las 9 pantallas (P1 a P9). Las 9 funcionan en modo mock.
- Diseños de las pantallas: [docs/dashboards/ola1/diseno](docs/dashboards/ola1/diseno/README.md). Estado del arte: `docs/dashboards/ola1/08_estado_del_arte.md`.
- Los datos son simulados (`fixtures/ola1`, ADR 0011). La interfaz muestra la marca "Datos simulados".
- Las miniaturas y los videos de ejemplo salen del simulador 3D. `make dev`, `make up`, `make sim-app` y `make sim-app-up` los generan solos la primera vez en `infra/ola1-media` (cerca de 40 s, 28 MB, fuera de git). Para regenerarlos: `make media` (`MEDIA_ARGS=--force` reemplaza los existentes). Para usar otra carpeta, define `OLA1_SYNTHETIC_MEDIA_DIR=/ruta` en `.env`.
- PRECAUCIÓN: el estado del modo mock queda en memoria: decisiones, bloqueos PTZ, auditoría, borradores y versiones de zonas, reglas, programación de reportes y alcance de usuarios. Se pierde al reiniciar Nuxt o al cambiar un archivo del servidor.
- Para probar el alcance por punto, entra en el IdP local como "Especialista HSS 01". Ese usuario ve solo P-01 y P-02.

## Simulador de cámaras y borde

El simulador reemplaza a las cámaras y al borde mientras no hay hardware. Es solo para desarrollo y demostración (ADR 0016).

1. Ejecuta `make sim` desde la raíz del repositorio.
2. Abre <http://127.0.0.1:8700> y escribe el token (`SIM_CONTROL_TOKEN` en `.env`).

Para ver el video en vivo y el PTZ en la aplicación, ejecuta `make sim-app` (modo de datos `sim`, ADR 0019). Los puertos 8700, 8554, 8889, 8189/udp y 8883 quedan en `127.0.0.1`. `make sim-app` agrega el 8190/udp. La guía completa está en [docs/simulador/05_guia_de_uso.md](docs/simulador/05_guia_de_uso.md).

## Arranque con Nuxt fuera de Docker (alternativa)

Requisitos: lo anterior más Node.js 22 o superior con Corepack. pnpm descarga Node 24.x por `devEngines`.

1. Crea el archivo `.env`: `pnpm setup:env`
2. Instala las dependencias JS: `pnpm install --frozen-lockfile`
3. Levanta Valkey y el IdP: `pnpm infra:up`
4. Inicia Nuxt: `pnpm dev`

PRECAUCIÓN: no ejecutes `make dev` y `pnpm dev` al mismo tiempo. Los dos usan el puerto 3100.

Con Node 22 en el equipo, pnpm descarga Node 24 para ejecutar los scripts.

## Puertos locales (solo 127.0.0.1)

| Servicio | Puerto |
| --- | --- |
| Nuxt | 3100 |
| IdP de desarrollo (OIDC), `http://idp.localhost:8090` | 8090 |
| Valkey | 56379 |

## Verificación

| Comando | Qué valida |
| --- | --- |
| `pnpm lint` | ESLint |
| `pnpm typecheck` | vue-tsc |
| `pnpm test` | Vitest: esquemas, cálculos y cada handler de la API (401, 403, 404, 400 y caso correcto) |
| `pnpm --filter simulator test` | Tests del simulador. Para `lint` y `typecheck`, cambia el comando |
| `pnpm --filter @gchub/edge-contract test` | Tests del contrato borde–nube. Para `lint` y `typecheck`, cambia el comando |
| `make smoke` o `./scripts/smoke-test.sh` | Flujo completo: OIDC, permisos, CSRF, alcance por punto (IDOR), Ola 1, revocación de sesión y rate limit |

- `pnpm lint`, `pnpm typecheck` y `pnpm test` necesitan Node en el equipo y `pnpm install --frozen-lockfile`.
- Sin Node en el equipo, ejecuta las mismas pruebas dentro del contenedor, con `make dev` en marcha: `docker exec gchub-web-1 pnpm test`. Cambia `test` por `lint` o `typecheck`.
- El smoke test necesita `bash`, `curl` y `python3` en el equipo, y el stack en marcha.
- PRECAUCIÓN: el último paso del smoke test activa el rate limit. El login queda bloqueado cerca de 1 min.

## Problemas comunes

| Síntoma | Causa y solución |
| --- | --- |
| `make dev` falla con "port is already allocated" | Otro proceso usa el puerto 3100, 8090 o 56379. Detén ese proceso o ejecuta `make down`. |
| El login responde 429 | El rate limit está activo, por ejemplo después del smoke test. Espera 1 min. |
| El contenedor `web` se reconstruye solo | Cambiaste `apps/web/package.json`, `pnpm-lock.yaml` o `pnpm-workspace.yaml`. Espera el fin de la construcción. |
| Un cambio no llega al contenedor | `make dev` sincroniza `app`, `layers`, `server`, `shared`, `nuxt.config.ts` y `fixtures/ola1`. Para otro archivo, ejecuta `make dev` otra vez. |
| Las decisiones o las zonas publicadas desaparecen | El estado del modo mock está en memoria. Se pierde al reiniciar Nuxt. |
| El navegador no abre `idp.localhost` | Usa Chrome, Edge o Firefox (ADR 0010). |
| `pnpm setup:env` dice ".env already exists" | El archivo ya existe. Bórralo solo si necesitas secretos nuevos. |

## Cómo contribuir

1. Lee [AGENTS.md](AGENTS.md) y [apps/web/AGENTS.md](apps/web/AGENTS.md). Las reglas aplican a personas y a agentes.
2. Para una pantalla de la Ola 1, lee [docs/dashboards/ola1](docs/dashboards/ola1/README.md) en el orden que indica.
3. Crea una rama desde `main`: `<tipo>/<descripción-en-kebab-case>`. Ejemplo: `feat/ola1-p6-filtro-zona`. No cambies `main` de forma directa.
4. Para un endpoint nuevo, agrega su fila de tests (`apps/web/AGENTS.md`, sección 8.1).
5. Usa Conventional Commits en español y abre un pull request con la plantilla. El CI ejecuta lint, typecheck, tests, build y los controles de seguridad.
6. Un pull request necesita el CI en verde y 1 aprobación de otra persona. Se fusiona con squash.
7. Antes de terminar, cumple la "Definición de terminado" de `AGENTS.md` (sección 10). El flujo completo está en la sección 4.1.

ADVERTENCIA: el IdP de `infra/idp` es solo para desarrollo. Acepta cualquier usuario y no valida tokens en el intercambio. No lo uses en otro entorno.

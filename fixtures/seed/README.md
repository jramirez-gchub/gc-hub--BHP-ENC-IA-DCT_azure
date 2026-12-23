# Semilla de desarrollo congelada

> Confidencial. Uso interno bajo el NDA con GC-HUB SpA.
> Todos los valores son SIMULADOS. No representan datos reales del proyecto ENC.

Esta carpeta tiene 1 mes de historial de la faena simulada. El simulador la genera (`apps/simulator/src/history`). Los tests de la aplicación la usan sin levantar el simulador.

- Solo para desarrollo. Los tests de la aplicación cargan esta semilla en memoria. El test de paridad la importa a SQL Server (ADR 0025). La semilla del simulador es el historial de desarrollo y no se retira.
- Solo la usan los tests de la aplicación (`pnpm test`, `docker exec gchub-web-1 pnpm test`). `make dev` no la monta: la aplicación carga la semilla viva que el simulador escribe en el volumen `sim-seed`. Ya no existe un arranque de la aplicación con esta carpeta.
- El formato y los esquemas están en `packages/edge-contract/src/seed/`.
- El modelo estadístico está en `docs/simulador/08_faena_e_historial.md`.

## 1. Datos de la generación

| Dato | Valor |
| --- | --- |
| "Ahora" | `2026-11-10T15:00:00-03:00` (America/Santiago) |
| Ventana | 30 días |
| Semilla | 1 |
| Puntos | P-01 a P-04 operando, P-05 a P-10 sin activar |

## 2. Cómo generar otra vez

PRECAUCIÓN: no edites los archivos a mano. Cambia el generador, `apps/simulator/faena/faena.json` o un escenario, y genera otra vez.

Ejecuta desde la raíz del repositorio:

```sh
node apps/simulator/src/cli.ts history --out fixtures/seed --now 2026-11-10T15:00:00-03:00 --days 30 --seed 1
```

- El comando reemplaza los archivos NDJSON y escribe `manifest.json` al final.
- El comando no borra este README.
- `apps/simulator/src/history/frozen.spec.ts` genera la semilla en memoria y la compara byte a byte con esta carpeta. Si el test falla, genera otra vez la carpeta y revisa el diff.

## 3. Contenido

| Archivo | Contenido |
| --- | --- |
| `manifest.json` | "Ahora", ventana, semilla, puntos y cantidad de líneas de cada archivo. `complete: true`. |
| `inventory.ndjson` | Un `inventory` del contrato por punto (10 líneas). |
| `findings.ndjson` | Hallazgos con su historia en la nube: publicación, cola local, cierre y revisión. Sin recuadros (`boxes: []`). |
| `observations.ndjson` | Observaciones EPP anónimas por zona de monitoreo y hora. |
| `outages.ndjson` | Cortes de enlace, energía, borde y mantención. |
| `telemetry.ndjson` | Telemetría de las últimas 24 h, cada 5 min. |
| `health.ndjson` | Cambios de salud de los últimos 7 días. |
| `incidents.ndjson`, `maintenance.ndjson` | Incidencias y ventanas de mantención. |
| `audit.ndjson` | Auditoría de las acciones de los usuarios de prueba del IdP de desarrollo. |
| `scopes.ndjson` | Alcance inicial de desarrollo: `u-analyst-03` (Especialista HSS 01) ve solo P-01 y P-02. La aplicación nunca lee un alcance desde `audit.ndjson`. |

No hay identificadores de trabajadores. Los revisores y actores son los usuarios de prueba del IdP de desarrollo (`infra/idp/login.html`).

# Datos sintéticos · Dashboards Ola 1

> Confidencial. Uso interno bajo el NDA con GC-HUB SpA.
> Todos los valores son SIMULADOS. No representan datos reales del proyecto ENC.

Estos archivos sirven para construir y probar las pantallas P1 a P9 sin el borde ni la base de datos.
El contrato está en [`docs/dashboards/ola1/04_contrato_api.md`](../../docs/dashboards/ola1/04_contrato_api.md).

## 1. Cómo generar

```sh
node scripts/ola1-fixtures/generate.mjs
```

- El script no tiene dependencias. Usa Node 22 o superior.
- El resultado es determinista (semilla `20270211`). Dos ejecuciones dan los mismos archivos.
- El script borra y vuelve a crear `fixtures/ola1/`, excepto este README.

PRECAUCIÓN: no edites los JSON a mano. Cambia el script y ejecútalo otra vez.

## 2. Escenario simulado

| Dato | Valor |
| --- | --- |
| "Ahora" | 11-feb-2027 14:36 (America/Santiago) = `2027-02-11T17:36:00Z` |
| Ventana | 30 días, desde el 13-ene-2027 |
| Puntos activados | P-01 (12-ene), P-02 (19-ene), P-03 (26-ene), P-04 (2-feb) |
| Puntos sin activar | P-05 (Go/No-Go en evaluación), P-06 a P-10 |
| Estado actual | P-01 y P-02 operando · P-03 en atención (batería baja por polvo en paneles) · P-04 sin enlace desde 14:18 |
| Zonas | 9 zonas: monitoreo, restringidas y de exclusión |
| Hallazgos | ~2 670 en 30 días. Tipos de `event-types.json`. |
| Revisión humana | Hallazgos de los últimos 25 a 70 min quedan pendientes. El resto tiene decisión. |
| Modelo | `epp-v1.2` hasta el 29-ene. `epp-v1.3` desde el 29-ene (ajuste fino). |

Patrones incluidos para probar las pantallas:

- Más incumplimientos en los cambios de turno (07–08 h y 19–20 h).
- La noche tiene menor cumplimiento que el día.
- Más descartes con polvo, contraluz y noche (falsos positivos).
- Z-Acopio Sur (P-03) tiene el menor cumplimiento y mejora desde el 5-feb.
- P-04 queda bajo 95 % de disponibilidad en febrero (falla MPPT del 6-feb y corte actual).
- Eventos publicados fuera de plazo durante los cortes de enlace (cola local).
- Un hallazgo pendiente antiguo, para probar el estado de alerta de IND-10.
- Un reporte diario atrasado (9-feb).

## 3. Contenido

### 3.1 `api/` (respuestas de la API)

Un archivo por endpoint y variante. La lista completa está en `manifest.json → endpoints`.

### 3.2 `dataset/` (colecciones completas)

| Archivo | Contenido |
| --- | --- |
| `meta.json` | "Ahora", ventana, zona horaria y turnos |
| `event-types.json` | Tipos de evento, severidad, regla y video sintético asociado |
| `points.json` | 10 puntos (4 activos) |
| `cameras.json` | 4 cámaras por punto activo |
| `zones.json` | Polígonos en metros desde el punto |
| `findings.json` | Todos los hallazgos, con evidencia, revisión y trazabilidad base |
| `observation-buckets.json` | Observaciones por punto, zona y hora (denominador del cumplimiento) |
| `outages.json` | Cortes de enlace, energía y borde |
| `incidents.json`, `maintenance.json` | Incidentes técnicos y mantenciones |
| `users.json`, `audit.json` | Usuarios ficticios y registro de auditoría |

Los archivos grandes (`findings.json`, `observation-buckets.json`) tienen un objeto por línea. Así un diff es legible.

## 4. Relación con los videos sintéticos

Cada hallazgo tiene `evidence.syntheticSource` con el video y la miniatura de la carpeta `Ola1_Videos_Sinteticos/` del proyecto. En modo mock, el handler de imagen devuelve esa miniatura. Configura la carpeta con `NUXT_OLA1_SYNTHETIC_MEDIA_DIR`. El simulador 3D genera los archivos (`<base>.mp4`, `<base>_miniatura.jpg` y `<base>.json`) con `make media` en `infra/ola1-media` (`docs/simulador/04_mundo_3d.md`, sección 9).

## 5. Usuarios ficticios

| `sub` | Nombre | Rol |
| --- | --- | --- |
| `u-viewer-01` | Ejecutivo BHP 01 | `viewer` |
| `u-viewer-02` | Evaluador BHP 01 | `viewer` |
| `u-analyst-01` | Analista Torre 01 | `analyst` |
| `u-analyst-02` | Analista Torre 02 | `analyst` |
| `u-analyst-03` | Especialista HSS 01 (solo P-01 y P-02) | `analyst` |
| `u-admin-01` | Operación GC-HUB 01 | `admin` |

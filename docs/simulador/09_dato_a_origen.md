# Dato de pantalla y su origen (Fase 10)

> Confidencial. Uso interno bajo el NDA con GC-HUB SpA.
> Todos los valores son SIMULADOS. No representan datos reales del proyecto ENC.

Estado: etapas 10.4 y 10.5 implementadas en `apps/web/layers/tower`. La etapa 10.6 corrigió la extensión del plano de P3, el estilo de los recuadros y el IND-24. Decisión: [ADR 0020](../adr/0020-fuente-unica-de-datos-y-almacen.md). Contrato de la API: [04_contrato_api.md](../dashboards/tower/04_contrato_api.md) §5 y §8.

Este documento dice de dónde sale cada dato de las pantallas P1 a P9. La aplicación tiene 3 clases de dato:

- **Mensaje del contrato**: lo envía el borde por MQTT (`inventory`, `observations`, `finding`, `evidence`, `state`, `health`, `tel`, respuestas de comandos).
- **Archivo de la semilla**: el historial de 1 mes que el simulador escribe (`fixtures/seed` en los tests). Cada archivo tiene la misma forma que su mensaje del contrato.
- **Estado de usuario**: lo crean los usuarios en la aplicación (se guardan en SQL Server y se leen desde la memoria; ADR 0025).

Un **cálculo** combina las 3 clases. Ningún dato sale de un archivo de ejemplo.

## 1. Reglas comunes

| Dato | Origen |
| --- | --- |
| Puntos existentes | `inventory` (mensaje retenido) o `inventory.ndjson`. Un punto sin inventario no existe. |
| Hora "ahora" | Reloj real del servidor. Los tests fijan el `now` de `fixtures/seed/manifest.json`. |
| `dataAsOf` | Cálculo: el `now` de la semilla o la hora del último mensaje en vivo, el más nuevo. |
| Marca "Datos simulados" | Cálculo: `simulated` es `true` con semilla o ingesta en vivo. |
| Alcance por punto | Estado de usuario (P9), si no el último `user_scope_update` de `audit.ndjson`, si no `NUXT_TOWER_DEFAULT_SCOPE`. |
| Estado del punto | Cálculo: activación del `inventory`, mantención abierta de `maintenance.ndjson`, presencia (`state`, Will, latido de 2 períodos), cámaras y salud (`state`, `health`, `health.ndjson`). Sin ingesta en vivo, el estado del final de la semilla. |
| Cortes | `outages.ndjson` más cortes derivados de la presencia (Will o latido vencido abre; el primer estado en línea cierra). |

## 2. P1 · Resumen

| Dato de pantalla | Origen |
| --- | --- |
| IND-01 Hallazgos críticos y tendencia | Cálculo sobre `finding` y `findings.ndjson` publicados en el período. |
| IND-10 Pendientes de revisión | Cálculo: revisión de la semilla o decisión del usuario (estado de usuario). |
| IND-03 Cumplimiento EPP | Cálculo: Σ `compliant` / Σ `observations` de `observations` y `observations.ndjson`, en zonas con `no_helmet` activo del `inventory`. |
| KPI-15 Críticos en ≤ 2 min | Cálculo: `publishedAt − capturedAt` (semilla) o recepción − `capturedAt` (en vivo). |
| KPI-11 Disponibilidad | Cálculo: cortes desde la activación del `inventory`, sin mantenciones aprobadas. |
| KPI-04 Puntos operando | Cálculo: estado del punto. |
| Feed de alertas | `finding` en vivo (SSE `finding.created`) y hallazgos del período. |
| Barras por hora | Cálculo sobre los hallazgos. |
| Mapa de puntos | Posición: cálculo desde `inventory.location` (lat/lon escalados). Estado y última señal: estado del punto. |
| Salud (cámaras, enlace, energía, borde, plataforma) | Cálculo sobre las filas de P4. Sin telemetría del borde: "Sin datos". |

## 3. P2 · Alertas

| Dato de pantalla | Origen |
| --- | --- |
| Lista, filtros y conteos | Cálculo sobre `finding` y `findings.ndjson`. |
| Código `H-…` | Cálculo: orden de captura de la semilla; los hallazgos en vivo continúan la numeración. |
| Zona, posición, grupo, versiones | `finding` (`zoneId`, `location`, `groupSize`, `modelVersion`, `rulesVersion`). Sin ellos (v0.1): zona por defecto del inventario, centro de la zona, cajas de personas, versiones del `state`. |
| Latencia, cola local | Cálculo (ver P1). `queuedLocally` de la semilla o del envío tardío. |
| Revisión, nota, preservación, exportación | `findings.ndjson` (historial) y estado de usuario. |
| Foto, clip y recuadros | Evidencia bajo demanda: respuesta de `evidence.fetch` (tamaño, suma, `frame`, `boxes`) y subida HTTPS. Hallazgo en vivo: descriptor y `evidence` (manifiesto). |
| Estilo de cada recuadro | `boxes[].kind`. `person` (el sujeto y las demás personas del grupo): rojo, con la etiqueta del hallazgo. `vehicle`: línea discontinua, con la etiqueta "Equipo móvil" y su propia entrada en la leyenda. No hay recuadro "con EPP". |
| Trazabilidad | `findings.ndjson` (captura, detección, cola, publicación, cierre, decisión, preservación), mensajes en vivo y estado de usuario. |

## 4. P3 · Vista espacial

| Dato de pantalla | Origen |
| --- | --- |
| Plano (caminos, bermas, bancos, acopios, estructuras) | `inventory.plan.features`. Las que salen de la extensión quedan cortadas por la vista. |
| Extensión del plano | Cálculo: caja de las zonas y las posiciones de las cámaras, con 20 m de margen y 80 m de lado como mínimo. No usa `inventory.plan.extent`: es el terreno completo del mundo (por ejemplo, 300 m × 240 m en P-01) y dejaba el dibujo pequeño en un lienzo vacío. |
| Cobertura de cámaras | `inventory.cameras` (posición, `panDeg`, `hfovDeg`, `rangeM`). El rumbo (0 = norte, horario) se convierte al ángulo del plano. |
| Zonas | Versión publicada de P9 (estado de usuario), que empieza con las zonas del `inventory`. |
| Eventos | `finding.location` y `findings.ndjson`. |
| Mapa de calor | Cálculo: conteo por celda de 10 m de las posiciones informadas por el borde. Una posición estimada no cuenta. |
| Capa de equipos | **Retirada.** Ningún mensaje del contrato trae posiciones de vehículos. |

## 5. P4 · Flota y P5 · Punto

| Dato de pantalla | Origen |
| --- | --- |
| Nombre, frente, activación, ubicación | `inventory`. |
| Estado y motivo | Cálculo (§1). |
| Cámaras en línea | `inventory.cameras` y presencia (`state.cameras`, `health` de cámara). |
| Enlace (tipo, latencia, consumo) | `tel.link`, `tel.linkTxKb` (v0.2). Sin telemetría: "Sin datos". |
| Energía (batería, solar, carga) | `tel` y `telemetry.ndjson`. |
| Autonomía en días | **Sin datos.** El contrato no trae la capacidad de la batería (TBD-05). |
| Borde (temperatura, inferencia, almacenamiento, tiempo activo, versiones) | `tel` (`storageUsedPct`, `uptimeSec` en v0.2), `state` o `inventory` para las versiones. |
| Última señal, cola local | Presencia; `tel.queueLength` o `state.queuedEvents`. |
| Disponibilidad del mes (KPI-11) | Cálculo sobre los cortes. |
| IND-20 Cámaras en línea | Cálculo. |
| IND-24 Imágenes recibidas | Cálculo: snapshots recibidos hoy contra los esperados. Se espera 1 por cámara de los puntos con enlace cada `NUXT_TOWER_EDGE_SNAPSHOT_SECONDS` (30 s), desde el inicio del día local o desde el arranque del programador, el más tardío. Antes del primer período: "Sin datos". El conteo queda en memoria (2 días, hasta 6000 por cámara). |
| IND-25 Almacenamiento | `tel.storageUsedPct` (máximo de los puntos). |
| IND-31 Incidentes abiertos | `incidents.ndjson`, incidentes de `health` en vivo y de usuarios. |
| Mantenciones | `maintenance.ndjson`. |
| Última imagen y snapshots | Comando `snapshot` y subida HTTPS. Sin snapshot: "Sin imagen". |
| Telemetría (gráfico 24 h) | `telemetry.ndjson` (24 h cada 5 min) y luego `tel` (una muestra por minuto). |
| Video en vivo y PTZ | Comandos `live.start`, `live.stop` y `ptz` con el borde en vivo. Presets y rangos de `inventory.cameras[].ptz`. Sin ingesta en vivo: 503. |

## 6. P6 · Cumplimiento

| Dato de pantalla | Origen |
| --- | --- |
| IND-03, IND-09, mapa de calor zona × hora, serie diaria, día y noche | Cálculo sobre los bloques por hora de `observations` y `observations.ndjson`. Un período de 5 min se suma a su hora; el mismo período otra vez reemplaza al anterior. |
| Incumplimientos, tipos, condición, ingresos a zona | Cálculo sobre los hallazgos. |
| Zonas | Catálogo de zonas de los inventarios (también las zonas antiguas, para el historial). |

## 7. P7 · Desempeño

| Indicador | Origen | Estado |
| --- | --- | --- |
| KPI-04 Cobertura de puntos | Cálculo: puntos sin corte abierto al cierre del mes (o ahora) / activados. | Calculado |
| KPI-05 Reportes en plazo | Cálculo sobre los reportes programados de P8. | Calculado |
| KPI-07 Incidentes en SLA | Cálculo: `resolvedAt` ≤ `sla.resolutionDueAt` de `incidents.ndjson` y de los incidentes en vivo. | Calculado |
| KPI-11 Disponibilidad (por punto y agregada) | Cálculo sobre los cortes. | Calculado |
| KPI-12 Precisión operativa | Cálculo: (confirmados + escalados) / decididos, de las decisiones humanas. | Calculado (señal temprana) |
| KPI-15 y latencia (histograma, mediana, p95) | Cálculo sobre los críticos del mes. | Calculado |
| KPI-17 Evidencia válida | Cálculo: `evidenceComplete` de la semilla y evidencia completa en vivo. | Calculado |
| KPI-01 Entregables | Registro de entregables aceptados por BHP (ACE-01). | **Sin datos** |
| KPI-02 Hitos | Plan de hitos de la fase (SAT, UAT, FWP, Exit Plan). | **Sin datos** |
| KPI-03 Controles de privacidad | Auditoría de los controles de privacidad (PRI-05, ACE-06). | **Sin datos** |
| KPI-06 RTO y RPO | Registros de recuperación ante desastres (ARQ-20). | **Sin datos** |
| KPI-10 Disponibilidad de plataforma | Monitoreo de la nube en producción (ARQ-11). | **Sin datos** |
| KPI-13 Detección de casco y chaleco | Campaña de validación con muestra etiquetada por BHP (TBD-17). | **Sin datos** |
| KPI-16 Dashboards y edad del dato | Monitoreo de la plataforma (VIS-07). | **Sin datos** |
| KPI-14 EPP pequeño | Fórmula por definir (TBD-01). | Meta por definir |
| Campañas de validación IA | Campañas de BHP. | **Sin datos** (lista vacía con el motivo) |

Un indicador "Sin datos" devuelve `value: null`, `status: 'no_data'` y `noDataReason`. La interfaz muestra "Sin datos" y el motivo. Decisión del usuario del 13-nov-2026: no se inventan números.

## 8. P8 · Reportes

| Dato de pantalla | Origen |
| --- | --- |
| Lista de reportes | Cálculo: un reporte por período (diario, semanal, mensual) de la ventana del historial. Id desde la fecha (`RPT-D-2026-11-09`). |
| Generado, plazo, entrega | Cálculo desde la programación vigente al inicio del período (un cambio aplica desde el próximo ciclo): `dueAt` = hora programada; `generatedAt` = `dueAt` cuando ya pasó; si no, `pending`. La aplicación es el generador y no tiene un trabajo que pueda fallar. Por eso un reporte programado nunca queda `late` y KPI-05 da 100 % con el mundo simulado. Es un límite de los datos simulados, no un cálculo: no se inventan atrasos. |
| Resumen y secciones | Cálculo sobre los hallazgos, observaciones, cortes e incidentes del período (`reportContent()`). |
| Archivos PDF y XLSX | El mismo cálculo que la vista previa (`reportContent()`), en cada descarga (ADR 0022). |
| Programación | Estado de usuario, con valores por defecto en código (`DEFAULT_REPORT_SCHEDULES`). |
| Reportes a pedido | Estado de usuario. El período es el período en curso de su tipo hasta la hora del pedido. |

## 9. P9 · Configuración

| Dato de pantalla | Origen |
| --- | --- |
| Zonas (versión inicial) | `inventory.zones`, con su `zonesVersion` (mínimo 1). |
| Borradores, versiones, entrega | Estado de usuario. Entrega por `cfg/zones` y confirmación por `cfg/ack`. |
| Reglas de eventos | Catálogo en código (`shared/tower-catalog.ts`) y cambios del estado de usuario. |
| Modelos y versiones | Versiones de `inventory`, `state` y de los hallazgos (primera y última vez vistas). Aprobación de BHP: **Sin datos**. |
| Usuarios | Actores de `audit.ndjson` y revisores de `findings.ndjson`, más cada usuario con sesión. Roles: sesión del IdP o rol del historial. |
| Alcances | Estado de usuario y último cambio de alcance de `audit.ndjson`. |
| Auditoría | `audit.ndjson` más la auditoría de la sesión del servidor. |

## 10. Lo que el contrato todavía no trae

- Posiciones de equipos móviles (capa de equipos de P3).
- Capacidad de la batería para la autonomía en días (TBD-05).
- Convención del rumbo de `inventory.cameras[].panDeg`: la aplicación supone la del simulador (0 = norte, sentido horario). El contrato debe declararla.

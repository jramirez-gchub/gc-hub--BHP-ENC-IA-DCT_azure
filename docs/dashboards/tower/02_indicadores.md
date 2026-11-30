# 02. Catálogo de indicadores

> Confidencial. Uso interno bajo el NDA con GC-HUB SpA.

Este archivo lista los 44 indicadores de los dashboards de la Torre de Control HSS.

- Los ID `KPI-NN` vienen del SoW (ver `docs/requerimientos/ola1/07_kpi_y_aceptacion.md`).
- Los ID `IND-NN` son propuestas de este diseño. BHP puede aceptarlos o cambiarlos.
- Los indicadores operativos sirven para actuar durante el turno.
- Los KPI contractuales sirven para que BHP evalúe el servicio. BHP evalúa los KPI, no GC-HUB (SoW §6.3).

Reglas de cálculo comunes:

1. Calcula los porcentajes con 1 decimal. Muestra la coma decimal en la interfaz (`93,6 %`).
2. Usa la hora de captura del borde para asignar un hallazgo a una hora, un turno o un día.
3. Usa la zona horaria `America/Santiago`. La API entrega fechas ISO 8601 en UTC.
4. Excluye de la disponibilidad las ventanas de mantención aprobadas (`excludedFromAvailability: true`).
5. Agrega por punto, zona, turno, hora, tipo y condición. No agregues por persona (PRI-05).
6. Si una celda tiene menos de 20 observaciones, marca `lowSample: true` y no muestres el porcentaje.

## Hallazgos HSS (operativos)

Sirven para actuar durante el turno.

| ID | Indicador | Definición o fórmula | Meta | Frecuencia | Pantalla | Requerimientos |
| --- | --- | --- | --- | --- | --- | --- |
| `IND-01` | Hallazgos críticos | Conteo de hallazgos de la lista de críticos publicados en el período. | Sin meta (vigilar tendencia) | Inmediato | P1 P2 P6 | `DET-10` `PUB-01` |
| `IND-02` | Hallazgos no críticos | Conteo de hallazgos no críticos. Van al reporte diario. | Sin meta | ≤ 30 min | P2 P8 | `PUB-03` |
| `IND-03` | Cumplimiento EPP | Observaciones con casco y chaleco / observaciones totales × 100. | BHP define (ref. 95 %) | ≤ 30 min | P1 P6 | `DET-01` `DET-02` |
| `IND-04` | Incumplimientos EPP por tipo | Conteo por tipo: sin casco, sin chaleco, ambos, EPP pequeño. | Sin meta | ≤ 30 min | P6 | `DET-02` `DET-03` |
| `IND-05` | Ingresos a zona restringida | Conteo de ingresos de personas o vehículos a un polígono restringido. | Sin meta | Inmediato | P3 P6 | `DET-04` `DET-06` |
| `IND-06` | Interacción persona-equipo móvil | Conteo de eventos con distancia menor que el umbral (propuesta: 12 m). | Por definir | Inmediato | P3 P6 | `DET-07` `TBD-03` |
| `IND-07` | Conductas inseguras | Conteo de uso de celular en zona prohibida y otras conductas acordadas. | Por definir | Inmediato | P6 | `DET-08` `TBD-03` |
| `IND-08` | Tendencia por zona, turno y hora | IND-03 a IND-07 agregados por zona, turno (día/noche) y hora. | Sin meta | ≤ 30 min | P6 P3 | `DET-14` `DET-12` |
| `IND-09` | Observaciones | Conteo no nominativo de personas detectadas. Es el denominador de IND-03. | Sin meta | ≤ 30 min | P6 | `DET-11` |
| `IND-10` | Hallazgos pendientes de revisión | Hallazgos sin decisión humana y edad del más antiguo. | Propuesta: 0 críticos con más de 30 min | Inmediato | P1 P2 | `PUB-08` `IA-13` |
| `IND-11` | Tiempo a la decisión humana | Mediana de minutos entre publicación y decisión. | Propuesta: ≤ 15 min | Diario | P2 P7 | `PUB-08` |

## Calidad de la detección

Sirven para ajustar modelos y reglas.

| ID | Indicador | Definición o fórmula | Meta | Frecuencia | Pantalla | Requerimientos |
| --- | --- | --- | --- | --- | --- | --- |
| `KPI-12` | Precisión de alertas | Alertas correctas / emitidas × 100. Medida oficial: campaña con muestra etiquetada. | ≥ 90 % (piso) | Por campaña | P7 | `IA-07` `IA-08` `TBD-17` |
| `IND-12` | Precisión operativa | Confirmadas / (confirmadas + descartadas) × 100, según revisión humana. Es una señal temprana. | Referencia 90 % | Diario | P6 P7 | `PUB-08` `KPI-12` |
| `KPI-13` | Detección de casco y chaleco | Incumplimientos detectados / reales × 100. | ≥ 85 % ± 3 (piso) | Por campaña | P7 | `DET-02` `IA-08` `TBD-17` |
| `KPI-14` | Detección de EPP pequeño | Por definir. | Por definir | Por campaña | P7 | `DET-03` `TBD-01` |
| `IND-13` | Descartes por condición | Descartados / hallazgos por condición: sol, contraluz, polvo, noche. | Sin meta | Semanal | P6 | `DET-16` `DET-12` |
| `IND-14` | Versión de modelo y reglas activas | Versión vigente por punto y fecha de cambio. | — | Por cambio | P5 P9 | `IA-11` `ARQ-14` |

## Publicación y evidencia

Miden el plazo y la calidad de lo que llega a la Torre de Control.

| ID | Indicador | Definición o fórmula | Meta | Frecuencia | Pantalla | Requerimientos |
| --- | --- | --- | --- | --- | --- | --- |
| `KPI-15` | Críticos publicados en plazo | Eventos publicados en 0 a 2 min desde la captura / total × 100. | ≥ 95 % | Mensual (y en vivo) | P1 P7 | `PUB-01` `TBD-10` |
| `IND-15` | Latencia de publicación | Mediana y p95 de segundos entre captura y publicación. | p95 ≤ 120 s | Diario | P7 | `PUB-01` `PUB-06` |
| `KPI-17` | Evidencia válida y trazable | Evidencias completas y trazables / generadas × 100. | ≥ 95 % | Mensual | P7 | `PUB-04` `PUB-09` `DAT-03` |
| `IND-16` | Eventos en cola local | Eventos detectados en el borde y no publicados por falta de enlace. | 0 en régimen normal | Cada 60 s | P4 P5 | `DET-13` `HW-43` |

## Salud de puntos y plataforma

Sirven para operar y mantener el servicio.

| ID | Indicador | Definición o fórmula | Meta | Frecuencia | Pantalla | Requerimientos |
| --- | --- | --- | --- | --- | --- | --- |
| `KPI-04` | Cobertura de puntos | Puntos operativos / comprometidos × 100. | 100 % | Por fase | P1 P4 P7 | `ALC-02` `ALC-03` |
| `KPI-11` | Disponibilidad de puntos | Horas operativas / comprometidas × 100, por punto y agregada. | ≥ 95 % por punto · ≥ 97 % agregada | Mensual | P1 P4 P7 | `OPS-02` |
| `KPI-10` | Disponibilidad de plataforma | Tiempo disponible / comprometido × 100, sin mantenciones planificadas. | ≥ 95 % | Mensual | P7 | `ARQ-11` |
| `KPI-16` | Dashboards | Disponibilidad y edad máxima del dato. | ≥ 95 % · refresco 30 min | Mensual | Todas · P7 | `VIS-07` |
| `IND-20` | Cámaras en línea | Cámaras con video / cámaras instaladas (4 por punto). | 4 de 4 por punto | Cada 60 s | P1 P4 P5 | `HW-01` `VIS-12` |
| `IND-21` | Estado del enlace | Enlace activo (satelital o celular), latencia y tiempo sin enlace. | Por definir | Cada 60 s | P4 P5 | `HW-40` `HW-42` `HW-43` |
| `IND-22` | Energía y autonomía | Carga de batería, generación solar y autonomía estimada en días. | Autonomía declarada (TBD-05) | Cada 60 s | P4 P5 | `HW-30` `HW-31` |
| `IND-23` | Cómputo de borde | Cuadros por segundo de inferencia, temperatura y carga. | Por definir (TBD-11) | Cada 60 s | P5 | `HW-20` `HW-23` |
| `IND-24` | Imágenes recibidas | Snapshots recibidos / esperados × 100. | ≥ 98 % (propuesta) | Diario | P4 | `DAT-07` `DAT-08` |
| `IND-25` | Almacenamiento | Uso del volumen de 60 días de video e imágenes. | < 80 % | Diario | P4 | `DAT-04` `DIF-02` |

## Servicio y cumplimiento contractual

BHP los usa para evaluar el servicio.

| ID | Indicador | Definición o fórmula | Meta | Frecuencia | Pantalla | Requerimientos |
| --- | --- | --- | --- | --- | --- | --- |
| `KPI-01` | Entregables aceptados | Aceptados / comprometidos × 100. | 100 % en plazo | Por fase y mensual | P7 | `ACE-01` |
| `KPI-02` | Hitos de fase | Hitos cumplidos en fecha / planificados × 100 (SAT, UAT, FWP, Exit Plan). | 100 % | Por hito | P7 | `ACE-08` `ACE-09` |
| `KPI-05` | Reportes en plazo | Reportes en plazo / comprometidos × 100. | ≥ 95 % | Semanal y mensual | P7 P8 | `VIS-09` |
| `KPI-06` | Recuperación ante incidentes | Tiempo real vs RTO; datos perdidos vs RPO. | RTO 48 h · RPO 24 h | Por incidente | P7 | `ARQ-20` |
| `KPI-07` | Incidentes en SLA | Incidentes resueltos en SLA / total × 100. | ≥ 95 % | Mensual | P4 P7 | `OPS-04` `TBD-18` |
| `IND-31` | Incidentes abiertos | Incidentes técnicos abiertos y tiempo restante de SLA. | — | Inmediato | P4 | `OPS-11` `OPS-14` |
| `IND-32` | Mantenimiento preventivo | Tareas ejecutadas / planificadas × 100. | 100 % (propuesta) | Mensual | P4 | `OPS-08` `OPS-09` |

## Privacidad y gobierno de datos

Demuestran el uso correcto de la información.

| ID | Indicador | Definición o fórmula | Meta | Frecuencia | Pantalla | Requerimientos |
| --- | --- | --- | --- | --- | --- | --- |
| `KPI-03` | Controles de monitoreo visual | Controles conformes / requeridos × 100 (privacidad, anonimización, uso no disciplinario). | 100 % | Mensual y auditoría | P7 | `PRI-05` `ACE-06` |
| `IND-40` | Imágenes anonimizadas en origen | Imágenes anonimizadas en el borde / imágenes publicadas × 100. | 100 % | Diario | P7 P9 | `PRI-01` `PRI-03` `TBD-04` |
| `IND-41` | Accesos y exportaciones | Conteo de vistas de evidencia, descargas, exportaciones y sesiones PTZ, por usuario. | 100 % registrado | Diario | P9 | `DAT-11` `SEG-04` |
| `IND-42` | Evidencia preservada | Evidencias con retención extendida y su motivo. | — | Por evento | P9 | `DAT-05` `DAT-06` |
| `IND-43` | Cambios de configuración | Versiones publicadas de zonas, reglas y modelos. | 100 % con motivo | Por cambio | P9 | `ARQ-14` `IA-11` |

# Faena simulada e historial de 1 mes (Fase 10)

> Confidencial. Uso interno bajo el NDA con GC-HUB SpA.
> Todos los valores son SIMULADOS. No representan datos reales del proyecto ENC.

Estado: etapa 10.3, primer paso (manifiesto de la faena y generador del historial). Plan: [07_plan_fase10_fuente_unica.md](07_plan_fase10_fuente_unica.md). Decisión: [ADR 0020](../adr/0020-fuente-unica-de-datos-y-almacen.md).

Este documento describe 2 piezas del simulador:

- **Manifiesto de la faena** (`apps/simulator/faena/faena.json`, código en `src/faena/`): los 10 puntos, su mundo en vivo y su `inventory` del contrato.
- **Generador del historial** (`src/history/`): 1 mes de datos con semilla fija. Escribe la semilla de desarrollo que la aplicación carga al arrancar.

## 1. Los 10 puntos

| Punto | Nombre | Frente | Estado | Activación | Mundo en vivo |
| --- | --- | --- | --- | --- | --- |
| P-01 | Frente Norte · Plataforma 1 | Plataforma 1 | Operando | Hace 32 días | `p01-frente-carguio.json` (carguío) |
| P-02 | Camino de acarreo km 2 | Camino de acarreo | Operando | Hace 24 días | `p02-camino-acarreo.json` (camino con bermas y cruce peatonal) |
| P-03 | Acopio Sur | Acopio Sur | Operando | Hace 17 días | `p03-acopio-sur.json` (acopios, cargador frontal y botadero) |
| P-04 | Excavación Plataforma 3 | Plataforma 3 | Operando | Hace 10 días | `p04-plataforma-3.json` (movimiento de tierra con bulldozer y motoniveladora) |
| P-05 | Frente Oeste · Plataforma 2 | Plataforma 2 | Sin activar | — | — (Go/No-Go de BHP en evaluación) |
| P-06 | Botadero Norte | Botadero Norte | Sin activar | — | — |
| P-07 | Chancado primario | Chancado | Sin activar | — | — |
| P-08 | Camino de servicio km 1 | Camino de servicio | Sin activar | — | — |
| P-09 | Taller de equipos | Taller | Sin activar | — | — |
| P-10 | Acceso principal | Acceso | Sin activar | — | — |

- La activación es a las 09:00, hora local, `activatedDaysAgo` días de calendario antes de "ahora". Las fechas siguen a "ahora".
- Los nombres, frentes y coordenadas de P-01 a P-04 son los de los archivos de ejemplo anteriores (`scripts/ola1-fixtures/generate.mjs`). Los de P-05 a P-10 son nuevos.
- Un punto sin activar publica solo su `inventory`: sin cámaras, sin zonas y con `activatedAt: null`.
- Cada punto operando tiene 4 cámaras: `pNN-ptz1`, `pNN-ptz2`, `pNN-ptz3` y `pNN-top` (en el contrato: `P-NN-PTZ-1` a `P-NN-TOP`).
- Los 3 mundos nuevos tienen de 9 a 10 personas con EPP completo y no tienen línea de tiempo. En 5 min simulados producen 0 hallazgos (`scenarios.spec.ts`).

## 2. Zonas

Una zona del escenario tiene 2 tipos:

- `kind`: lo que usa el detector del simulador. `exclusion` crea un ingreso a zona restringida. `no_phone` cambia el uso de celular a uso en zona prohibida. `transit` y `monitoring` no crean hallazgos.
- `contract.kind`: lo que publica el `inventory`: `monitoring`, `restricted`, `exclusion` u `operational_limit`.

Cada zona tiene un `contractId` propio. El esquema rechaza 2 zonas con el mismo id en un escenario. Una zona de monitoreo EPP es una zona con `no_helmet` o `no_vest` activo. Solo en ellas se cuentan las observaciones.

| Punto | Id | Nombre | Tipo (contrato) | Tipo (detector) | Cámaras | Tipos de evento activos | Tráfico / incumplimiento base, o tasa |
| --- | --- | --- | --- | --- | --- | --- | --- |
| P-01 | `Z-P01-EXE` | Z-Exclusión excavadora | `exclusion` | `exclusion` | PTZ-1, PTZ-2, TOP | `restricted_zone_entry`, `person_vehicle_proximity` | tasa × 1 |
| P-01 | `Z-P01-CRU` | Z-Cruce vía de acarreo | `restricted` | `no_phone` | PTZ-1, PTZ-3, TOP | `phone_in_prohibited_zone`, `person_vehicle_proximity` | tasa × 0,8 |
| P-01 | `Z-P01-PAS` | Z-Pasillo peatonal | `monitoring` | `transit` | PTZ-1, PTZ-3 | `no_helmet`, `no_vest`, `phone_use`, `person_vehicle_proximity` | 0,35 / 4,5 % |
| P-01 | `Z-P01-ACC` | Z-Acceso | `monitoring` | `monitoring` | PTZ-3, PTZ-1 | `no_helmet`, `no_vest`, `phone_use` | 1,1 / 4,0 % |
| P-01 | `Z-P01-EXC` | Z-Frente de excavación | `monitoring` | `monitoring` | PTZ-1, PTZ-2 | `no_helmet`, `no_vest`, `phone_use`, `person_vehicle_proximity` | 1 / 7,5 % |
| P-02 | `Z-P02-CAM` | Z-Camino acarreo | `restricted` | `exclusion` | PTZ-1, PTZ-2, TOP | `restricted_zone_entry`, `person_vehicle_proximity` | tasa × 1 |
| P-02 | `Z-P02-CRU` | Z-Cruce peatonal | `restricted` | `no_phone` | PTZ-1, PTZ-3, TOP | `phone_in_prohibited_zone`, `person_vehicle_proximity` | tasa × 1 |
| P-02 | `Z-P02-BER` | Z-Berma y señalero | `monitoring` | `monitoring` | PTZ-2, PTZ-3 | `no_helmet`, `no_vest`, `phone_use` | 0,9 / 5,0 % |
| P-03 | `Z-P03-ACO` | Z-Acopio Sur | `monitoring` | `monitoring` | PTZ-1, PTZ-3 | `no_helmet`, `no_vest`, `phone_use` | 1 / 11,5 % |
| P-03 | `Z-P03-CAR` | Z-Carguío | `exclusion` | `exclusion` | PTZ-1, PTZ-2, TOP | `restricted_zone_entry`, `person_vehicle_proximity` | tasa × 1 |
| P-03 | `Z-P03-BOT` | Z-Borde de botadero | `operational_limit` | `exclusion` | PTZ-3, TOP | `restricted_zone_entry` | tasa × 0,4 |
| P-04 | `Z-P04-PLT` | Z-Plataforma 3 | `monitoring` | `monitoring` | PTZ-1, PTZ-3 | `no_helmet`, `no_vest`, `phone_use` | 1 / 7,0 % |
| P-04 | `Z-P04-EQP` | Z-Área de equipos | `exclusion` | `exclusion` | PTZ-1, PTZ-2, TOP | `restricted_zone_entry`, `person_vehicle_proximity` | tasa × 1 |
| P-04 | `Z-P04-TAL` | Z-Borde de talud | `restricted` | `exclusion` | PTZ-2, TOP | `restricted_zone_entry` | tasa × 1 |

Cambios de id respecto de los archivos de ejemplo anteriores:

- Antes, 2 zonas de P-01 (cruce y pasillo) compartían `Z-P01-ACC`. Ahora el cruce es `Z-P01-CRU`, el pasillo es `Z-P01-PAS` y `Z-P01-ACC` es una zona nueva de acceso e instalaciones.
- `Z-P04-PL3` pasa a `Z-P04-PLT`. El contrato acepta solo letras después del punto (`^Z-P\d{2}-[A-Z]{2,4}$`).
- `Z-P01-CRU`, `Z-P01-PAS`, `Z-P02-CRU`, `Z-P03-BOT` y `Z-P04-EQP` son nuevas.

## 3. Modelo estadístico

El generador no avanza el mundo. Usa el modelo del script anterior (`scripts/ola1-fixtures/generate.mjs`) con los factores de `faena.json`. Las constantes están en `src/history/model.ts`.

| Dato | Valor | Fuente |
| --- | --- | --- |
| Turnos | Día de 08 a 20 h, noche de 20 a 08 h (America/Santiago, con cambio de horario) | Script anterior |
| Actividad por hora | 1 de día, 0,6 a las 13 h, 0,55 de 20 a 23 h, 0,3 de noche. Domingo × 0,7 | Script anterior |
| Condición de imagen | Noche de 20 a 07 h. Contraluz desde las 18 h (55 %). Polvo 35 % de 13 a 18 h y 8 % en otra hora, × factor de polvo del punto (máximo 80 %). Una condición por punto y hora | Script anterior |
| Observaciones EPP por zona y hora | Poisson con media 18 × tráfico del punto × tráfico de la zona × actividad × fracción de la hora con el borde encendido | Script anterior |
| Incumplimiento EPP | Base de la zona + 5,5 % en las horas 07, 08, 19 y 20 + 3 % de noche + 1 % con polvo + ruido normal (σ 0,8 %). Límite de 0,5 % a 40 %. Sin casco 55 %, sin chaleco 45 % | Script anterior |
| Mejora de P-03 | − 2 % de incumplimiento desde hace 6 días (charla de seguridad) | Script anterior (`complianceStep`) |
| Hallazgos EPP | Uno por cada observación sin casco o sin chaleco | Script anterior |
| Otros tipos, por zona y hora | Uso de celular 0,1. Ingreso a zona 0,07 (0,05 en exclusión). Proximidad 0,035. Celular en zona prohibida 0,012. × actividad × tasa de la zona | Script anterior |
| Verdaderos positivos | 95 % normal, 90 % contraluz, 87 % noche, 83 % polvo. Un falso positivo se descarta | Script anterior |
| Confianza | Verdadero: mínimo del tipo + 0,02 a 0,98. Falso: mínimo a mínimo + 0,12. Mínimos 0,8 (EPP), 0,75 (celular), 0,7 (zona y proximidad) | Catálogo de reglas de la aplicación |
| Grupo | 1 persona; 2 personas en 6 %; 3 personas en 1 % | Script anterior (más el 1 %) |
| Latencia de publicación | Log-normal, mediana 41 s, σ 0,55, mínimo 9 s. A tiempo: 120 s o menos | Script anterior |
| Corte de enlace | El hallazgo queda en la cola local (`queuedLocally: true`) y se publica 5 a 60 s después del fin del corte | Script anterior |
| Corte de energía, borde o mantención | Sin observaciones ni hallazgos. `dataGap: true` | Script anterior |
| Revisión | Retardo log-normal, mediana 9 min. Críticos: 97 % revisados (100 % después de 4 h). No críticos: 80 %. Pendientes los publicados hace menos de 25 a 70 min | Script anterior |
| Decisión | Falso positivo: descartado (80 % `false_positive`). Ingreso, proximidad o celular en zona prohibida: 35 % escalado. Escalado: 30 % preservado por el administrador | Script anterior |
| Modelo | `epp-v1.2` y `r-05` hasta hace 14 días; después `epp-v1.3` y `r-07` | Script anterior (`previousVersions`) |
| Telemetría | 24 h cada 5 min. Solar `sin(π (h − 7) / 13,5)` × 1150 W × factor del panel. Batería de 5280 Wh, consumo 149 W ± 6 W, límite inferior 3 % | Script anterior |
| Salud | 7 días: cortes, incidentes de cámara y batería baja de "ahora" | Nuevo |

El estado de "ahora" (como en los archivos anteriores):

- P-04 tiene un corte de enlace en curso desde hace 18 min. Tiene 2 a 3 hallazgos en cola (`publishedAt: null`) y una incidencia abierta.
- P-03 tiene la batería bajo 25 % (paneles con polvo) y una incidencia asignada.
- Los hallazgos de los últimos minutos quedan pendientes de revisión.

## 4. Archivos de la semilla

El esquema de cada archivo está en `packages/edge-contract/src/seed/`. El generador valida cada línea con `seedLine` y escribe `manifest.json` al final, con `complete: true`.

| Archivo | Contenido | Volumen (semilla congelada) |
| --- | --- | --- |
| `inventory.ndjson` | Un `inventory` por punto | 10 líneas |
| `findings.ndjson` | Hallazgos con publicación, cola, cierre, revisión y preservación. `boxes: []` | 2875 líneas, 2,3 MiB |
| `observations.ndjson` | Observaciones por zona de monitoreo y hora | 3401 líneas |
| `outages.ndjson` | Cortes de enlace, energía, borde y mantención | 11 líneas |
| `telemetry.ndjson` | 24 h cada 5 min por punto operando | 1149 líneas |
| `health.ndjson` | Cambios de salud de 7 días | 16 líneas |
| `incidents.ndjson` | Una incidencia por corte y por cámara sin video, la batería baja y una creada por un usuario | 10 líneas |
| `maintenance.ndjson` | Una mantención pasada y una programada por punto operando | 8 líneas |
| `audit.ndjson` | Decisiones de revisión, preservaciones, exportaciones, video en vivo, PTZ, zonas y alcance | 2937 líneas |

Reglas:

- Los recuadros quedan vacíos (`boxes: []`) y `evidence` no tiene archivos. La foto, el clip y los recuadros salen del episodio que el borde dibuja bajo demanda (etapa 10.3, `evidence.fetch`).
- Los revisores y actores son los usuarios de prueba del IdP de desarrollo: `admin` (Ana Admin), `analista` (Andrés Analista), `lector` (Laura Lectora) y `u-analyst-03` (Especialista HSS 01, solo P-01 y P-02).
- Un período de observación dentro de un corte de enlace en curso no está en la semilla: la nube aún no lo recibe.
- `detectedAt` es la hora de detección en el borde (0,4 a 1,8 s después de la captura).

## 5. Recetas de evidencia

El generador crea una receta por hallazgo: punto, escenario, cámara, zona, tipo, condición, hora local, posición, tamaño del grupo y una semilla propia. La receta es para el simulador. No está en la semilla y no va a la nube.

- En memoria: `history.recipes` (mismo orden que `history.findings`).
- En archivo: opción `--recipes <archivo>`. El archivo debe quedar fuera de la carpeta de la semilla. El comando rechaza otra ruta.

## 6. Cómo generar

Semilla con fecha actual:

```sh
node apps/simulator/src/cli.ts history --out <carpeta> --recipes <otra-carpeta>/recipes.ndjson
```

Semilla congelada de los tests de la aplicación (`fixtures/seed`):

```sh
node apps/simulator/src/cli.ts history --out fixtures/seed --now 2026-11-10T15:00:00-03:00 --days 30 --seed 1
```

- La misma semilla, el mismo "ahora" y los mismos archivos de la faena dan el mismo resultado, byte a byte.
- `src/history/frozen.spec.ts` compara `fixtures/seed` con el generador. Si cambias el generador, `faena.json` o un escenario de la faena, genera otra vez la carpeta.
- La generación completa tarda menos de 0,5 s (límite del test: 5 s).

## 7. Lo que no se simula

- El historial es estadístico. No avanza el mundo durante 30 días. Un hallazgo del historial no tiene una persona del mundo detrás.
- La evidencia del historial no existe hasta que alguien la pide. El episodio muestra la situación del hallazgo, no una grabación del momento exacto.
- No hay datos de equipos (flota de vehículos) en el historial.
- Los indicadores de gestión (hitos, RTO y RPO, campañas de validación de la IA) no tienen fuente.
- Los cortes se ubican al azar en la ventana. Las últimas 26 h tienen solo el estado de "ahora" descrito en la sección 3.

# Faena simulada e historial de 1 mes (Fase 10)

> Confidencial. Uso interno bajo el NDA con GC-HUB SpA.
> Todos los valores son SIMULADOS. No representan datos reales del proyecto ENC.

Estado: Fase 10 ejecutada (etapas 10.1 a 10.6). Plan: [07_plan_fase10_fuente_unica.md](07_plan_fase10_fuente_unica.md). Decisión: [ADR 0020](../adr/0020-fuente-unica-de-datos-y-almacen.md).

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
- Los nombres y frentes de P-01 a P-04 son los de los archivos de ejemplo anteriores (el script `scripts/tower-fixtures/generate.mjs` se eliminó en la etapa 10.6).
- Las coordenadas de los 10 puntos son ficticias: un punto en el océano Pacífico (−30,0000; −100,0000) y desplazamientos pequeños entre puntos. No uses coordenadas de una faena real en este archivo.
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

El generador no avanza el mundo. Usa el modelo del script anterior (eliminado en la etapa 10.6) con los factores de `faena.json`. Las constantes están en `src/history/model.ts`.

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
| `scopes.ndjson` (opcional) | Alcance inicial de los usuarios de prueba con alcance parcial | 1 línea: `u-analyst-03` con `["P-01","P-02"]` |

Reglas:

- Los recuadros quedan vacíos (`boxes: []`) y `evidence` no tiene archivos. La foto, el clip y los recuadros salen del episodio que el borde dibuja bajo demanda (etapa 10.3, `evidence.fetch`).
- Los revisores y actores son los usuarios de prueba del IdP de desarrollo: `admin` (Ana Admin), `analista` (Andrés Analista), `lector` (Laura Lectora) y `u-analyst-03` (Especialista HSS 01, solo P-01 y P-02).
- El alcance de `u-analyst-03` está en `scopes.ndjson` (`seedScopes()` de `src/history/users.ts`). Los usuarios con todos los puntos no tienen línea. La línea `user_scope_update` de `audit.ndjson` es solo historial: la aplicación nunca lee un alcance desde la auditoría (revisión de seguridad de la Fase 10).
- La aplicación aplica `scopes.ndjson` solo como alcance inicial de desarrollo: comprueba los puntos con el inventario, nunca amplía el alcance por defecto (`NUXT_TOWER_DEFAULT_SCOPE`) y un alcance fijado por un administrador en P9 gana (`docs/dashboards/tower/04_contrato_api.md` §5.2).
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

## 8. Episodios de evidencia

Un hallazgo del historial no tiene imagen. Cuando alguien lo abre, el borde dibuja su "episodio" con `renderEvidence` (`apps/simulator/src/episodes/`). El episodio es el mundo del punto de la receta, visto desde la cámara de la receta.

- **Puesta en escena** (`stage.ts`): copia en memoria el escenario del punto y avanza el mundo de 5 a 40 s (derivado de la semilla). Una persona del escenario es el sujeto. Camina a 0,6 m/s en un tramo de 4 m alrededor de `location` y mantiene la condición durante los 6 s:

| Tipo | Condición del sujeto |
| --- | --- |
| `no_helmet`, `no_vest` | Sin casco o sin chaleco |
| `phone_use` | Celular en la mano, fuera de una zona de celular prohibido |
| `phone_in_prohibited_zone` | Celular en la mano, dentro de una zona de celular prohibido |
| `restricted_zone_entry` | Dentro del polígono de la zona de exclusión de la receta |
| `person_vehicle_proximity` | A menos de 12 m de un vehículo del escenario que pasa por el lugar a 1,6 a 2,8 m/s |

- **Grupo:** si `groupSize` es mayor que 1, las demás personas se ponen junto al sujeto con la misma condición.
- **Los demás:** el resto de las personas cumple las reglas. Si una persona incumple en algún cuadro del clip, la puesta en escena la retira.
- **Ambiente:** `normal` es día, `backlight` es atardecer, `night` es noche (con una torre de luz junto al sujeto) y `dust` es polvo con visibilidad de 150 a 500 m. La hora del OSD es la hora de captura de la receta.
- **Visibilidad:** el sujeto debe tener al menos 900 px visibles y una caja de 36 px de alto a 1280 × 720, sin corte en el borde ni oclusión. La puesta en escena busca más: 2200 px y 90 px de alto. Si no se logra, aplica en orden: (a) la cámara apunta y hace zoom (las 4 cámaras de un punto tienen límites PTZ), (b) el sujeto se acerca a la cámara dentro de la zona, (c) otra cámara de la zona, (d) la cámara TOP con zoom y (e) otro lugar de la zona. La imagen muestra la cámara real en el OSD. Nunca falla por visibilidad: si nada funciona, queda el mejor intento.
- **Miniatura:** JPEG del cuadro del segundo 2. **Clip:** MP4 de 6 s a 15 cuadros por segundo, H.264 Constrained Baseline. Los recuadros del clip son los de la miniatura.
- **Caché:** `<cacheDir>/<punto>/<uuid>.<jpg|mp4>` y un `.json` con hash, tamaño y recuadros. Límite de 1 GiB con expulsión del menos usado. Una llamada repetida lee la caché. Dos llamadas a la vez dibujan una sola vez.
- **Clave de dibujo:** el `.json` guarda también una clave: SHA-256 de la receta, del tamaño del cuadro, de la faena y de `RENDER_REVISION` (`src/episodes/render.ts`). La caché entrega un archivo solo con la misma clave. Motivo: el UUID de un hallazgo del historial no cambia entre semillas (`deterministicUuid(seed, punto, índice)`), pero una semilla nueva le da otro episodio, y la caché vive en el volumen `sim-data`. Sin la clave, la caché entregaba la foto, el clip y los recuadros del episodio de una semilla anterior. Un `.json` sin clave cuenta como ausente. Si un cambio del renderizador cambia los píxeles o los recuadros, sube `RENDER_REVISION`.
- **Orden de la respuesta y la subida:** el borde publica primero la respuesta de `evidence.fetch` (con hash y tamaño) y después empieza la subida (`afterResponse` de `CommandOutcome`). Espera la confirmación del broker, como máximo 2 s (`RESPONSE_PUBLISH_WAIT_MS`). Antes, la subida salía primero, el primer `PUT` recibía `404` y el reintento esperaba 1 s. Medida con el enlace y la nube simulados (`src/edge/evidence-fetch-order.spec.ts`): el primer `PUT` sale 2 a 11 ms después del comando y la nube lo acepta (`201`).
- **Nube:** los archivos pedidos usan un presupuesto propio en la carpeta de evidencia de la aplicación (`NUXT_TOWER_EDGE_EVIDENCE_FETCHED_BYTES`). El archivo usado hace más tiempo sale primero; la próxima vista lo pide otra vez. Cada usuario tiene un máximo de 30 pedidos nuevos por minuto y 400 por día UTC.

Revisión visual:

```sh
node apps/simulator/src/cli.ts episode --sample 24 --seed 1 --out <carpeta>
node apps/simulator/src/cli.ts episode --recipes <archivo> --finding <uuid> --kind clip --out <carpeta>
```

Medidas en este equipo (1280 × 720, mediana): miniatura sin codificar 43 ms (p95 89 ms), clip sin codificar 0,72 s, clip con ffmpeg 1,0 s, miniatura con ffmpeg 135 ms. En 500 recetas del historial: 3,6 % usa la cámara sin cambios, 83,6 % necesita (a), 8,8 % (b), 1,4 % (c), 0 % (d), 2 % (e) y 0,6 % no logra ver bien al sujeto (casos del camino de acarreo de P-02, con una berma delante).

## 9. Vida de los mundos en vivo (etapa 10.2)

Cada punto operando tiene un director con semilla (`apps/simulator/src/site/director.ts`). El director emite los mismos comandos del mundo que la consola. No cambia `src/world`: lee un reloj inyectado y usa su propio generador.

| Situación | Tasa por hora (por zona) | Qué hace el director |
| --- | --- | --- |
| Sin casco, sin chaleco | Observaciones por hora × incumplimiento de la zona, 55 % casco y 45 % chaleco | Quita el elemento a una persona de la zona (o lleva a una persona que camina) y lo devuelve al final |
| Uso de celular | 0,1 × tasa de la zona | Da el celular a una persona de la zona y lo quita al final |
| Celular en zona prohibida | 0,012 × tasa de la zona | Lleva a una persona con celular dentro de la zona |
| Ingreso a zona | 0,07 (0,05 en exclusión) × tasa de la zona | Lleva a una persona dentro de la zona |
| Proximidad | 0,035 × tasa de la zona | Lleva a un peatón a 6 m de un vehículo en movimiento |

- Las funciones de tasa son las del historial (`src/history/rates.ts`): actividad por hora y día, observaciones, incumplimiento con turno, noche y polvo, y el escalón de cumplimiento del punto. El director no copia constantes.
- Cada tasa se multiplica por `SIM_ACTIVITY` (1 por defecto, 0 = calma, hasta 20).
- Una situación dura de 12 a 180 s (log-normal, mediana 15 s, del modelo), más el tiempo de caminata. Al final, la persona vuelve a su ruta y a cumplir. Hay como máximo de 3 a 8 situaciones a la vez por punto.
- Ambiente con la hora real de `America/Santiago`: noche de 20 a 07 h (con torres de luz, visibilidad 450 m), atardecer de 18 a 20 h y día. Una hora del día es polvorienta con la probabilidad del modelo y el factor de polvo del punto: el polvo dura de 10 a 25 min (visibilidad 180 m).
- Precedencia: un guion en curso pausa el director de su punto. La consola le quita una persona por 2 min y el ambiente por 10 min.

Prueba de tasas (`director.spec.ts`): 6 h simuladas de P-02 con `SIM_ACTIVITY=10` dan un conteo dentro de 4 desviaciones de la suma de las tasas. Con `SIM_ACTIVITY=0` no hay situaciones.

## 10. Observador EPP (etapa 10.2)

El observador de cada punto (`apps/simulator/src/detector/observer.ts`) produce el mensaje `observations` del contrato. Es el denominador del cumplimiento EPP (IND-03).

- Zonas: las de monitoreo EPP (la zona lista `no_helmet` o `no_vest`).
- Una observación es una persona que alguna cámara de la zona ve dentro de la zona durante el período (misma regla de visibilidad del detector: 16 px visibles a 480 px de ancho). Una persona que está en la zona durante 2 períodos cuenta en los 2.
- `noHelmet` y `noVest`: la cámara vio a la persona sin el elemento al menos una vez en el período. `compliant`: nunca le vio un elemento faltante.
- `dataGap`: una cámara de la zona estuvo caída, el borde no estaba en marcha o las muestras no cubren la mitad del período (mundo en pausa).
- Período: 5 min, cerrados en límites del reloj del borde. El primer período parcial no se envía. `SIM_OBSERVATION_PERIOD_SEC` lo acorta para pruebas (mínimo 60 s).
- Costo: una muestra cada 2 s. Las cámaras se dibujan (pasada de identificadores, baja resolución) solo si hay una persona dentro de una zona, y cada cámara una vez por muestra.
- Envío: un mensaje por zona y período, QoS 1, por la cola en disco del borde (guarda y reenvía como los hallazgos).
- PRIVACIDAD: las marcas por persona viven en un mapa en memoria del período. El mapa se borra al cerrar el período. Solo salen conteos.

Diferencia con el historial: el historial cuenta por hora con un modelo estadístico; el borde en vivo cuenta por períodos de 5 min lo que ve en el mundo.

# 09 · Modelo de datos de la Torre de Control HSS (SQL Server)

> Confidencial. Uso interno bajo el NDA con GC-HUB SpA.

Versión: 0.1 (borrador). Fecha: 24-nov-2026. Decisión: [ADR 0025](../../adr/0025-sql-server-con-kysely-y-almacen-de-lectura.md).

Este documento define las tablas del esquema SQL `tower`. Es el borrador de respuesta a TBD-13 ("Modelo común de datos", `docs/requerimientos/ola1/10_por_definir_y_diferencias.md`) para la Torre de Control HSS. Otros dominios agregan sus propios esquemas.

## 1. Reglas generales

### 1.1 Tipos

| Dato | Tipo SQL | Regla |
| --- | --- | --- |
| Instante | `datetime2(3)` | Siempre UTC. Milisegundos, igual que JavaScript. El código envía texto ISO 8601, nunca un `Date` (ADR 0025, sección 5.4). |
| Día local, turno, año local | `date`, `nvarchar(8)`, `smallint` | Columnas calculadas al escribir, con la zona `America/Santiago` (`shiftOf`, `localYear` de `shared/`). No son columnas calculadas de SQL: SQL Server no conoce las reglas de hora de Chile del código. |
| Identificador de la aplicación | `uniqueidentifier` | Hallazgo, corte, entrada de auditoría en vivo. |
| Código legible | `nvarchar(n)` | `P-01`, `Z-P01-ACC`, `P-01-PTZ-2`, `H-00001`, `INC-0001`, `EXP-2026-000123`. |
| Texto | `nvarchar(n)` | `n` sale del límite de Zod. Cada columna cita su límite. Nunca `varchar` (ADR 0025, sección 5.4). |
| Enumeración | `nvarchar(n)` | Sin `CHECK` de valores. Zod valida al escribir y al leer. Ver 1.4. La excepción es `source` (1.3). |
| Número decimal | `float` | Igual que `number` de JavaScript: la ida y vuelta es exacta. |
| Contador | `int` o `bigint` | |
| Booleano | `bit` | |
| Parte anidada | `nvarchar(max)` | `CHECK (ISJSON(col) = 1)`. Zod valida la forma al leer. |

### 1.2 Intercalación

- La base de datos `gchub` usa la intercalación `Latin1_General_100_CI_AS_SC_UTF8`. En desarrollo la fija `db-init`. En Azure la fija la IaC.
- Las columnas de identificadores y de enumeraciones usan `COLLATE Latin1_General_100_BIN2`. La comparación es exacta y distingue mayúsculas, como `===` en JavaScript. Esto aplica también a `sub`: el `sub` de OIDC distingue mayúsculas.
- Los textos de personas (notas, motivos, nombres) usan la intercalación de la base de datos.

### 1.3 Columna `source` (DAT-02)

Cada tabla con datos tiene `source nvarchar(8) NOT NULL`, con la intercalación BIN2. Cada columna `source` tiene un `CHECK` con los valores de la tabla de abajo (`ck_<tabla>_source`). Los valores son de la plataforma, no del contrato del borde. Las otras enumeraciones no tienen `CHECK`. Valores:

| Valor | Significado |
| --- | --- |
| `seed` | Historial de la semilla de desarrollo. Nunca existe en producción. |
| `live` | Mensaje del borde (MQTT o HTTPS). |
| `user` | Acción de una persona en la aplicación. |
| `derived` | Cálculo de la plataforma (por ejemplo, un corte calculado desde la presencia del borde). |
| `system` | Valor inicial de la plataforma (por ejemplo, la versión 1 de las zonas de un punto). |

La vista P9 muestra hoy `source: 'seed' | 'live'` en la auditoría. El cargador traduce `user` a `live` para no cambiar el contrato de API.

### 1.4 Tolerancia al contrato v2 (ADR 0024)

El contrato v2 cambia los ID de cámara (`P-01-TOP` pasa a `P-01-PAN-1`) y el campo `kind` pasa a `role`.

- Las columnas de cámara son `nvarchar(16)`. Caben los 2 formatos.
- Ninguna columna tiene un `CHECK` con la regex del ID ni con la lista de roles. El cambio a v2 es un cambio de datos, no de esquema.
- `tower.camera.role` guarda el valor del contrato: `ptz_ai` o `top_ptz` en v1, `panoramic` o `ptz` en v2.
- En desarrollo, el cambio a v2 regenera la semilla (ADR 0024). `make reset` borra la base de datos y la semilla se importa otra vez. No hace falta migrar filas v1.
- En producción no hay filas v1: el borde real usa v2 desde el inicio.

### 1.5 Códigos legibles

La memoria asigna el número de `H-`, `INC-` y `EXP-<año>-`. La API del almacén es síncrona y hay 1 instancia de `web`. La tabla `tower.counter` guarda el número más alto usado. No se usan objetos `SEQUENCE`. Motivos:

- `EXP-` empieza en 1 cada año local (ADR 0021). Reiniciar un `SEQUENCE` necesita `ALTER SEQUENCE`, que es DDL. `gchub_app` no tiene DDL.
- Un `SEQUENCE` entrega números fuera de la transacción: un rollback deja un hueco. Una fila de `counter` se sube dentro de la transacción del commit.
- La importación de la semilla deja el contador en el valor más alto de la semilla, sin DDL.

Regla construida:

1. Cada commit sube la fila de `counter` al número más alto que usa, en la misma transacción. Nunca la baja.
2. La carga restaura los contadores de la memoria: cada contador es el máximo entre su fila válida y el ID más alto presente en su tabla (`finding.code`, `incident.incident_id`, `evidence_export.sequence`). Una fila de contador atrasada o rechazada no repite un número.
3. Las restricciones únicas (`uq_finding_code`, `pk_incident`, `uq_evidence_export_year_sequence`) son la red de seguridad. Un choque falla el commit.
4. La migración inserta las filas `finding` e `incident`. La aplicación inserta la fila `export` de un año en la primera exportación de ese año.
5. Un commit puede vencer en el cliente y confirmarse en el servidor. Después de un commit fallido de una exportación o de una publicación de zonas, el intento siguiente lee primero el valor guardado (la fila `tower.counter` del año, o la versión más alta del punto). Si la lectura falla, responde 503.

### 1.6 Datos de personas (PR-1)

- Ninguna tabla tiene datos de trabajadores: sin rostro, nombre, RUT ni ID de seguimiento. Las observaciones son conteos. `finding.group_size` es un número anónimo.
- El único dato personal es la referencia al usuario de la aplicación: `sub`, nombre e iniciales (`UserRef`). Aparece en la auditoría, las decisiones, las preservaciones, la trazabilidad, los incidentes asignados, las versiones y los borradores de zonas, los alcances, las exportaciones y la lista de usuarios conocidos.
- Cada tabla guarda una copia del nombre al momento de la acción (`*_sub`, `*_name`, `*_initials`). La auditoría no cambia si la persona cambia de nombre en el IdP.
- Este modelo no agrega columnas de usuario que el almacén no tiene hoy. El autor de un cambio sin columna propia está en la auditoría.

### 1.7 Carga al arrancar

- Ventana: 62 días hacia atrás desde "ahora", como `MAX_HISTORY_DAYS` de `tower-reports.ts`.
- Cada colección respeta `STORE_LIMITS` (`server/store/store.ts`). Si una tabla tiene más filas que el límite, el cargador toma las más nuevas por punto.
- Cada fila de cada tabla pasa por un decodificador Zod antes de entrar al almacén, también `user_scope`, `user_scope_point`, `point_zone_state`, `camera_snapshot`, `snapshot_receipt` y `counter`. Una fila inválida se salta. La carga escribe 1 línea de log por tabla con el conteo (`load_rows_invalid`), sin valores, y cuenta las filas saltadas.
- La carga reconstruye las colecciones derivadas:
  - `points` y los mapas de zonas, desde el inventario (`setInventory`).
  - Los baldes de observaciones (`mergeObservations`).
  - `presence.incidents`, desde los incidentes automáticos abiertos, por `health_key` (`restorePresence`).
  - Los contadores de la memoria (sección 1.5).
  - Los usuarios conocidos.
- Un registro de evidencia cuyo archivo falta en disco, queda fuera de la carpeta o es un enlace simbólico se carga como "no almacenado". La carga cuenta estos archivos y escribe 1 línea `load_files_missing`.
- `latestTelemetry` es efímera. Después de un reinicio, la tarjeta de borde de P1 muestra "Sin datos" hasta la próxima telemetría.
- Las programaciones de reportes cargan la versión más nueva de cada tipo (sección 8.7).
- La carga no escribe en la base de datos y no anota cambios en el diario.
- Un bloqueo compartido y exclusivo (`state-lock.ts`) evita que una recarga desde la base se mezcle con el commit y la aplicación de una acción de una persona.

### 1.8 Estrategia de escritura

No se usa `MERGE`: tiene riesgos conocidos de carrera y de triggers en SQL Server. Cada escritor hace esto, dentro de la transacción del commit:

1. Selecciona las claves naturales del lote que ya existen.
2. Actualiza las filas que existen (`upsert`) o las deja como están (`insert-missing`).
3. Inserta las filas que faltan, con inserciones de varias filas.

Cada inserción de varias filas se corta a 2.000 parámetros (`PARAMETER_BUDGET`). SQL Server acepta 2.100 por petición. La clave primaria y los índices únicos son la red de seguridad: un segundo escritor recibe un error de clave y un rollback, nunca un duplicado.

| Tabla | Clave natural | Regla |
| --- | --- | --- |
| `point` | `point_id` | Actualiza. Un inventario `seed` no reemplaza uno `live`. |
| `camera` | `camera_id` | `upsert`. Las cámaras que el inventario ya no tiene quedan con `in_inventory = 0`. |
| `zone` | `zone_id` | `upsert`. Las zonas que el inventario ya no tiene quedan con `in_inventory = 0`. |
| `finding` | `finding_id` | `insert-missing`. |
| `finding` (cierre) | `finding_id` | `closed` actualiza `closed_at` solo si es NULL. |
| `finding_evidence` | `(finding_id, kind)` | `upsert`. Borra los tipos que el registro ya no nombra. |
| `finding_review` | `finding_id` | Gana la primera. La misma decisión otra vez no hace nada. Otra decisión distinta es un conflicto de escritura (`TowerWriteConflictError`, un error de datos). |
| `finding_preservation` | `finding_id` | Igual que `finding_review`. |
| `finding_trace` | `(finding_id, step, at, label, actor_kind, actor_sub)` | `insert-missing`. |
| `observation_period` | `(zone_id, period_start)` | `upsert`. |
| `outage` | `outage_id` | `insert-missing`. El cierre actualiza `end_at` solo si es NULL. |
| `health_event` | `event_id` | `insert-missing`. Sin `event_id` (semilla): `(point_id, component, camera_id, observed_at, status, source)`. |
| `telemetry_sample` | `(point_id, minute_start)` | `upsert`. |
| `incident` | `incident_id` | `insert-missing`. Un cambio de estado actualiza `status` y `resolved_at`. |
| `maintenance` | `maintenance_id` | `insert-missing`. |
| `audit_entry` | `audit_id` | Solo inserta. Nunca escribe otra vez una entrada. |
| `evidence_export` | `export_id` | Solo inserta. Una fila idéntica no hace nada. Otro contenido con el mismo ID es un conflicto de escritura. |
| `app_user` | `sub` | `upsert`. |
| `user_scope`, `user_scope_point` | `(sub, source)` | Borra las filas de puntos del alcance, hace `upsert` de la fila padre e inserta los puntos. |
| `zone_version` | `(point_id, version)` | `insert-missing`. Una fila idéntica no hace nada. Otro contenido con la misma versión es un conflicto de escritura. Borra las versiones que pasan el límite. |
| `zone_draft` | `point_id` | `upsert`. Publicar o descartar borra la fila. |
| `point_zone_state` | `point_id` | `upsert`. |
| `event_rule` | `rule_id` | `upsert`. El primer cambio escribe antes la lista completa del catálogo. |
| `report_schedule_version` | `(report_type, since)` | `upsert`. Antes borra las versiones que reemplaza. |
| `report_request` | `report_id` | `insert-missing`. |
| `camera_snapshot` | `camera_id` | `upsert`. |
| `snapshot_receipt` | `(camera_id, received_at)` | `insert-missing`. |
| `counter` | `(name, scope_year)` | Sube el valor, nunca lo baja (sección 1.5). |
| `seed_import` | `import_id` | `insert-missing`. |

### 1.9 Nombres de restricciones y migración

- Cada restricción tiene nombre: `pk_` (clave primaria), `uq_` (único), `fk_` (clave foránea), `ck_` (`CHECK`), `ux_` (índice único), `ix_` (índice) y `cx_` (índice agrupado).
- `finding.code` y `audit_entry.audit_id` son restricciones `UNIQUE` (`uq_finding_code`, `uq_audit_entry_audit_id`).
- La migración `0001_ola1_initial` crea el esquema `ola1` y el rol `ola1_app` si faltan, sin `AUTHORIZATION`. La migración `0002_tower_schema` mueve las tablas al esquema `tower` y renombra el rol a `tower_app` (ADR 0029).
- `down` borra las tablas y revoca el `GRANT` del esquema. Mantiene el esquema y el rol: `db-init` puede haberlos creado.

## 2. Lista de tablas

| N.º | Tabla | Colección en memoria | Escribe |
| --- | --- | --- | --- |
| 1 | `point` | `inventory`, `points` | ingesta, semilla |
| 2 | `camera` | `inventory[].data.cameras` | ingesta, semilla |
| 3 | `zone` | `zonesById`, `zones` | ingesta, semilla |
| 4 | `finding` | `findings`, `findingsById` | ingesta, semilla |
| 5 | `finding_evidence` | `evidence` | ingesta, subidas HTTPS |
| 6 | `finding_review` | `StoredFinding.review` (semilla), `TowerState.reviews` | personas, semilla |
| 7 | `finding_preservation` | `StoredFinding.preservation` (semilla), `TowerState.preserved` | personas, semilla |
| 8 | `finding_trace` | `TowerState.extraTrace` | personas |
| 9 | `observation_period` | `#buckets` (partes de cada hora) | ingesta, semilla |
| 10 | `outage` | `outages`, `presence.openOutage` | ingesta, temporizador, semilla |
| 11 | `health_event` | `healthLog` | ingesta, semilla |
| 12 | `telemetry_sample` | `samples` | ingesta, semilla |
| 13 | `incident` | `incidents` (semilla), `TowerState.incidents` | personas, ingesta, semilla |
| 14 | `maintenance` | `maintenance` | semilla |
| 15 | `audit_entry` | `seedAudit`, `TowerState.audit` | personas, semilla |
| 16 | `evidence_export` | registro de exportación (ADR 0021) | personas |
| 17 | `app_user` | `knownUsers` | personas, semilla |
| 18 | `user_scope` | `seedScopes`, `TowerState.scopes` | personas, semilla |
| 19 | `user_scope_point` | (puntos de cada alcance) | personas, semilla |
| 20 | `zone_version` | `ZoneStore.versions`, `ZoneStore.snapshots`, `ZoneStore.published` | personas, sistema |
| 21 | `zone_draft` | `ZoneStore.drafts`, `ZoneStore.draftBy` | personas |
| 22 | `point_zone_state` | `ZoneStore.delivery` | personas, ingesta (`cfg/ack`) |
| 23 | `event_rule` | `TowerState.rules` | personas |
| 24 | `report_schedule_version` | `TowerState.schedules`, `TowerState.scheduleVersions` | personas |
| 25 | `report_request` | `TowerState.reports` | personas |
| 26 | `camera_snapshot` | `snapshots` | subidas HTTPS |
| 27 | `snapshot_receipt` | `snapshotReceipts` | subidas HTTPS |
| 28 | `counter` | `#nextCode`, `exportSequence`, ID de incidente | personas, ingesta, semilla |
| 29 | `seed_import` | `seed` (`SeedInfo`) | importación |

El esquema `migration` tiene las tablas del migrador de Kysely. `gchub_app` solo puede leer `migration.kysely_migration` (ADR 0025, sección 6).

## 3. Inventario

### 3.1 `tower.point`

Propósito: el inventario vigente de cada punto (mensaje `inventory`, contrato v0.2). Una fila por punto.

| Columna | Tipo | Nulo | Significado |
| --- | --- | --- | --- |
| `point_id` | `nvarchar(8)` BIN2 | No | `P-01`. Límite: `pointIdSchema` (8). |
| `name` | `nvarchar(80)` | No | Nombre del punto (`inventorySchema.name`, 80). |
| `front` | `nvarchar(80)` | No | Frente de trabajo (80). |
| `activation` | `nvarchar(16)` BIN2 | No | `operating`, `not_activated`, `maintenance`, `relocating`. |
| `activated_at` | `datetime2(3)` | Sí | Nulo si el punto no está activado. |
| `lat`, `lon` | `float` | No | Ubicación. |
| `software_version`, `model_version`, `rules_version` | `nvarchar(40)` | No | Versiones (`versionText`, 40). |
| `zones_version` | `int` | No | Versión de las zonas del inventario. |
| `inventory_doc` | `nvarchar(max)` | No | Mensaje `inventory` completo, con el plano. `ISJSON`. Menos de 64 KiB (`INVENTORY_LIMITS`). |
| `received_at` | `datetime2(3)` | No | Hora de recepción (`inventory.at`). |
| `source` | `nvarchar(8)` | No | `seed` o `live`. |

- Clave primaria: `point_id`.
- Idempotencia: `UPDATE` o `INSERT` por `point_id` (sección 1.8). Un inventario `live` reemplaza uno `seed`. Uno `seed` nunca reemplaza uno `live` (regla de `setInventory`).
- Carga: `inventory_doc` se valida con `inventorySchema` y entra con `setInventory(data, source, at)`. Las columnas sueltas sirven para una lectura futura por SQL.
- Límite: `STORE_LIMITS.points` (20).

### 3.2 `tower.camera`

Propósito: las cámaras del inventario vigente, como filas. Sirve para filtros y para claves foráneas.

| Columna | Tipo | Nulo | Significado |
| --- | --- | --- | --- |
| `camera_id` | `nvarchar(16)` BIN2 | No | `P-01-PTZ-1` (v1) o `P-01-PAN-1` (v2). |
| `point_id` | `nvarchar(8)` BIN2 | No | Punto. |
| `code` | `nvarchar(8)` BIN2 | No | `PTZ-1`, `TOP`, `PAN-1`. |
| `role` | `nvarchar(16)` BIN2 | No | Valor de `kind` (v1) o `role` (v2). |
| `label` | `nvarchar(80)` | No | Etiqueta (`inventoryCameraSchema.label`, 80). |
| `in_inventory` | `bit` | No | 0 si el inventario vigente ya no la tiene. |
| `source` | `nvarchar(8)` | No | `seed` o `live`. |

- Clave primaria: `camera_id`. Clave foránea: `point_id` → `point`.
- Un inventario nuevo pone `in_inventory = 0` en las cámaras que ya no tiene. No borra la fila: un hallazgo antiguo la referencia.
- Carga: no carga una colección propia. El almacén lee las cámaras desde `point.inventory_doc`.

`finding.camera_id` no tiene clave foránea a `camera`. El contrato v2 (ADR 0024) cambia las cámaras, y un hallazgo antiguo conserva el ID de su cámara.

### 3.3 `tower.zone`

Propósito: cada zona vista en un inventario, vigente o anterior (`zonesById`). Un dato histórico conserva el nombre de su zona.

| Columna | Tipo | Nulo | Significado |
| --- | --- | --- | --- |
| `zone_id` | `nvarchar(16)` BIN2 | No | `Z-P01-ACC` (`zoneIdSchema`, 16). |
| `point_id` | `nvarchar(8)` BIN2 | No | Punto. |
| `name` | `nvarchar(80)` | No | Nombre (`inventoryZoneSchema.name`, 80). |
| `kind` | `nvarchar(20)` BIN2 | No | `monitoring`, `restricted`, `exclusion`, `operational_limit`. |
| `polygon` | `nvarchar(max)` | No | Vértices `[x, y]` en metros. `ISJSON`. Máximo 32 vértices. |
| `camera_ids` | `nvarchar(max)` | No | Lista de cámaras. `ISJSON`. Máximo 8. |
| `active_event_type_ids` | `nvarchar(max)` | No | Tipos de evento activos. `ISJSON`. Máximo 6. |
| `published_version` | `int` | No | `max(1, zonesVersion)` del inventario. |
| `in_inventory` | `bit` | No | 1 si el inventario vigente del punto la tiene. |
| `source` | `nvarchar(8)` | No | `seed` o `live`. |

- Clave primaria: `zone_id`. Clave foránea: `point_id` → `point`.
- Índice: `(point_id, in_inventory)`.
- Una zona anterior que ningún hallazgo ni observación usa sale del almacén (`setInventory`). En la base de datos queda con `in_inventory = 0`. El cargador aplica la misma regla.
- Límite: `zonesPerPoint` (100) y `zones` (2.000).

## 4. Hallazgos

### 4.1 `tower.finding`

Propósito: cada hallazgo (`StoredFinding`). La decisión, la preservación y la trazabilidad están en tablas propias.

| Columna | Tipo | Nulo | Significado |
| --- | --- | --- | --- |
| `finding_id` | `uniqueidentifier` | No | `findingId` del borde. |
| `code` | `nvarchar(8)` BIN2 | No | `H-00001` (`FINDING_CODE`, hasta `H-999999`). |
| `event_type_id` | `nvarchar(32)` BIN2 | No | `no_helmet`, `restricted_zone_entry`, etc. |
| `severity` | `nvarchar(16)` BIN2 | No | `critical` o `non_critical`. |
| `point_id` | `nvarchar(8)` BIN2 | No | Punto. |
| `zone_id` | `nvarchar(16)` BIN2 | No | Zona elegida por la ingesta. |
| `camera_id` | `nvarchar(16)` BIN2 | No | Cámara. |
| `captured_at` | `datetime2(3)` | No | Hora de captura (reloj del borde, acotada). |
| `detected_at` | `datetime2(3)` | No | Hora de detección. |
| `published_at` | `datetime2(3)` | Sí | Hora de publicación. Nulo si está en cola. |
| `latency_seconds` | `int` | Sí | Latencia calculada al ingerir (KPI-15). Se guarda para no recalcular con otro reloj. |
| `published_on_time` | `bit` | Sí | Dentro de `PUBLISH_DEADLINE_SECONDS`. |
| `queued_locally` | `bit` | No | El borde lo guardó en cola. |
| `shift` | `nvarchar(8)` BIN2 | No | `day` o `night`, calculado al escribir. |
| `local_date` | `date` | No | Día local de `captured_at`, calculado al escribir. |
| `condition` | `nvarchar(16)` BIN2 | No | `normal`, `backlight`, `dust`, `night`. |
| `confidence` | `float` | No | 0 a 1. |
| `model_version`, `rules_version` | `nvarchar(40)` | No | Versiones (40). |
| `location_x`, `location_y` | `float` | No | Metros en el marco local. |
| `location_lat`, `location_lon` | `float` | No | Posición geográfica calculada. |
| `location_estimated` | `bit` | No | La posición es el centro de la zona. |
| `group_size` | `tinyint` | No | Número anónimo de personas (1 a 20). |
| `clip_seconds` | `int` | No | Duración del clip anunciada. |
| `evidence_complete` | `bit` | No | KPI-17. |
| `boxes` | `nvarchar(max)` | No | Recuadros en fracciones del cuadro, con `label` y `kind`. `ISJSON`. Máximo 20. |
| `frame_width`, `frame_height` | `int` | Sí | Cuadro de los recuadros. Nulo hasta conocerlo. |
| `path` | `nvarchar(max)` | Sí | Recorrido anónimo de la persona durante el episodio (ADR 0034): hasta 600 puntos `{at, x, y}` con `x` e `y` en fracciones del cuadro. Sin identificador de persona. `ISJSON`. Nulo en un hallazgo sin recorrido. Migración 0005. |
| `closed_at` | `datetime2(3)` | Sí | Fin del evento informado por el borde. En un episodio, el fin del episodio. |
| `live_received_at` | `datetime2(3)` | Sí | Solo `live`: hora de recepción. |
| `live_captured_at_edge` | `datetime2(3)` | Sí | Solo `live`: hora original del borde si hubo desfase. |
| `live_clock_skew_seconds` | `int` | Sí | Solo `live`: desfase del reloj. |
| `live_zone_source` | `nvarchar(16)` BIN2 | Sí | Solo `live`: `event`, `default` o `unknown_zone`. |
| `event_id` | `uniqueidentifier` | Sí | ID del CloudEvent que creó el hallazgo. Un hallazgo en vivo lo guarda. Un hallazgo de la semilla guarda NULL. |
| `source` | `nvarchar(8)` | No | `seed` o `live`. |

- Clave primaria: `finding_id` (no agrupada). Índice agrupado: `(point_id, captured_at)`.
- Únicos: `code`. `event_id` con filtro `WHERE event_id IS NOT NULL`.
- Claves foráneas: `point_id` → `point`, `zone_id` → `zone`.
- Índices: `(published_at) WHERE published_at IS NOT NULL`, `(zone_id, captured_at)`, `(local_date, shift)`.
- Idempotencia: un hallazgo repetido con el mismo `finding_id` no inserta. Un mensaje `closed` solo actualiza `closed_at`.
- `imageUrl` y `clipUrl` no se guardan: salen del `finding_id`.
- Carga: `addFinding()`, con la ventana de 62 días por `captured_at` y `findingsPerPoint` (10.000).

### 4.2 `tower.finding_evidence`

Propósito: el estado de la foto y del clip de un hallazgo (`EvidenceRecord`). Los archivos siguen en disco. La tabla guarda la ruta.

| Columna | Tipo | Nulo | Significado |
| --- | --- | --- | --- |
| `finding_id` | `uniqueidentifier` | No | Hallazgo. |
| `kind` | `nvarchar(16)` BIN2 | No | `thumbnail` o `clip`. |
| `announced` | `bit` | No | El hallazgo anunció este archivo. |
| `expected_sha256` | `nchar(64)` BIN2 | Sí | Suma esperada. |
| `expected_bytes` | `bigint` | Sí | Tamaño esperado (hasta 500.000.000). |
| `expected_source` | `nvarchar(16)` BIN2 | Sí | `manifest` o `fetch`. |
| `duration_ms` | `int` | Sí | Duración del clip (hasta 120.000). |
| `render` | `nvarchar(max)` | Sí | Solo `fetch`: recuadros y cuadro del archivo pedido. `ISJSON`. |
| `stored_path` | `nvarchar(400)` | Sí | Ruta del archivo verificado, relativa a la carpeta de evidencia (`NUXT_TOWER_EDGE_EVIDENCE_DIR`). |
| `stored_at` | `datetime2(3)` | Sí | Hora de la subida verificada. |
| `source` | `nvarchar(8)` | No | `live`. |

- Clave primaria: `(finding_id, kind)`. Clave foránea: `finding_id` → `finding`.
- Carga: si `stored_path` no existe en disco, el cargador deja el archivo como "no almacenado". El archivo se pide otra vez al borde con `evidence.fetch` (ADR 0020).
- `uploading` es efímero y no se guarda.
- Limpieza de la carpeta de evidencia: la limpieza del arranque y la poda después de una carga borran solo los archivos `.part` y los archivos que ni la memoria ni una fila de `finding_evidence` o `camera_snapshot` referencian. La evidencia preservada fuera de la ventana de 62 días se conserva (DAT-05). Si la base de datos no se puede leer, la limpieza del arranque borra solo los archivos `.part` y la poda no borra nada.
- Los archivos referenciados fuera de la ventana siguen en la cuota de evidencia. La carpeta crece hasta que exista la purga de retención, un trabajo futuro con auditoría (DAT-06).
- `stored_path` es relativa: un cambio de la carpeta no rompe las filas. El cargador une la carpeta y la ruta, y rechaza una ruta que sale de la carpeta.

### 4.3 `tower.finding_review`

Propósito: la decisión humana sobre un hallazgo (`FindingReview`). Una fila por hallazgo decidido. "Pendiente" es la ausencia de fila.

| Columna | Tipo | Nulo | Significado |
| --- | --- | --- | --- |
| `finding_id` | `uniqueidentifier` | No | Hallazgo. |
| `status` | `nvarchar(16)` BIN2 | No | `confirmed`, `dismissed`, `escalated`. |
| `decided_at` | `datetime2(3)` | No | Hora de la decisión. |
| `decided_by_sub` | `nvarchar(128)` BIN2 | No | `sub` (`seedUserSchema.sub`, 128). |
| `decided_by_name` | `nvarchar(120)` | No | Nombre (120). |
| `decided_by_initials` | `nvarchar(4)` | No | Iniciales (4). |
| `reason` | `nvarchar(16)` BIN2 | Sí | Motivo de descarte (`DISMISS_REASONS`). |
| `note` | `nvarchar(1000)` | Sí | Nota (`decisionBodySchema`, 1.000). |
| `escalated_to` | `nvarchar(60)` | Sí | Destino del escalamiento (lista cerrada `ESCALATION_TARGETS`). |
| `source` | `nvarchar(8)` | No | `seed` o `user`. |

- Clave primaria: `finding_id`. Clave foránea: `finding_id` → `finding`.
- La primera decisión gana (regla de `decision.post.ts`). La clave primaria lo garantiza en SQL también: una segunda decisión falla y el handler responde 409.
- Carga: `source = 'seed'` entra en `StoredFinding.review`. `source = 'user'` entra en `TowerState.reviews`.

### 4.4 `tower.finding_preservation`

Propósito: la preservación de la evidencia (DAT-05).

| Columna | Tipo | Nulo | Significado |
| --- | --- | --- | --- |
| `finding_id` | `uniqueidentifier` | No | Hallazgo. |
| `reason` | `nvarchar(16)` BIN2 | No | `incident`, `investigation`, `legal_request`. |
| `at` | `datetime2(3)` | No | Hora. |
| `by_sub`, `by_name`, `by_initials` | `nvarchar(128)`, `nvarchar(120)`, `nvarchar(4)` | No | Persona. |
| `source` | `nvarchar(8)` | No | `seed` o `user`. |

- Clave primaria: `finding_id`. Clave foránea: `finding_id` → `finding`.
- Carga: `seed` entra en `StoredFinding.preservation`. `user` entra en `TowerState.preserved`.
- La nota de la preservación no tiene columna: hoy el handler no la guarda.

### 4.5 `tower.finding_trace`

Propósito: los pasos de trazabilidad que agregan las personas (`TowerState.extraTrace`): vista, nota, preservación, exportación.

| Columna | Tipo | Nulo | Significado |
| --- | --- | --- | --- |
| `trace_id` | `bigint IDENTITY` | No | Orden de inserción. |
| `finding_id` | `uniqueidentifier` | No | Hallazgo. |
| `step` | `nvarchar(16)` BIN2 | No | `viewed`, `noted`, `preserved`, `exported`, etc. (`TraceStep`). |
| `label` | `nvarchar(1100)` | No | Texto del paso. Una nota cabe entera: "Nota: " más 1.000. |
| `at` | `datetime2(3)` | No | Hora. |
| `actor_kind` | `nvarchar(8)` BIN2 | No | `user` o `system`. |
| `actor_id` | `nvarchar(64)` | Sí | ID de sistema (por ejemplo `platform`). |
| `actor_sub`, `actor_name`, `actor_initials` | `nvarchar(128)`, `nvarchar(120)`, `nvarchar(4)` | Sí | Persona, si `actor_kind = 'user'`. |
| `detail` | `nvarchar(max)` | Sí | Detalle. `ISJSON`. |
| `source` | `nvarchar(8)` | No | `user`. |

- Clave primaria: `trace_id`. Clave foránea: `finding_id` → `finding`.
- Índice: `(finding_id, trace_id)`.
- Carga: las 200 filas más nuevas por hallazgo (`MAX_TRACE_PER_FINDING`).

## 5. Observaciones, cortes, salud y telemetría

### 5.1 `tower.observation_period`

Propósito: cada período de observaciones EPP (mensaje `observations`). El almacén suma los períodos en baldes de 1 hora. La tabla guarda los períodos, no los baldes.

| Columna | Tipo | Nulo | Significado |
| --- | --- | --- | --- |
| `zone_id` | `nvarchar(16)` BIN2 | No | Zona. |
| `period_start` | `datetime2(3)` | No | Inicio. |
| `period_end` | `datetime2(3)` | No | Fin (1 a 60 min después). |
| `point_id` | `nvarchar(8)` BIN2 | No | Punto. |
| `hour_start` | `datetime2(3)` | No | Hora del balde, calculada al escribir. |
| `shift` | `nvarchar(8)` BIN2 | No | Turno, calculado al escribir. |
| `condition` | `nvarchar(16)` BIN2 | No | Condición. |
| `observations`, `compliant`, `no_helmet`, `no_vest` | `int` | No | Conteos anónimos (hasta 1.000.000). |
| `data_gap` | `bit` | No | El borde no pudo observar parte del período. |
| `occupancy` | `nvarchar(max)` | Sí | Ocupación anónima del período (ADR 0034): grilla de conteos por celda de una cámara (`cameraId`, `cols`, `rows`, `frame`, `cells`). Sin identificadores ni recorridos. `ISJSON`. Nulo sin datos. Migración 0005. |
| `source` | `nvarchar(8)` | No | `seed` o `live`. |

- Clave primaria: `(zone_id, period_start)`. Es la clave de idempotencia.
- Clave foránea: `zone_id` → `zone`.
- Índice: `(point_id, hour_start)`.
- Un período `live` reemplaza al mismo período solo si es `live` y tiene menos de 2 h (`LIVE_REPLACE_WINDOW_MS`). Nunca reemplaza un período `seed`. La regla se aplica en memoria antes de escribir. SQL hace `UPDATE` sobre la clave primaria.
- Carga: `mergeObservations()` por cada fila, en orden de `period_start`. Límites: `bucketsPerPoint` (7.500) y `partsPerBucket` (60).

### 5.2 `tower.outage`

Propósito: cada corte de un punto (`StoredOutage`).

| Columna | Tipo | Nulo | Significado |
| --- | --- | --- | --- |
| `outage_id` | `uniqueidentifier` | No | ID del corte. El almacén lo asigna. En la semilla se deriva de su línea: una importación nueva de la misma línea da el mismo ID. |
| `point_id` | `nvarchar(8)` BIN2 | No | Punto. |
| `start_at` | `datetime2(3)` | No | Inicio. |
| `end_at` | `datetime2(3)` | Sí | Fin. Nulo si sigue abierto. |
| `cause` | `nvarchar(16)` BIN2 | No | `link`, `energy`, `edge`, `maintenance`. |
| `note` | `nvarchar(500)` | No | Nota (`seedOutageSchema.note`, 500). |
| `source` | `nvarchar(8)` | No | `seed` o `derived`. |

- Clave primaria: `outage_id`. Clave foránea: `point_id` → `point`.
- Índice: `(point_id, start_at)`. Índice filtrado: `(point_id) WHERE end_at IS NULL`.
- Carga: `addOutage()`. Un corte con `end_at` nulo vuelve a `presence.openOutage` de su punto. Límite: `outagesPerPoint` (500).

### 5.3 `tower.health_event`

Propósito: cada cambio de salud de un componente (`StoredHealth`).

| Columna | Tipo | Nulo | Significado |
| --- | --- | --- | --- |
| `health_id` | `bigint IDENTITY` | No | Orden de inserción. |
| `event_id` | `uniqueidentifier` | Sí | ID del CloudEvent. Nulo en la semilla. |
| `point_id` | `nvarchar(8)` BIN2 | No | Punto. |
| `component` | `nvarchar(16)` BIN2 | No | `camera`, `link`, `energy`, `edge`. |
| `camera_id` | `nvarchar(16)` BIN2 | Sí | Solo si `component = 'camera'`. |
| `status` | `nvarchar(16)` BIN2 | No | `ok`, `degraded`, `down`. |
| `reason` | `nvarchar(32)` BIN2 | Sí | `HEALTH_REASONS`. |
| `observed_at` | `datetime2(3)` | No | Hora observada, acotada a la recepción. |
| `source` | `nvarchar(8)` | No | `seed` o `live`. |

- Clave primaria: `health_id`. Único: `event_id` con filtro `WHERE event_id IS NOT NULL`. Una entrega repetida con el mismo `event_id` no inserta. La semilla no tiene `event_id`: su clave es la línea completa (sección 1.8).
- Índice: `(point_id, observed_at)`.
- Carga: `addHealth()`, las 2.000 más nuevas por punto (`healthPerPoint`). El cargador rehace `presence.health` con la última fila de cada componente.

### 5.4 `tower.telemetry_sample`

Propósito: la muestra de telemetría de cada minuto (`TelemetrySample`).

| Columna | Tipo | Nulo | Significado |
| --- | --- | --- | --- |
| `point_id` | `nvarchar(8)` BIN2 | No | Punto. |
| `minute_start` | `datetime2(3)` | No | Minuto de la muestra (`at` truncado al minuto). |
| `at` | `datetime2(3)` | No | Hora exacta de la muestra. |
| `no_data` | `bit` | No | Sin dato en ese minuto. |
| `reason` | `nvarchar(200)` | Sí | Motivo de "sin dato". |
| `battery_soc_pct`, `solar_w`, `load_w` | `float` | Sí | Energía. |
| `link_type` | `nvarchar(16)` BIN2 | No | `fiber`, `lte`, `5g`, `radio`, `satellite`, `other`. |
| `link_latency_ms` | `float` | Sí | Latencia. |
| `edge_temp_c`, `inference_fps` | `float` | Sí | Borde. |
| `cameras_online` | `tinyint` | No | Cámaras en línea. |
| `link_tx_kb`, `storage_used_pct` | `float` | Sí | Campos v0.2. |
| `source` | `nvarchar(8)` | No | `seed` o `live`. |
| `cpu_pct`, `gpu_pct` | `float` | Sí | Carga de la CPU y de la GPU del borde, en %. Migración 0004. |
| `frames_video`, `frames_analyzed` | `int` | Sí | Cuadros de video publicados y cuadros analizados en el minuto. El almacén suma las muestras de 10 s del minuto. Migración 0004. |
| `inference_ms` | `float` | Sí | Milisegundos promedio por cuadro analizado. Migración 0004. |

- Clave primaria: `(point_id, minute_start)`. Es la clave de idempotencia: una muestra más nueva del mismo minuto la reemplaza (`addSample`).
- Carga: las 1.440 más nuevas por punto (`samplesPerPoint`, 24 h).
- `latestTelemetry` no se guarda: es efímera (sección 9).

## 6. Incidentes y mantenciones

### 6.1 `tower.incident`

Propósito: los incidentes técnicos (`StoredIncident` e `Incident`). Una sola tabla para los 3 orígenes.

| Columna | Tipo | Nulo | Significado |
| --- | --- | --- | --- |
| `incident_id` | `nvarchar(64)` BIN2 | No | `INC-0001` (`seedIncidentSchema.id`, 64). |
| `point_id` | `nvarchar(8)` BIN2 | No | Punto. |
| `component` | `nvarchar(16)` BIN2 | No | `link`, `energy`, `edge`, `camera`, `platform`. |
| `title` | `nvarchar(200)` | No | Título (200). |
| `note` | `nvarchar(1000)` | Sí | Descripción (`incidentCreateSchema.description`, 1.000). |
| `opened_at` | `datetime2(3)` | No | Apertura. |
| `status` | `nvarchar(16)` BIN2 | No | `open`, `assigned`, `resolved`. |
| `resolved_at` | `datetime2(3)` | Sí | Cierre. |
| `root_cause`, `corrective_action` | `nvarchar(500)` | Sí | Análisis (500). |
| `assignee_sub`, `assignee_name`, `assignee_initials` | `nvarchar(128)`, `nvarchar(120)`, `nvarchar(4)` | Sí | Persona asignada. |
| `sla_response_minutes`, `sla_resolution_minutes` | `int` | Sí | SLA (propuesta TBD-18). |
| `response_due_at`, `resolution_due_at` | `datetime2(3)` | Sí | Vencimientos. |
| `sla_proposal` | `bit` | Sí | El SLA es una propuesta. |
| `sla_tbd_id` | `nvarchar(20)` | Sí | ID del punto por definir (20). |
| `health_key` | `nvarchar(40)` BIN2 | Sí | Solo incidentes automáticos: componente y cámara que los abrió. |
| `source` | `nvarchar(8)` | No | `seed`, `user` o `live` (automático por salud). |

- Clave primaria: `incident_id`. Clave foránea: `point_id` → `point`.
- Índices: `(point_id, opened_at)`, filtrado `(point_id, health_key) WHERE status <> 'resolved' AND health_key IS NOT NULL`.
- El ID sale de `counter` (`name = 'incident'`). Hoy el ID se calcula por conteo y puede repetirse.
- Carga: `seed` entra en `incidents` del almacén. `user` y `live` entran en `TowerState.incidents`. Un incidente automático abierto vuelve a `presence.incidents` por su `health_key`: así una salud `ok` posterior lo cierra.

### 6.2 `tower.maintenance`

Propósito: las mantenciones programadas (`Maintenance`). Hoy solo las trae la semilla.

| Columna | Tipo | Nulo | Significado |
| --- | --- | --- | --- |
| `maintenance_id` | `nvarchar(64)` BIN2 | No | ID (64). |
| `point_id` | `nvarchar(8)` BIN2 | No | Punto. |
| `kind` | `nvarchar(40)` | No | Tipo (40). |
| `title` | `nvarchar(200)` | No | Título (200). |
| `start_at`, `end_at` | `datetime2(3)` | No | Ventana. |
| `impact` | `nvarchar(500)` | No | Impacto (500). |
| `status` | `nvarchar(40)` | No | Estado (40). |
| `excluded_from_availability` | `bit` | No | No cuenta en la disponibilidad. |
| `source` | `nvarchar(8)` | No | `seed`. |

- Clave primaria: `maintenance_id`. Índice: `(point_id, start_at)`. Límite: `maintenance` (2.000).

## 7. Auditoría y exportación

### 7.1 `tower.audit_entry`

Propósito: la auditoría (PR-4, SEG-04, DAT-11). Solo inserción: `tower_app` tiene `DENY UPDATE, DELETE`.

| Columna | Tipo | Nulo | Significado |
| --- | --- | --- | --- |
| `audit_seq` | `bigint IDENTITY` | No | Orden de inserción. |
| `audit_id` | `nvarchar(64)` BIN2 | No | UUID en vivo. La semilla acepta hasta 64 caracteres (`seedAuditSchema.id`). |
| `at` | `datetime2(3)` | No | Hora. |
| `action` | `nvarchar(40)` BIN2 | No | Acción (`^[a-z_.]{2,40}$`). |
| `user_sub`, `user_name`, `user_initials` | `nvarchar(128)`, `nvarchar(120)`, `nvarchar(4)` | No | Persona. |
| `role` | `nvarchar(200)` | No | Roles del IdP unidos por coma. |
| `target_kind` | `nvarchar(40)` BIN2 | Sí | Tipo del objeto (40). |
| `target_id` | `nvarchar(128)` | Sí | ID del objeto (128). |
| `target_code` | `nvarchar(40)` | Sí | Código legible (40). |
| `target_version` | `int` | Sí | Versión (zonas, reglas). |
| `export_id` | `nvarchar(20)` BIN2 | Sí | `EXP-<año>-<secuencia>` (`EXPORT_ID`). |
| `verification_code` | `nvarchar(12)` BIN2 | Sí | Código de verificación (`VERIFICATION_CODE`, 12). |
| `reason` | `nvarchar(500)` | Sí | Motivo (500). |
| `result` | `nvarchar(8)` BIN2 | No | `ok` o `denied`. |
| `source` | `nvarchar(8)` | No | `seed` o `user`. |

- Clave primaria: `audit_seq` (agrupada). Único: `audit_id`.
- Índices: `(at)`, `(user_sub, at)`, `(action, at)`, `(target_kind, target_id)`.
- Regla de "denegado": hoy `audit()` guarda 1 sola entrada `denied` por usuario, acción y minuto. La base de datos sigue la misma regla: solo inserta cuando la memoria inserta. La línea de log se escribe siempre.
- La entrada de auditoría va en la misma transacción que la acción.
- Carga: `source = 'seed'` entra en `seedAudit` (límite 20.000). `source = 'user'` entra en `TowerState.audit` con la misma prioridad que el anillo en memoria (`auditRingOf`): la entrada más nueva, después las entradas conservadas, después las `denied`, después las vistas de evidencia, hasta `AUDIT_MAX` (5.000). Una vista de evidencia no saca un cambio de configuración más antiguo.
- La base de datos guarda todas las entradas. La página de auditoría paginada por SQL queda pendiente (ADR 0025).
- El nombre del IdP no tiene límite de Zod en vivo. El mapeo corta el nombre a 120 caracteres en todas las columnas `*_name`.

### 7.2 `tower.evidence_export`

Propósito: el registro de cada exportación de evidencia (ADR 0021). Solo inserción.

| Columna | Tipo | Nulo | Significado |
| --- | --- | --- | --- |
| `export_id` | `nvarchar(20)` BIN2 | No | `EXP-2026-000123`. |
| `local_year` | `smallint` | No | Año local. |
| `sequence` | `int` | No | Secuencia del año. |
| `finding_id` | `uniqueidentifier` | No | Hallazgo. |
| `exported_at` | `datetime2(3)` | No | Hora (la misma hora firmada en el código). |
| `by_sub`, `by_name`, `by_initials` | `nvarchar(128)`, `nvarchar(120)`, `nvarchar(4)` | No | Persona. |
| `exporter_role` | `nvarchar(40)` | No | Etiqueta del rol (40). Nunca el nombre en el archivo. |
| `reason` | `nvarchar(500)` | No | Motivo (5 a 500). |
| `verification_code` | `nvarchar(12)` BIN2 | No | Código de verificación. |
| `audit_id` | `nvarchar(64)` BIN2 | No | Entrada `evidence_export` de la auditoría. |
| `source` | `nvarchar(8)` | No | `user`. |

- Clave primaria: `export_id`. Único: `(local_year, sequence)`.
- Claves foráneas: `finding_id` → `finding`, `audit_id` → `audit_entry.audit_id`.
- Carga: no carga una colección. El contador de exportaciones es el máximo entre la fila de `counter` y la `sequence` más alta del año (sección 1.5).

## 8. Usuarios y configuración

### 8.1 `tower.app_user`

Propósito: los usuarios conocidos de P9 (`KnownUser`).

| Columna | Tipo | Nulo | Significado |
| --- | --- | --- | --- |
| `sub` | `nvarchar(128)` BIN2 | No | `sub` del IdP. |
| `name` | `nvarchar(120)` | No | Nombre. |
| `initials` | `nvarchar(4)` | No | Iniciales. |
| `roles` | `nvarchar(max)` | No | Roles del IdP. `ISJSON`. |
| `last_seen_at` | `datetime2(3)` | Sí | Última sesión. |
| `is_seed_actor` | `bit` | No | Actor del historial. Nunca sale de la lista. |
| `source` | `nvarchar(8)` | No | `seed` o `user`. |

- Clave primaria: `sub`. Índice: `(last_seen_at)`.
- `noteUser()` se llama en cada lectura con alcance. Escribir en cada petición es caro: el puerto escribe `last_seen_at` como máximo 1 vez cada 5 min por usuario.
- Carga: los actores de la semilla, los usuarios con alcance guardado y los más recientes hasta 1.000 (`STORE_LIMITS.users`).

### 8.2 `tower.user_scope` y `tower.user_scope_point`

Propósito: el alcance por punto de cada usuario (`TowerState.scopes` y `seedScopes`).

`user_scope`:

| Columna | Tipo | Nulo | Significado |
| --- | --- | --- | --- |
| `sub` | `nvarchar(128)` BIN2 | No | Usuario. |
| `source` | `nvarchar(8)` | No | `seed` (alcance inicial) o `user` (fijado en P9). |
| `all_points` | `bit` | No | 1 = `all`. |
| `updated_at` | `datetime2(3)` | No | Hora del cambio. |

`user_scope_point`:

| Columna | Tipo | Nulo | Significado |
| --- | --- | --- | --- |
| `sub` | `nvarchar(128)` BIN2 | No | Usuario. |
| `source` | `nvarchar(8)` | No | Igual que la fila padre. |
| `point_id` | `nvarchar(8)` BIN2 | No | Punto del alcance. |

- Claves primarias: `(sub, source)` y `(sub, source, point_id)`.
- Claves foráneas: `user_scope_point (sub, source)` → `user_scope`, `point_id` → `point`.
- Un alcance `user` gana sobre uno `seed` (`pointScope()`). La clave con `source` guarda los 2 sin mezclarlos.
- Carga: `seed` entra en `seedScopes`. `user` entra en `TowerState.scopes`. Máximo 10 puntos por alcance.

### 8.3 `tower.zone_version`

Propósito: cada versión publicada de las zonas de un punto (`ZoneStore.versions` y `snapshots`).

| Columna | Tipo | Nulo | Significado |
| --- | --- | --- | --- |
| `point_id` | `nvarchar(8)` BIN2 | No | Punto. |
| `version` | `int` | No | Versión (hasta 100.000). |
| `published_at` | `datetime2(3)` | Sí | Hora de publicación. |
| `by_sub`, `by_name`, `by_initials` | `nvarchar(128)`, `nvarchar(120)`, `nvarchar(4)` | No | Persona, o el usuario de sistema para la versión 1. |
| `reason` | `nvarchar(500)` | Sí | Motivo (`zonePublishSchema.reason`, 500). |
| `status` | `nvarchar(20)` BIN2 | Sí | Estado de la versión (`ZoneVersion.status`). Un `cfg/ack` del borde lo actualiza. |
| `changes` | `nvarchar(max)` | No | Lista de cambios legibles. `ISJSON`. |
| `zones` | `nvarchar(max)` | Sí | Zonas de la versión. `ISJSON`. Nulo si la versión no se puede restaurar. |
| `source` | `nvarchar(8)` | No | `system` (versión 1 desde el inventario) o `user`. |

- Clave primaria: `(point_id, version)`. Clave foránea: `point_id` → `point`.
- Límite: 100 versiones por punto (`MAX_VERSIONS_PER_POINT`). La versión más antigua sale con `DELETE`.
- Carga: la versión más nueva de cada punto entra en `ZoneStore.published`.

- Hoy `zoneStore()` crea la versión 1 en la primera lectura de un punto (`ensurePoint`). La lectura no escribe en la base de datos. La versión 1 se guarda en la primera publicación de una persona, en la misma transacción que la versión nueva. Hasta esa publicación, el cargador calcula la versión 1 otra vez desde el inventario.

### 8.4 `tower.zone_draft`

Propósito: el borrador de zonas de un punto.

| Columna | Tipo | Nulo | Significado |
| --- | --- | --- | --- |
| `point_id` | `nvarchar(8)` BIN2 | No | Punto. |
| `zones` | `nvarchar(max)` | No | Zonas del borrador. `ISJSON`. Máximo 40 zonas (`MAX_ZONES_PER_POINT`). |
| `by_sub`, `by_name`, `by_initials` | `nvarchar(128)`, `nvarchar(120)`, `nvarchar(4)` | Sí | Última persona que cambió el borrador (D-TD-04). Nulo si el borrador no tiene autor. |
| `updated_at` | `datetime2(3)` | No | Hora del cambio. |
| `source` | `nvarchar(8)` | No | `user`. |

- Clave primaria: `point_id`. Publicar o descartar borra la fila.

### 8.5 `tower.point_zone_state`

Propósito: la entrega de la versión publicada al borde (`ZoneStore.delivery`).

| Columna | Tipo | Nulo | Significado |
| --- | --- | --- | --- |
| `point_id` | `nvarchar(8)` BIN2 | No | Punto. |
| `delivery` | `nvarchar(20)` BIN2 | No | `delivered` o `pending_delivery`. |
| `updated_at` | `datetime2(3)` | No | Hora del cambio. |
| `source` | `nvarchar(8)` | No | `user` (publicación) o `live` (`cfg/ack` del borde). |

- Clave primaria: `point_id`.

### 8.6 `tower.event_rule`

Propósito: las reglas de eventos después del primer cambio en P9 (`TowerState.rules`). Sin filas, la aplicación usa el catálogo (`shared/tower-catalog.ts`).

| Columna | Tipo | Nulo | Significado |
| --- | --- | --- | --- |
| `rule_id` | `nvarchar(40)` BIN2 | No | ID del tipo de evento o de la regla nueva. |
| `label` | `nvarchar(60)` | No | Etiqueta (`eventRuleCreateSchema.label`, 60). |
| `severity` | `nvarchar(16)` BIN2 | No | Severidad. |
| `rule_text` | `nvarchar(200)` | No | Descripción de la regla (200). |
| `min_confidence` | `float` | No | 0,50 a 0,99. |
| `active` | `bit` | No | Activa. |
| `requirement_ids` | `nvarchar(max)` | No | IDs de requerimiento. `ISJSON`. |
| `params` | `nvarchar(max)` | Sí | Parámetros (por ejemplo, distancia). `ISJSON`. |
| `is_draft` | `bit` | No | Regla nueva sin detector. |
| `position` | `int` | No | Orden en la lista. |
| `updated_at` | `datetime2(3)` | No | Hora del cambio. |
| `source` | `nvarchar(8)` | No | `user`. |

- Clave primaria: `rule_id`.
- El primer cambio escribe la lista completa (hoy `state.rules` copia el catálogo en el primer cambio).

- `rule_id` de una regla nueva de P9: `draft_<n>`. Hoy `event-rules/index.post.ts` calcula `n` por conteo. Cambia a: el sufijo más alto que existe, más 1. Así un ID no se repite.

### 8.7 `tower.report_schedule_version`

Propósito: las versiones de la programación de reportes (`TowerState.scheduleVersions`). La versión más nueva de cada tipo es la programación vigente (`TowerState.schedules`).

| Columna | Tipo | Nulo | Significado |
| --- | --- | --- | --- |
| `version_id` | `bigint IDENTITY` | No | Orden. |
| `report_type` | `nvarchar(16)` BIN2 | No | `daily`, `weekly`, `monthly`, `hss_events`, `availability`, `timelapse`. |
| `since` | `datetime2(3)` | No | La versión aplica a los períodos que empiezan desde esta hora. |
| `time` | `nvarchar(20)` | Sí | Hora o día y hora (`SCHEDULE_TIME`, 20). |
| `time_zone` | `nvarchar(40)` | No | `America/Santiago`. |
| `language` | `nvarchar(2)` BIN2 | No | `es` o `en`. |
| `recipients` | `nvarchar(max)` | No | Perfiles destinatarios (lista cerrada, PR-1). `ISJSON`. |
| `publish_to_sharepoint` | `bit` | No | Publicar en SharePoint. |
| `active` | `bit` | No | Activa. |
| `tbd_id` | `nvarchar(20)` | Sí | Punto por definir. |
| `source` | `nvarchar(8)` | No | `user`. |

- Clave primaria: `version_id`. Índice: `(report_type, since)`.
- Límite: 100 versiones (`MAX_SCHEDULE_VERSIONS`). Una versión del mismo ciclo se reemplaza con `DELETE` e `INSERT` en 1 transacción (`saveSchedule`).

### 8.8 `tower.report_request`

Propósito: los reportes pedidos con "Generar ahora" (`TowerState.reports`).

| Columna | Tipo | Nulo | Significado |
| --- | --- | --- | --- |
| `report_id` | `nvarchar(44)` BIN2 | No | `RPT-…` (`REPORT_ID`, 44). |
| `report_type` | `nvarchar(16)` BIN2 | No | Tipo. |
| `label` | `nvarchar(200)` | No | Etiqueta. |
| `period_from`, `period_to` | `datetime2(3)` | Sí | Período. |
| `requested_at` | `datetime2(3)` | No | Hora del pedido. |
| `generated_at` | `datetime2(3)` | Sí | Hora de generación. |
| `delivery` | `nvarchar(16)` BIN2 | No | `on_time`, `late`, `pending`, `tbd`. |
| `languages`, `formats` | `nvarchar(max)` | No | Listas. `ISJSON`. |
| `summary` | `nvarchar(max)` | Sí | Resumen numérico. `ISJSON`. |
| `source` | `nvarchar(8)` | No | `user`. |

- Clave primaria: `report_id`. Índice: `(requested_at)`.
- Carga: los 50 más nuevos (`MAX_ON_DEMAND`).

## 9. Medios, contadores y semilla

### 9.1 `tower.camera_snapshot`

Propósito: el último snapshot de cada cámara (`snapshots`). El archivo sigue en disco.

| Columna | Tipo | Nulo | Significado |
| --- | --- | --- | --- |
| `camera_id` | `nvarchar(16)` BIN2 | No | Cámara. |
| `stored_path` | `nvarchar(400)` | No | Ruta relativa del archivo. |
| `captured_at` | `datetime2(3)` | No | Hora de captura, acotada a "ahora". |
| `source` | `nvarchar(8)` | No | `live`. |

- Clave primaria: `camera_id`. Al cargar, una fila sin archivo en disco no entra.

### 9.2 `tower.snapshot_receipt`

Propósito: la hora de recepción de cada snapshot (`snapshotReceipts`). P4 calcula IND-24 con ella.

| Columna | Tipo | Nulo | Significado |
| --- | --- | --- | --- |
| `camera_id` | `nvarchar(16)` BIN2 | No | Cámara. |
| `received_at` | `datetime2(3)` | No | Hora de recepción. |
| `source` | `nvarchar(8)` | No | `live`. |

- Clave primaria: `(camera_id, received_at)`.
- Carga: 2 días y 6.000 filas por cámara, como hoy.

- `snapshotSchedule` (desde cuándo la aplicación espera 1 snapshot por período) es efímero. Consecuencia: después de un reinicio, IND-24 cuenta desde el nuevo arranque.

### 9.3 `tower.counter`

Propósito: los contadores de códigos legibles (sección 1.5).

| Columna | Tipo | Nulo | Significado |
| --- | --- | --- | --- |
| `name` | `nvarchar(16)` BIN2 | No | `finding`, `incident` o `export`. |
| `scope_year` | `smallint` | No | Año local para `export`. 0 para los otros. |
| `last_value` | `bigint` | No | Último valor entregado. |

- Clave primaria: `(name, scope_year)`.
- Uso: la memoria asigna el número (sección 1.5). Cada commit sube `last_value` al número más alto que usa, en la misma transacción, y nunca lo baja. Las restricciones únicas detectan un choque.
- Filas iniciales: la migración inserta `finding` e `incident` con `scope_year = 0` y `last_value = 0`. La aplicación inserta la fila `export` de un año en la primera exportación de ese año.
- Carga: la carga restaura los contadores de la memoria (`finding`, `incident` y el año más nuevo de `export`). Cada uno es el máximo entre su fila válida y el ID más alto de su tabla (sección 1.5).

### 9.4 `tower.seed_import`

Propósito: registrar la importación única de la semilla de desarrollo (ADR 0025, sección 10).

| Columna | Tipo | Nulo | Significado |
| --- | --- | --- | --- |
| `import_id` | `int` | No | Siempre 1. `CHECK (import_id = 1)`. |
| `seed_now` | `datetime2(3)` | No | `now` del manifiesto (fin del historial). |
| `generated_at` | `datetime2(3)` | No | `generatedAt` del manifiesto. |
| `seed` | `bigint` | No | Semilla del generador. |
| `window_days` | `smallint` | No | Días del historial (1 a 60). |
| `counts` | `nvarchar(max)` | No | Líneas cargadas y rechazadas por archivo. `ISJSON`. |
| `imported_at` | `datetime2(3)` | No | Hora de la importación. |

- Clave primaria: `import_id`. Con una fila, la aplicación no importa otra semilla.
- La importación es 1 transacción para todo el paquete, con la fila de `seed_import` escrita al final. Tiene su propio límite de tiempo, `SEED_IMPORT_TIMEOUT_MS` (10 min). Una fila significa que toda la semilla entró. Una importación que falla, vence o se interrumpe no deja ninguna fila de la semilla: el arranque siguiente importa desde cero.
- Una base con filas de semilla y sin fila `seed_import` es una importación parcial del código anterior. El arranque se detiene en la fase terminal con la falla `seed_import_partial` (`/api/health` informa `db: error`, los handlers de datos responden 503) y escribe 1 línea de log que dice que se ejecute `make reset`.
- Un paquete en disco distinto del importado se ignora con la línea de log `seed_bundle_ignored`. Con base de datos no existe la recarga de la semilla cada 30 s.
- Medido el 2026-11-24 con la semilla real del simulador: 2.913 hallazgos y 10.518 cambios en 1 transacción. La importación tardó 19,9 s y la carga 0,585 s (10.513 filas). La semilla congelada de los tests (10.425 cambios) tarda de 6 s a 8 s.
- Carga: entra en `ds.seed` (`SeedInfo`). Así `dataAsOf` y la marca `simulated` no cambian.
- En producción la tabla queda vacía.

## 10. Qué no se guarda

Estos datos son efímeros. Siguen en memoria y se pierden con un reinicio:

- Bloqueos PTZ (`ptzLocks`) y posiciones PTZ (`ptzPositions`).
- Sesiones de video en vivo (`liveSessions`).
- Streams SSE, oyentes y funciones de cierre (`listeners`, `streams`, `streamClosers`).
- Comandos pendientes del borde (`EdgeCommander`).
- Cuotas por usuario: descargas de reportes (`reportDownloads`) y pedidos de evidencia.
- Presencia de cada punto (`presence`), salvo lo que se rehace desde las tablas: corte abierto (`outage`), salud (`health_event`) e incidentes automáticos abiertos (`incident.health_key`).
- Última telemetría (`latestTelemetry`).
- Estados del borde en espera de su inventario (`pendingStates`). El broker los entrega otra vez porque son mensajes retenidos.
- Archivos en subida (`EvidenceRecord.uploading`).
- Contadores de operación: `refused`, `replacedPeriods`, `evictedUsers`, estadísticas de ingesta, `SeenSet` y detector de secuencia.
- `snapshotSchedule` (ver 9.2).

- Manifiestos de evidencia que llegan antes de su hallazgo (`pendingManifests`, máximo 1.000). Consecuencia: con el PUBACK después del commit, el mensaje ya está confirmado cuando queda en espera. Un reinicio en esa ventana pierde el manifiesto. La aplicación pide el archivo otra vez con `evidence.fetch`.

## 11. Trazabilidad con los requerimientos

| Requerimiento | Cómo lo cumple el modelo |
| --- | --- |
| DAT-01 (modelo común) | Este documento es el borrador para la Torre de Control HSS (TBD-13). Cada tabla tiene punto, hora UTC y origen con el mismo formato. |
| DAT-02 (origen, fecha, ubicación, usuario, sistema, versión, estado) | Columna `source` en cada tabla. Instantes en `datetime2(3)` UTC. `point_id`, `zone_id`, `camera_id` y posición en `finding`. `*_sub` del usuario. `model_version` y `rules_version`. Columnas de estado (`status`, `review`). |
| DAT-03 (trazabilidad de fuente a reporte) | `finding.event_id` une el hallazgo con el CloudEvent. `finding_trace` guarda los pasos. `evidence_export.audit_id` une la exportación con la auditoría. `latency_seconds` se guarda al ingerir. |
| DAT-04 (60 días de imágenes y videos) | Los archivos siguen en disco. `finding_evidence.stored_at` permite la purga. La purga queda pendiente (ADR 0025). |
| DAT-05 (preservación) | `finding_preservation`. La purga futura excluye los hallazgos preservados. |
| DAT-06 (eliminación auditable) | La auditoría es solo de inserción (`DENY UPDATE, DELETE`). La purga futura escribe una entrada de auditoría. |
| DAT-07 (calidad y completitud) | `observation_period.data_gap`, `finding.evidence_complete`, `telemetry_sample.no_data`. |
| DAT-08 (errores, duplicados, interrupciones) | Claves de idempotencia por tabla (hallazgo, observación, salud, telemetría). `outage` registra las interrupciones. PUBACK después del commit (ADR 0025, sección 4). |
| DAT-09 (propiedad de BHP) | Base de datos en el tenant de BHP (ARQ-03). Sin cambio de esquema. |
| DAT-10 (formatos abiertos) | Tipos estándar de SQL y JSON validado. Sin tipos propietarios ni binarios. |
| DAT-11 (registro de uso) | `audit_entry` guarda vistas, exportaciones, descargas y cambios. Se confirma en la misma transacción que la acción. |
| SEG-03 (cifrado en tránsito y en reposo) | TLS siempre, sin `trustServerCertificate` (ADR 0025, sección 7). TDE de Azure SQL Database en reposo. |
| SEG-04 (registro auditable) | `audit_entry`, `evidence_export` y `health_event`, durables. El usuario de la aplicación no puede cambiar ni borrar la auditoría. |
| PR-1 y PR-6 (sin datos por persona) | Ninguna tabla tiene datos de trabajadores. Solo la referencia al usuario de la aplicación (sección 1.6). |

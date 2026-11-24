# 0025. SQL Server como registro durable, Kysely como acceso a datos y el almacén en memoria como modelo de lectura

- Estado: Aceptada
- Fecha: 2026-11-24
- Resuelve: el "Pendiente" de [0013](0013-retiro-postgresql-y-servicio-ia.md) (motor, driver, roles y migraciones).
- Modifica: [0018](0018-protocolo-borde-nube.md) (la sesión de la nube dura 3.600 s), [0020](0020-fuente-unica-de-datos-y-almacen.md) (la semilla se importa 1 vez; se retira la recarga cada 30 s), [0021](0021-exportacion-de-evidencia-con-marca-de-agua.md) (la secuencia y el registro de exportación pasan a la base de datos).
- Modelo de datos: [`docs/dashboards/ola1/09_modelo_de_datos.md`](../dashboards/ola1/09_modelo_de_datos.md).

## Contexto

Hoy la Ola 1 no tiene base de datos (ADR 0013). Todo dato vive en el proceso `web`. Un reinicio borra las decisiones, la auditoría, los alcances, las zonas publicadas y la secuencia `EXP-`. Esto incumple SEG-04 y DAT-11 (auditoría durable) y DAT-02 y DAT-03 (trazabilidad).

El ADR 0020 define el almacén (`layers/ola1/server/store/`) como la costura hacia la base de datos. La API del almacén es síncrona: 97 funciones leen sus campos. Las vistas, los KPI y el contrato de API dependen de esa lectura síncrona.

## Decisión

### 1. Motor y versiones

| Elemento | Valor |
| --- | --- |
| Producción | Azure SQL Database |
| Desarrollo y CI | `mcr.microsoft.com/mssql/server:2025-CU11-ubuntu-24.04@sha256:05644dad1266ca3d445d1e8f6d2ebb9a6a03df9a39376e0f7b48917356dca9d9` (ADR 0004), edición Developer, en Docker |
| Puerto en el equipo (desarrollo) | `127.0.0.1:51433` |
| Memoria (desarrollo) | `mem_limit: 2560m` y `memorylimitmb = 1536`. En reposo usa unos 451 MiB |
| Endurecimiento del contenedor | Sistema de archivos raíz de solo lectura, `cap_drop: [ALL]` y `cap_add: [NET_BIND_SERVICE]`. `sqlservr` tiene esa capacidad de archivo: sin ella, el `exec` falla |
| Acceso a datos | `kysely` 0.29.9, `tedious` 20.3.10, `tarn` 3.1.2. Versiones exactas, sin `^` |
| Esquema de la aplicación | `ola1` |
| Esquema del migrador | `migration` (tablas `kysely_migration` y `kysely_migration_lock`) |

Comprobaciones del 2026-11-24:

- El digest de la imagen es el que la tarea de infraestructura fijó y probó. El digest que escribió el plan no existe.

- `kysely` 0.29.9 se publicó el 2026-11-12. Sus `devDependencies` fijan `tedious` 20.3.8 y `tarn` 3.1.2 (`npm view kysely@0.29.9 devDependencies`). Kysely prueba su dialecto con esas versiones.
- `tedious` 20.3.10 se publicó el 2026-11-16, antes del límite de la cuarentena de 7 días (ADR 0006). Es un parche de la línea 20.3 que Kysely prueba. `tedious` 20.4.x tiene menos de 7 días: no se usa.
- `tedious` 20.3.10 exige Node 22 o superior. El proyecto usa Node 24.15 o superior.
- `tedious` depende de `@azure/identity`, `@azure/core-auth` y `@azure/keyvault-keys`. La revisión de la sección 7 de `AGENTS.md` (`pnpm audit`) incluye esas dependencias transitivas.

### 2. Arquitectura

1. SQL Server es el registro durable de la Ola 1. Un reinicio de `web` no pierde ningún dato de la sección 2.2 del plan.
2. El almacén en memoria sigue como modelo de lectura. Las vistas, los KPI y el contrato de API no cambian.
3. Hay 1 sola instancia de `web`. Dos instancias tendrían 2 almacenes distintos y usarían el mismo `clientId` de MQTT (`gchub-cloud-web`): el broker cerraría la sesión de una de ellas.
4. Leer desde SQL y tener varias instancias es una etapa posterior (ver "Pendiente").

### 3. Regla de escritura

1. **Acción de una persona** (handlers de `api/ola1`): el handler confirma primero en SQL Server y después aplica el cambio en memoria. La acción y su entrada de auditoría van en 1 transacción. Si la transacción falla, el handler responde 500 y la memoria no cambia.
2. **Subidas HTTPS del borde** (evidencia y snapshots): siguen la regla 1. El servidor verifica el archivo, confirma la fila y después marca el archivo en memoria. Si la transacción falla, responde 503 y el borde reintenta.
3. **Ingesta MQTT y temporizadores** (presencia, cortes calculados): el almacén aplica el cambio en memoria como hoy y lo anota en un diario de cambios. La cadena de ingesta es serie (`edge/runtime.ts`). Después de cada mensaje, la cadena vacía el diario (`drainChanges()`) y lo confirma en 1 transacción. Las escrituras del temporizador de presencia pasan por la misma cadena.
4. **Falla de la base de datos en la ingesta**:
   1. Todo commit tiene un límite de 10 s (`COMMIT_TIMEOUT_MS`). Si vence, el commit falla con `CommitTimeoutError` y se cancela.
   2. Si el error es transitorio (límite de tiempo, red, deadlock, error desconocido), la cadena reintenta la transacción con espera exponencial (1 s, 2 s, 4 s). Las escrituras son idempotentes.
   3. Si el último reintento falla, la ingesta se detiene. La cadena no confirma el mensaje MQTT (sección 4) y cierra la conexión con el broker. Los pasos siguientes de la cadena se rechazan en el acto.
   4. `/api/health` informa `db: error`.
   5. Una sonda revisa la base de datos con espera exponencial de 1 s hasta 30 s. Cuando la base responde, la aplicación recarga el almacén desde la base (`swapOla1Store`), reanuda la cadena y conecta otra vez con el broker. El broker entrega otra vez los mensajes sin confirmar.
   6. Mientras dura la falla, las lecturas usan la memoria. La memoria puede tener 1 mensaje que la base de datos no tiene. La recarga del paso 5 lo quita.
   7. **Cuarentena**: si el error es de datos, el mismo mensaje falla igual en cada intento. La lista cerrada de números de error de SQL Server está en `commit-failure.ts` (515, 547, 2601, 2627, 2628, 8152, 241, 242, 245, 8114, 8115, 220, 8134).
   8. Un mensaje con error de datos no se reintenta y no detiene la ingesta. La cadena escribe 1 línea de log `edge_message_quarantined` con el número de error y el ID del CloudEvent. Después confirma el mensaje, recarga la memoria y sigue.
   9. Los errores de permisos (229 y 230) y todo otro error no listado no son de datos: tomarían en cuarentena todos los mensajes. Siguen la vía transitoria. El tope del paso 10 termina un mensaje que nunca se confirma.
   10. Un mensaje que estaba en curso en 3 detenciones seguidas (`MAX_STOPS_PER_MESSAGE`) también pasa a cuarentena. El conteo vuelve a cero cuando un mensaje se confirma.
5. **Idempotencia**: una entrega repetida no duplica datos. Cada tabla que la ingesta llena tiene una clave natural (hallazgo por `finding_id`, observación por zona y período, telemetría por punto y minuto, salud por ID de CloudEvent). El detalle está en el modelo de datos, sección 1.8.
6. **Códigos legibles**: la memoria asigna el número de `H-`, `INC-` y `EXP-<año>-`. La API del almacén es síncrona y hay 1 instancia de `web`. Cada commit sube la fila de `ola1.counter` al número más alto que usa, en la misma transacción, y nunca la baja. La carga restaura los contadores de la memoria desde la tabla. Las restricciones únicas (`finding.code`, `incident_id`, `(local_year, sequence)`) son la red de seguridad. La migración inserta las filas `finding` e `incident`. La aplicación inserta la fila `export` de un año en la primera exportación de ese año. No se usan objetos `SEQUENCE`: reiniciar un `SEQUENCE` cada año es DDL (modelo de datos, sección 1.5).
7. **Acción de una persona sobre un dato de la ingesta**: la ingesta aplica primero en memoria. Una persona puede ver un hallazgo que la base de datos aún no tiene. Por eso, antes de su transacción, la acción de una persona espera que la cadena de ingesta quede sin trabajo (`idle()`). La espera dura como máximo 5 s (`INGEST_WAIT_MS`). Si el límite vence, el handler responde 503 y la memoria no cambia. No hay reintentos.
8. **Colas de acciones de personas** (`runAction`):
   1. Cada clave tiene su cola: `finding:<id>`, `zones:<pointId>`, `scope:<sub>`, y 1 cola para reglas, 1 para programaciones, 1 para reportes y 1 para exportaciones.
   2. Cada cola ejecuta 1 acción a la vez. Las colas de claves distintas no se esperan.
   3. Cada clave admite como máximo 20 acciones en espera (`MAX_QUEUED_PER_KEY`). La siguiente recibe 429.
   4. Una acción que revisa el alcance por punto lo revisa otra vez dentro de la cola, justo antes de su commit.
   5. Las colas globales (reglas, programaciones, reportes, exportaciones) no tienen cuota por usuario (ver "Pendiente").
9. **Auditoría antes del efecto**: para los comandos PTZ, el video en vivo y los pedidos de evidencia, la entrada de auditoría se confirma ANTES del efecto. Si el commit falla, el handler no envía nada al borde.
10. **Línea de log de auditoría**: el servidor escribe siempre la línea de log de cada entrada de auditoría, con el campo `persisted: true` o `persisted: false`. `persisted: false` indica que el commit falló.

### 4. Confirmación MQTT (PUBACK) después del commit

Comprobado en el código de `mqtt` 5.16.1 (`node_modules/mqtt/build/lib/handlers/publish.js` y `client.js`):

1. Para QoS 1, la librería emite `message` y después llama a `client.handleMessage(packet, callback)`. Envía el PUBACK solo cuando se llama a `callback`. La implementación por defecto llama a `callback` en el acto.
2. El README de la librería documenta `handleMessage` como método para sobrescribir ("Handle messages with backpressure support, one at a time").
3. Decisión: `edge/mqtt.ts` sobrescribe `client.handleMessage`. La ingesta del mensaje y el commit ocurren dentro de esa función. `callback` se llama solo después del commit, o después de un rechazo definitivo del mensaje (mensaje inválido, duplicado o sin punto).
4. La librería procesa 1 paquete a la vez. Mientras `callback` espera, no procesa ningún otro paquete entrante, tampoco el PINGRESP. Con `keepalive` de 30 s, la librería cierra la conexión unos 45 s después (`KeepaliveManager`: ping a los 30 s, corte en el tercer intervalo de 15 s). Esto es el paso 3 del punto 4 de la sección 3.
5. La librería no guarda los mensajes QoS 1 recibidos (`incomingStore` solo se usa con QoS 2). El broker los guarda: con `clean: false` y sesión vigente, MQTT 5 exige que el servidor envíe otra vez cada PUBLISH sin confirmar al reconectar. La sesión dura 3.600 s (`SESSION_EXPIRY_SECONDS`): `edge/mqtt.ts` sube `sessionExpiryInterval` de 600 s a 3.600 s. Mosquitto guarda la sesión hasta 2 días (`persistent_client_expiration`). Mosquitto guarda como máximo 2.000 mensajes en cola por cliente (`max_queued_messages`, `infra/sim/mosquitto.conf`). Ese límite se mantiene y queda documentado (ver "Pendiente").
6. Regla de seguridad del cambio: si la conexión cambió mientras el mensaje se procesaba, no se llama a `callback` de la conexión anterior. Un PUBACK con un `messageId` viejo en la conexión nueva confirmaría otro mensaje.
7. Se retiró la cola local con descarte (`MAX_QUEUED_MESSAGES`). Un mensaje descartado ya estaba confirmado y se perdía. El control de flujo del broker la reemplaza.
8. `receiveMaximum` es 20 (`RECEIVE_MAXIMUM`): el broker envía como máximo 20 mensajes QoS 1 sin confirmar. Coincide con `max_inflight_messages 20` de Mosquitto.
9. Los mensajes QoS 0 (telemetría) no tienen control de flujo del broker. Hasta 64 pueden esperar en la cadena de ingesta (`MAX_PENDING_QOS0`), unos 4,2 MiB como máximo. El mensaje 65 retiene al cliente hasta que termine su paso. No se descarta ninguno.
10. Un mensaje en cuarentena se confirma (sección 3, punto 4): una nueva entrega fallaría igual.

### 5. Acceso a datos y prohibición por lint

1. Kysely genera SQL con parámetros. El driver usa `tedious` con un pool de `tarn`.
2. Configuración de `MssqlDialect` (comprobada en `dist/dialect/mssql/mssql-dialect-config.d.ts` de `kysely` 0.29.9): `tarn: { ...Tarn, options: { min, max } }` y `tedious: { ...Tedious, connectionFactory }`. `validateConnections` queda en `true` (valor por defecto). `resetConnectionsOnRelease` queda en `false`.
3. ESLint prohíbe `sql.raw`, `sql.lit`, `sql.id`, `sql.ref`, `sql.table` y `db.dynamic` fuera de las migraciones. Las plantillas `sql` con valores interpolados se permiten: Kysely los envía como parámetros. Las migraciones usan solo identificadores fijos.
4. Tipos del driver (comprobado en `mssql-driver.js`): Kysely envía un `Date` como `TYPES.DateTime` (precisión de 3,33 ms) y todo texto como `NVarChar`. Por eso:
   - El código no envía objetos `Date`. Envía los instantes como texto ISO 8601 en UTC y la columna es `datetime2(3)`.
   - Toda columna de texto es `nvarchar`. Una columna `varchar` comparada con un parámetro `nvarchar` obliga a convertir la columna y anula el índice.
   - Las columnas de identificadores usan la intercalación `Latin1_General_100_BIN2`: la comparación es exacta, como `===` en JavaScript.
5. Cada fila leída pasa por un esquema Zod antes de entrar al almacén. Una columna JSON se valida con `ISJSON` al escribir y con Zod al leer.

### 6. Roles y privilegios

| Identidad | Contenedor | Permisos |
| --- | --- | --- |
| `gchub_owner` | `db-migrate` (lo usa) y `db-init` (crea el login y sincroniza su contraseña) | Miembro de `db_owner` de la base `gchub`. Ejecuta las migraciones. |
| `gchub_app` | `web` (lo usa) y `db-init` (crea el login) | Miembro del rol `ola1_app`. Sin DDL. |
| `gchub_test_owner` y `gchub_test_app` | `db-test` (los usa) y `db-init` (los crea) | Los mismos permisos, solo en la base de pruebas `gchub_test`. No tienen usuario en `gchub`. |
| `sa` | Solo `mssql` y `db-init` (desarrollo) | Crea las bases de datos, los logins, los usuarios, el rol `ola1_app` y las membresías. |

La base `gchub_test` es solo para los tests de integración (`make test-db`). Sus logins son distintos de los logins de `gchub`: un test que borra datos no puede abrir la base de desarrollo. `gchub_owner` y `gchub_app` no tienen usuario en `gchub_test`.

`db-init` (desarrollo) hace estos pasos, en orden:

1. Crea las bases de datos `gchub` y `gchub_test` con la intercalación `Latin1_General_100_CI_AS_SC_UTF8`. En Azure, la IaC fija la intercalación.
2. Crea los logins y los usuarios de cada base. Antes de ejecutar SQL, rechaza una contraseña con caracteres fuera de letras y dígitos.
3. Agrega el login propietario de cada base al rol `db_owner` de esa base.
4. Crea el rol `ola1_app` si no existe y agrega a ese rol el login de la aplicación de cada base. La membresía necesita el rol antes de la primera migración.

Rol `ola1_app`: la primera migración lo crea solo si no existe. La migración es la dueña de todo `GRANT` y todo `DENY`:

- `SELECT`, `INSERT`, `UPDATE` y `DELETE` sobre el esquema `ola1`.
- `DENY UPDATE, DELETE` sobre `ola1.audit_entry` y `ola1.evidence_export`. La auditoría es solo de inserción. Un `DENY` de objeto gana sobre un `GRANT` de esquema.
- `SELECT` sobre `migration.kysely_migration`, y ningún otro permiso sobre el esquema `migration`. `web` lee esa tabla al arrancar para comprobar la versión del esquema (sección 9). El comando de migración aplica este `GRANT` después de cada ejecución correcta, porque el migrador crea su tabla antes de la primera migración.
- Ningún permiso sobre `migration.kysely_migration_lock`.

Regla para una tabla nueva: el `GRANT` es de esquema, así que una tabla nueva queda con DML completo. Un test de integración compara los permisos reales de cada tabla con una matriz declarada (DML completo o solo inserción). Una tabla sin clasificar hace fallar el test.

Motivo de `db_owner` para `gchub_owner`: el migrador de Kysely toma un bloqueo con `sp_getapplock @DbPrincipal = 'dbo'` (`mssql-adapter.js`). La documentación de `sp_getapplock` exige que el llamador sea miembro de ese principal, de `dbo` o de `db_owner`. `db_owner` es un rol de la base de datos, no del servidor.

Reglas:

- `web` nunca recibe la contraseña de `gchub_owner` ni la de `sa`. Cada contenedor recibe solo sus variables (ADR 0010).
- Las migraciones no crean usuarios ni logins. El usuario depende del entorno: login SQL en desarrollo (`db-init`), usuario contenido de Entra ID en Azure (`CREATE USER ... FROM EXTERNAL PROVIDER`, por IaC).

### 7. TLS

- Siempre `encrypt: true` y `trustServerCertificate: false`. AGENTS.md sección 6 prohíbe desactivar la verificación TLS.
- En Azure SQL Database, el certificado público del servicio se valida con las CA del sistema.
- `encrypt: 'strict'` (TDS 8.0) queda como mejora posterior. No se verificó con la imagen de desarrollo.

CA de desarrollo, propia de SQL Server. No usa la PKI del simulador (`infra/compose.sim.yaml`):

1. El servicio de inicio `mssql-tls` (`infra/compose.yaml`) usa la misma imagen de SQL Server, que trae `openssl`. Se ejecuta sin red.
2. Escribe el volumen `mssql-tls`:
   - `ca/ca.crt`: certificado público de la CA.
   - `ca-private/ca.key`: llave de la CA. Solo `mssql-tls` la monta.
   - `server/server.crt` y `server/server.key`: certificado de `mssql`. La llave pertenece al uid 10001 con modo `0600`.
3. `infra/mssql/mssql.conf` fija `tlscert`, `tlskey`, `tlsprotocols = 1.2` y `forceencryption = 1`.
4. El healthcheck y `db-init` usan `sqlcmd -N` con `SSL_CERT_FILE`, sin `-C`.
5. `web` y `db-migrate` confían en `/mssql-tls/ca.crt` (`NUXT_DATABASE_CA_FILE` y `DATABASE_CA_FILE`) con `cryptoCredentialsDetails.ca` de `tedious`. El nombre del servidor es `mssql`.

```text
Afirmación: mssql exige TLS con el certificado de la CA de desarrollo, y el cliente verifica la CA y el nombre.
Prueba:     proyecto de Compose de prueba de la tarea de infraestructura (2026-11-24): log del servidor y 3 logins.
Resultado:  log: certificado "successfully loaded for encryption".
            login con la CA y el nombre mssql: correcto.
            login sin la CA: "certificate verify failed: unable to get local issuer certificate".
            login con otro nombre de host: "subject name does not match host name".
Captura:    no aplica
Veredicto:  VERIFICADO (por la tarea de infraestructura; este ADR registra el resultado)
```
- SEG-03 (cifrado en reposo con AES-256): en Azure SQL Database lo cubre TDE, activo por defecto. En desarrollo no aplica (datos simulados).

### 8. Migraciones

1. El migrador de Kysely aplica las migraciones. Las migraciones son archivos TypeScript con un proveedor estático (sin lectura de carpetas en tiempo de ejecución).
2. Comprobado en `migrator.js` y `mssql-adapter.js`: con SQL Server, el migrador ejecuta todas las migraciones pendientes en 1 transacción (`supportsTransactionalDdl: true`). Toma un bloqueo de sesión con `sp_getapplock`. Crea el esquema `migration` si no existe.
3. Solo el contenedor `db-migrate` ejecuta las migraciones, con `gchub_owner`. `web` nunca migra.
   - En desarrollo, `db-migrate` usa el target `dev` de la imagen de `web` y ejecuta `pnpm --filter web db:migrate`.
   - El Dockerfile de `web` tiene también un target `migrate` para el pipeline de despliegue.
4. Reglas de compatibilidad con Azure SQL Database (comprobadas en "T-SQL differences between SQL Server and Azure SQL Database"):
   - Sin `USE`, sin nombres de 3 o 4 partes, sin `CREATE LOGIN`, sin SQL Server Agent, sin permisos de servidor, sin CLR.
   - Una sentencia que debe ir sola en su lote (`CREATE SCHEMA`, `CREATE VIEW`, `CREATE TRIGGER`) va en su propia llamada de Kysely.
   - Sin `ALTER DATABASE` dentro de una migración: no se puede ejecutar en una transacción.
5. Cada migración tiene un test de integración: aplica desde una base vacía, y la segunda ejecución no cambia nada.

### 9. Arranque

1. `web` conecta con la base de datos.
2. `web` compara la última migración aplicada con la última migración que conoce. Si no coinciden, no carga datos y `/api/health` informa `db: error`.
3. En desarrollo, `web` importa la semilla si corresponde (sección 10).
4. `web` carga el almacén y el estado de las personas desde la base de datos. La ventana es de 62 días. Cada colección respeta `STORE_LIMITS`.
5. `web` marca el almacén como listo. `ola1Data()` ya espera ese estado.
6. `web` inicia la ingesta MQTT.

En producción, `web` no inicia sin la configuración de la base de datos (`ola1-guard.ts`).

### 10. Semilla

1. La semilla se importa a la base de datos 1 sola vez, solo en desarrollo. Producción nunca la carga (`ola1-guard.ts` lo impide, como hoy).
2. La tabla `ola1.seed_import` registra la importación. Si tiene una fila, la aplicación no importa otra semilla. `make reset` borra el volumen y permite otra importación.
3. Se retira la recarga de la semilla cada 30 s (ADR 0020, `startSeedLoader`). Un paquete nuevo del simulador ya no reemplaza el almacén.
4. La importación usa `gchub_app` y las mismas funciones de escritura que la aplicación. Cada fila lleva `source = 'seed'`.

### 11. Tests

1. **Unitarios** (los 494 tests actuales): usan una implementación nula del puerto de persistencia (`Ola1Persistence`). Siguen cargando `fixtures/seed` en memoria. No necesitan SQL Server.
2. **Falla del puerto**: cada handler de escritura tiene un test. Si el puerto falla, el handler responde 500 y la memoria no cambia.
3. **Integración** (`*.db.spec.ts`, `vitest.db.config.ts`, `make test-db`, job `web-db` de CI): SQL Server real, imagen fijada por digest. La suite existe y cubre:
   - Migraciones: aplican desde una base vacía, y la segunda ejecución no cambia nada.
   - Privilegios, con una matriz de permisos por tabla. Una tabla sin clasificar hace fallar el test.
   - Esquema igual a los tipos de TypeScript.
   - Restricciones: claves, únicos, `CHECK` y claves foráneas.
   - Contadores bajo concurrencia.
   - Aislamiento de la base de pruebas: sus logins no abren `gchub`.
   - Ida y vuelta por cada tipo de cambio.
   - Paridad: semilla → SQL → carga es igual a la memoria, y las vistas coinciden.
   - Idempotencia: una entrega repetida no duplica datos.
   - Atomicidad: una falla a mitad de un commit no deja filas.
   - Auditoría de solo inserción.
   - Inyección: los valores con comillas y SQL llegan como datos.
4. **Paridad** (la prueba principal): semilla congelada → importar → cargar. El almacén cargado es igual al almacén que se construye directo desde la semilla.
5. Los tests de integración cubren también las fechas del cambio de hora de Chile (plan, sección 5.2).

## Consecuencias

Positivas:

- Las decisiones, la auditoría, los alcances, las zonas y la secuencia `EXP-` sobreviven a un reinicio. Se cumplen SEG-04, DAT-02, DAT-03 y DAT-11.
- El código `EXP-<año>-<secuencia>` ya no se repite después de un reinicio (riesgo residual del ADR 0021).
- El ID `INC-` ya no se calcula por conteo. Hoy dos incidentes pueden recibir el mismo ID.
- Las vistas y el contrato de API no cambian.

Negativas:

- `make dev` sube 4 contenedores más: `mssql` (permanente), y `mssql-tls`, `db-init` y `db-migrate` (terminan al cumplir su tarea). El límite de memoria de `mssql` es 2.560 MiB. La imagen es solo `amd64`.
- Cada acción de una persona espera 1 transacción. Cada mensaje del borde espera 1 transacción antes del PUBACK. La ingesta procesa 1 mensaje a la vez.
- Si la base de datos falla más de 3.600 s, el broker borra la sesión y sus mensajes. Si la cola pasa de 2.000 mensajes, Mosquitto descarta los nuevos. Esos datos se pierden.
- El estado se acumula en desarrollo. Para volver a un historial nuevo, usa `make reset`.
- Una acción de una persona espera que la ingesta quede sin trabajo. Con la base de datos lenta, la acción puede responder 503 (sección 3, punto 7).

## Alternativas descartadas

- **Repositorio asíncrono completo (leer desde SQL en cada petición).** Cambia las 97 funciones síncronas de lectura y los cálculos de cada pantalla. Es la etapa siguiente, no la primera.
- **Drizzle ORM 1.0.** El soporte de SQL Server está solo en la línea 1.0, que hoy es una RC (`1.0.0-rc.6`). La versión estable (`0.45.4`) no tiene SQL Server.
- **Driver `mssql` sin constructor de consultas.** Escribir SQL a mano en cada consulta aumenta el riesgo de concatenar datos (AGENTS.md 5.4). Kysely da tipos y parámetros. `mssql` también usa `tedious` y `tarn`.
- **Prisma.** `@prisma/engines` ejecuta un script `postinstall` y descarga binarios. Choca con `strictDepBuilds` y `allowBuilds` (AGENTS.md sección 7) y agrega un motor nativo.

## Pendiente

- Autenticación con Entra ID: `tedious` tiene `authentication.type = 'azure-active-directory-default'` (comprobado en `lib/connection.d.ts`). La configuración queda diseñada. Queda `SIN VERIFICAR` hasta tener un entorno de Azure. En desarrollo se usa un login SQL.
- Región de Azure SQL Database en Chile (ARQ-06, ARQ-07): confirmar antes de producción.
- Purga de retención de 60 días (DAT-04, DAT-06): necesita un ADR propio, un rol con `DELETE` limitado y una entrada de auditoría por purga.
- Respaldos y recuperación (ARQ-12): punto de restauración de Azure SQL Database, RPO y RTO.
- Lecturas por SQL y varias instancias de `web`.
- Página de auditoría (P9) paginada desde SQL. Hoy muestra las 5.000 entradas más nuevas. La base de datos las guarda todas.
- Migraciones en el pipeline de despliegue de producción (IaC de Azure). El target `migrate` del Dockerfile ya existe. Falta publicar la imagen `migrate` y definir el pipeline.
- Licencia: el contenedor exige `ACCEPT_EULA=Y`. La edición Developer es solo para desarrollo y pruebas. Nunca se usa en producción.
- Límite de la cola de Mosquitto: 2.000 mensajes por cliente (`max_queued_messages`). Medir si alcanza para una falla de la base de datos de 3.600 s con 10 puntos. Para el broker de producción, definir el valor con BHP Technology.
- Espera de una acción de una persona (sección 3, punto 7): el valor es 5 s. Medir con `make sim-e2e` si alcanza con la base de datos lenta.
- Cuarentena: deja solo una línea de log (`edge_message_quarantined`). No hay tabla de mensajes rechazados. Un mensaje en cuarentena se pierde.
- Mosquitto guarda como máximo 2.000 mensajes en cola mientras la ingesta está detenida. La telemetría QoS 0 de ese período se pierde.
- Las colas globales (reglas, programaciones, reportes, exportaciones) no tienen cuota por usuario. Una persona puede llenar los 20 lugares de una cola.
- Publicar la imagen `migrate`.
- La ejecución real del job `web-db` en CI aún no se vio.
- Rendimiento con un historial completo de 60 días: no se midió. Con la semilla congelada, la importación de 10.425 cambios tarda de 3 s a 14 s y la carga tarda unos 0,5 s.

## Relación con otros ADR

- ADR 0004: la imagen de SQL Server usa tag y digest.
- ADR 0006: las 3 dependencias respetan la cuarentena de 7 días.
- ADR 0009 (reemplazado): este ADR reutiliza su patrón de un rol de migración y un rol de ejecución por servicio.
- ADR 0010: `mssql`, `db-init` y `db-migrate` reciben solo sus variables.
- ADR 0013: este ADR resuelve su "Pendiente". El servicio de IA sigue retirado.
- ADR 0018: la confirmación QoS 1 ocurre después del commit (sección 4).
- ADR 0020: el almacén deja de ser la fuente durable y pasa a ser el modelo de lectura. La semilla se importa 1 vez.
- ADR 0021: la secuencia `EXP-<año>-` y el registro de exportaciones pasan a la base de datos.
- ADR 0024: el contrato v2 cambia los ID y los roles de cámara. El esquema no tiene `CHECK` sobre esos valores (modelo de datos, sección 1.4).

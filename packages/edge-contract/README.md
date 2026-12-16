# @gchub/edge-contract

ESTADO: **borrador v0, contrato v2 (cámaras por rol)**. ADR 0018, ADR 0020 y ADR 0024.

`CONTRACT_VERSION` es 2 desde el ADR 0024. La versión 2 cambia los ID de cámara y el campo `kind`. No es compatible con la versión 1. Los temas usan el prefijo `gchub/v2`. `CONTRACT_REVISION` (`'2.0'`) registra la revisión dentro de la versión.

## Propósito

Este paquete define los mensajes de la interfaz I2 (borde y nube).
El simulador (`apps/simulator`) lo usa como borde simulado.
La aplicación web (`apps/web`) lo usará para la ingesta.
El paquete no tiene build. Los consumidores importan el código TypeScript de `src/`.
Fuente de la propuesta: `docs/simulador/02_propuesta_protocolo_seguridad.md`.

## Temas MQTT

Prefijo: `gchub/v2/{pointId}`. `{name}` es `ptz`, `live.start`, `live.stop`, `snapshot`, `config.apply` o `evidence.fetch`.

| Tema | Sentido | QoS | Retenido | Mensaje |
| --- | --- | --- | --- | --- |
| `…/state` | Borde → nube | 1 | Sí | `edgeState` o `will` |
| `…/inventory` | Borde → nube | 1 | Sí | `inventory` (0.2) |
| `…/obs` | Borde → nube | 1 | No | `observations` (0.2) |
| `…/evt/finding` | Borde → nube | 1 | No | `finding` |
| `…/evt/evidence` | Borde → nube | 1 | No | `evidenceManifest` |
| `…/evt/health` | Borde → nube | 1 | No | `health` |
| `…/tel` | Borde → nube | 0 | No | `telemetry` |
| `…/cmd/{name}/req` | Nube → borde | 1 | No | Comando (`ptz`, `live.start`, `live.stop`, `snapshot`, `config.apply`, `evidence.fetch`) |
| `…/cmd/{name}/res` | Borde → nube | 1 | No | Respuesta del comando |
| `…/cfg/zones` | Nube → borde | 1 | Sí | `zonesConfig` |
| `…/cfg/rules` | Nube → borde | 1 | Sí | `rulesConfig` |
| `…/cfg/ack` | Borde → nube | 1 | No | `cfgAck` |
| `…/cfg/release` | Nube → borde | 1 | Sí | `releaseConfig` (2.1), firmado con la llave de versiones |
| `…/evt/update` | Borde → nube | 1 | No | `updateStatus` (2.1) |

## Reglas

### IDs

- Punto: `P-01` a `P-99`. Cámara: `P-01-PAN-1` a `P-01-PAN-8` o `P-01-PTZ-1` a `P-01-PTZ-8`. Zona: `Z-P01-ACC`.
- Las expresiones regulares son las de `apps/web/layers/tower/shared/tower.ts`. El paquete las copia.
- Un borde solo publica en los temas de su punto. El `source` de un mensaje debe coincidir con el tema (`expectedSource`).

### Sobre y tamaño

- Cada mensaje es un evento CloudEvents 1.0 en JSON, con las extensiones `seq` y `sentat`.
- El tamaño máximo es 64 KiB. `parseEvent` lo comprueba antes de `JSON.parse`.
- Todo esquema es `z.strictObject`. Un campo desconocido invalida el mensaje.

### Tres horas

| Hora | Quién la pone | Cuándo |
| --- | --- | --- |
| `capturedAt` (en `data`) o `time` (en el sobre) | Borde | En la captura |
| `sentat` | Borde | En el envío |
| `receivedAt` | Nube | En la recepción. No viaja en el mensaje. |

La latencia de KPI-15 es `receivedAt − capturedAt`. La nube marca un desfase de reloj mayor que el límite.

### Duplicados y orden

- La clave de duplicado es `source` + `id`. Un reintento usa el mismo `id`. Usa `SeenSet`.
- `seq` crece por `source`. Usa `SequenceGapDetector` para ver huecos y mensajes fuera de orden.
- `seq` 0 queda reservado para el mensaje Will. El detector lo ignora.

### Comandos

- La nube firma cada comando con un JWS detached (EdDSA, Ed25519). Va en la propiedad de usuario MQTT `jws`.
- La firma cubre el JSON canónico del evento completo.
- El comando vence en 300 s como máximo después de su hora `time`. Message Expiry de MQTT: 10 s.
- El borde rechaza un `jti` repetido (`ReplayGuard`). Si la memoria se llena, rechaza (falla cerrado).
- El borde acepta un desfase de reloj de 30 s por defecto.
- La respuesta usa `requestId` igual al `id` del evento del comando.
- Todo comando lleva `issuedBy` (`sub` y nombre del usuario) y `reason`. El borde los registra.
- `live.start` lleva `publishPath` (`live/<sessionId>`) y `publishToken` (credencial de un solo uso, base64url, 32 a 128 caracteres). No registres el token en logs. El host del relé está en la configuración del borde, nunca en el comando (ADR 0019).
- `live.start` lleva también `sessionExpiresAt`. El borde detiene el publicador a esa hora, aunque no llegue `live.stop`.
- La respuesta de `snapshot` lleva `anonymized: true`. El borde sube el JPEG después por HTTPS. La nube compara el tamaño y la suma con la respuesta.

### Signos del PTZ

- El paneo está en grados. Un valor positivo gira a la derecha.
- La inclinación es la elevación en grados. Un valor positivo sube la vista y uno negativo la baja.
- Es la misma convención de ONVIF y del campo `tiltDeg` de la aplicación.

### Evidencia

- El hallazgo viaja primero, con los descriptores (suma SHA-256 y tamaño).
- El clip sube después por HTTPS. El borde publica el manifiesto en `…/evt/evidence`.
- Decisión del borrador v0: el manifiesto es un mensaje propio, no una actualización del hallazgo.
- Pendiente: la firma del manifiesto. Hoy lo protegen mTLS y la ACL.

### Inventario

- `inventory` describe el punto: nombre, frente, activación (`operating`, `not_activated`, `maintenance`, `relocating`), ubicación, versiones, cámaras, zonas aplicadas y un plano opcional.
- Es un mensaje retenido (QoS 1). El borde lo publica al conectar y cuando algo cambia. Un punto no activado publica solo inventario y estado.
- Límites: de 1 a 8 cámaras (al menos 1 `panoramic`), 16 presets por cámara, 20 zonas (3 a 32 vértices), 80 elementos de plano (2 a 24 puntos). Las coordenadas están en metros, en el marco local del punto.
- El mensaje completo debe caber en 64 KiB. Redondea las coordenadas a 0,01 m. Un caso máximo realista (8 cámaras, 6 de ellas PTZ con 16 presets, 6 zonas de 32 vértices, 60 elementos de 24 puntos) ocupa 34,8 KiB. El test `inventory.spec.ts` lo comprueba.
- Cada cámara tiene un `role`: `panoramic` (fija, sin PTZ) o `ptz`. El `code` es `PAN-n` o `PTZ-n`, con n de 1 a 8.
- Reglas entre campos, solo en Zod (el JSON Schema no las expresa; el borde Python debe aplicarlas): `cameraId` termina en `code`. El prefijo de `code` concuerda con `role` (`PAN` con `panoramic`, `PTZ` con `ptz`). El bloque `ptz` es obligatorio con `role: ptz` y está prohibido con `role: panoramic`. Hay al menos 1 cámara `panoramic`. Los `cameraId` no se repiten. Las zonas y sus cámaras pertenecen al punto.

### Observaciones

- `observations` lleva los conteos EPP de una zona en un período cerrado de 1 a 60 min: `observations`, `compliant`, `noHelmet`, `noVest` y `dataGap`.
- `compliant` es menor o igual que `observations`. `noHelmet` + `noVest` es menor o igual que `observations` x 2.
- Es el denominador del cumplimiento EPP (IND-03). QoS 1, no retenido.

### Evidencia bajo demanda

- El comando `evidence.fetch` pide la foto (`thumbnail`) o el clip (`clip`) de un hallazgo (`findingId`). Va firmado como los otros comandos.
- La respuesta lleva `kind`, `sha256`, `bytes`, `frame` y `durationMs` (solo clip). El borde sube el archivo después por la subida de evidencia (HTTPS). La nube compara tamaño y suma.
- Códigos de error nuevos: `not_found` (el borde no tiene ese hallazgo) y `gone` (la retención venció).
- Equivalente en el mundo real: el borde guarda la evidencia y la nube la pide cuando un usuario abre el hallazgo.

### Cambios de la revisión 2.1 (actualización del borde, ADR 0028)

- `CONTRACT_REVISION` pasa de `2.0` a `2.1`. El cambio es compatible: un borde o una nube de la revisión 2.0 sigue válido. La ACL del broker suma `cfg/release` (escribe la nube, lee el borde) y `evt/update` (escribe el borde).
- `cfg/release`: versión deseada del punto (software y modelo, con nombre de archivo, SHA-256 y tamaño), condiciones (`minBatteryPct`, `notBefore`) y `sequence`.
- `signRelease` y `verifyRelease`: JWS separado con `typ: gchub-release+jws` y una llave de versiones distinta de la llave de comandos. Sin vencimiento: el mensaje es retenido. El borde rechaza una `sequence` que no es mayor que la última aceptada.
- `evt/update`: fase de la versión en el borde (`received` a `applied`, `rolled_back`, `rejected` o `failed`), avance y código de error. El código de error existe solo en `rolled_back`, `rejected` y `failed`.
- El borde descarga los archivos con `GET /api/edge/v1/releases/{releaseId}/artifacts/{name}` (Bearer de subida, `X-Point-Id`, `Range` para reanudar).
- El zoom PTZ (`zoomRange` del inventario y `position.zoom` de la respuesta `ptz`) sube de 30 a 40, por la PTZ Dahua SD8A840 del carro H0.

### Cambios de la versión 2

- `CONTRACT_VERSION` pasa de 1 a 2. El prefijo de los temas pasa de `gchub/v1` a `gchub/v2`. La ACL del broker (`infra/sim/mosquitto.acl`) cambia en el mismo PR.
- El ID de cámara pasa a `^P-\d{2}-(?:PAN|PTZ)-[1-8]$`. La cámara `TOP` desaparece.
- `inventory.cameras[].kind` (`ptz_ai`, `top_ptz`) se renombra a `role` (`panoramic`, `ptz`). `CAMERA_KINDS` y `CAMERA_CODES` se reemplazan por `CAMERA_ROLES` y `CAMERA_CODE`.
- `inventory.cameras` tiene de 1 a 8 cámaras, con al menos 1 `panoramic`. Antes aceptaba 0 cámaras.
- Un comando `ptz` a una cámara `panoramic` recibe `status: rejected` con `errorCode: unsupported`.
- Los tipos de evento CloudEvents (`cl.gchub.edge.*.v1`) no cambian.

### Cambios de la revisión 0.2

- Mensajes nuevos: `inventory`, `observations`. Comando nuevo: `evidence.fetch`.
- `finding`: campos opcionales `location`, `groupSize`, `modelVersion`, `rulesVersion`.
- `telemetry`: campos opcionales `linkTxKb`, `storageUsedPct`, `uptimeSec`, `cpuPct`, `gpuPct`, `framesVideo`, `framesAnalyzed`, `inferenceMs`.
- `health`: sin cambios. Los componentes `link`, `energy` y `edge` ya llevan los motivos `link_degraded`, `battery_low`, `edge_overheat` y `edge_restart`.
- Compatibilidad de tipos: `COMMAND_NAMES` y `CommandName` siguen con los 5 comandos de la revisión 0.1. `ALL_COMMAND_NAMES` y `AnyCommandName` incluyen `evidence.fetch`. `parseTopic` entrega `command` en todo tema de comando. Entrega `name` solo para los 5 comandos antiguos.
- La ACL del broker (`infra/sim/mosquitto.acl`) debe permitir al borde publicar en `…/inventory` y `…/obs`.

### Privacidad

- Ningún mensaje tiene un campo con la identidad de una persona.
- Ningún mensaje tiene un ID de seguimiento por persona.
- Un hallazgo siempre trae `anonymized: true` y `anonymizedAt: 'edge'`.
- Una prueba comprueba que `personId` y `trackId` se rechazan.
- `observations` lleva solo conteos. No tiene campo para un identificador y rechaza `personId`, `trackId` e `ids`.
- `finding.groupSize` es un número anónimo de personas, no una lista.
- Excepciones acotadas (ADR 0034). Siguen sin ID de persona ni de seguimiento, y esperan validación con el dueño de la torre y el cliente antes de producción:
  - `finding.path` (opcional): recorrido de la única persona del hallazgo, solo durante el episodio, en píxeles de `frame`. Hasta 600 puntos `{ at, x, y }`. El borde lo envía con el hallazgo cerrado.
  - `observations.occupancy` (opcional): conteos anónimos por celda de una grilla de hasta 64 x 64 sobre el cuadro de una cámara. Sin ID, sin recorrido y sin tiempo dentro del período.

## Semilla de desarrollo (`seed`)

SOLO DESARROLLO. No es parte del protocolo borde-nube. Un borde real nunca la envía. En desarrollo, la aplicación la importa 1 vez a SQL Server (ADR 0025).

Una semilla es una carpeta que un simulador escribe y la aplicación lee una vez para llenar la base de datos de desarrollo. Representa lo que tendría la base de datos después de 1 mes de operación.

- Import: `import { seed } from '@gchub/edge-contract'`.
- `manifest.json` (`seed.seedManifestSchema`): `seedVersion` 1, `generatedAt`, `now`, `windowDays` (1 a 60), `seed`, `timeZone` (`America/Santiago`), `points`, `counts` y `complete`.
- El escritor guarda `complete: true` al final. La aplicación espera ese valor (`seed.isSeedReady`).
- Archivos NDJSON (un objeto JSON por línea). Lista y esquemas en `seed.seedFiles`:

| Archivo | Esquema | Contenido |
| --- | --- | --- |
| `inventory.ndjson` | `seedInventorySchema` | Datos del mensaje `inventory`, una línea por punto |
| `findings.ndjson` | `seedFindingSchema` | Datos del mensaje `finding` más `detectedAt`, `publishedAt`, `queuedLocally`, `evidenceComplete`, `review` y `preserved` |
| `observations.ndjson` | `seedObservationsSchema` | Datos del mensaje `observations`, un bloque por hora y zona |
| `outages.ndjson` | `seedOutageSchema` | Cortes: `pointId`, `start`, `end`, `cause`, `note` |
| `telemetry.ndjson` | `seedTelemetrySchema` | `pointId` más datos de `telemetry` |
| `incidents.ndjson` | `seedIncidentSchema` | Incidencias, con los nombres de campo de la aplicación |
| `maintenance.ndjson` | `seedMaintenanceSchema` | Mantenciones |
| `audit.ndjson` | `seedAuditSchema` | Auditoría |
| `health.ndjson` (opcional) | `seedHealthSchema` | `pointId` más datos de `health` |
| `scopes.ndjson` (opcional) | `seedScopeSchema` | Alcance inicial de desarrollo de un usuario: `sub` y `pointScope` (`'all'` o de 1 a 10 puntos distintos) |

- Límites: una línea tiene 16 KiB como máximo (64 KiB en `inventory`, 1 KiB en `scopes`). Cada archivo tiene un máximo (`seedFiles[].maxBytes`): `inventory` 1 MiB, `findings` 32 MiB, `observations` 64 MiB, `telemetry`, `audit` y `health` 16 MiB, `incidents` 4 MiB, `outages` 2 MiB, `maintenance` 1 MiB, `scopes` 64 KiB. `scopes.ndjson` tiene además un máximo de 100 líneas (`seedFiles[].maxLines`, `SEED_MAX_SCOPES`). `manifest.json` tiene 8 KiB.
- `scopes.ndjson` es la única fuente de un alcance en la semilla. La aplicación nunca lee un alcance desde el texto de `audit.ndjson`. Aplica la línea solo como alcance inicial de desarrollo: cada punto debe existir en el inventario, la línea no amplía el alcance por defecto de la aplicación y un alcance que fija un administrador gana.
- `manifest.counts.scopes` es opcional, como `counts.health`.
- `seed.parseSeedLine(schema, line, maxBytes?)` no lanza errores. Devuelve `{ ok: true, value }` o `{ ok: false, reason, issues }`. Los `issues` llevan rutas y mensajes, nunca valores.
- `seed.seedLine(schema, record, maxBytes?)` valida y serializa una línea (sin salto de línea). Lanza `RangeError` si el registro es inválido.
- `seed.parseSeedManifest(text)` valida el manifiesto.
- `finding` y `review` usan los mismos valores literales que `shared/tower.ts` de la aplicación. El paquete los copia.
- El historial no lleva campo de latencia: la aplicación la calcula con `detectedAt` y `publishedAt`.
- PRIVACIDAD: los revisores y los actores son usuarios de la aplicación (usuarios de prueba del IdP de desarrollo), nunca trabajadores. Ningún esquema tiene un identificador de trabajador.

## JSON Schema

El archivo `schema/edge-contract.schema.json` describe el contrato actual (revisión 0.2) para un borde que no use TypeScript, por ejemplo Python.

- Contenido: `messages` (`state`, `inventory`, `observations`, `finding`, `evidenceManifest`, `health`, `telemetry`, `zonesConfig`, `rulesConfig`, `cfgAck`), `commands` y `responses` (6 comandos). Cada esquema describe el `data` del evento.
- Fuera del archivo: el sobre CloudEvents y la semilla de desarrollo (`seed`).
- No edites el archivo a mano. Lo genera `src/json-schema.ts` desde los esquemas Zod.
- El test `src/json-schema.spec.ts` compara el archivo con los esquemas Zod. Si cambias un esquema y no regeneras el archivo, `pnpm test` falla.
- Para regenerarlo: `pnpm --filter @gchub/edge-contract exec vitest run src/json-schema.spec.ts -u`. Haz commit del archivo.
- LÍMITE: las reglas `refine` y `superRefine` existen solo en Zod. Ejemplos: `min` menor o igual que `max`, IDs duplicados, coherencia entre `status`, `errorCode` y `result`, y los conteos de `observations`. El borde Python debe aplicarlas en su código.
- LÍMITE: el archivo se genera con `io: 'input'` y `unrepresentable: 'any'`. Un esquema que JSON Schema no puede expresar queda como `{}`.
- La validación completa de ejemplos con un validador de JSON Schema queda en el lado Python (librería `jsonschema`). Este paquete no agrega esa dependencia.

## Uso

```ts
import { buildTopic, makeEvent, MESSAGE_TYPES, edgeSource, findingSchema, parseEvent, findingEventSchema } from '@gchub/edge-contract'
```

Agrega `"@gchub/edge-contract": "workspace:*"` a las dependencias del consumidor.

## Cómo cambiar el contrato

1. Escribe un ADR que describa el cambio.
2. Cambia el esquema en `src/messages.ts` y los tests.
3. Cambia `asyncapi.yaml`. El test `asyncapi.spec.ts` comprueba los temas y los valores.
4. Si el cambio rompe la compatibilidad, sube `CONTRACT_VERSION` y el prefijo del tema (`gchub/v2`).
5. Si el cambio solo agrega un campo opcional, no subas la versión. Documenta el cambio en el ADR.
6. Ejecuta `pnpm --filter @gchub/edge-contract lint`, `typecheck` y `test`.

## Comandos

| Tarea | Comando |
| --- | --- |
| Lint | `pnpm --filter @gchub/edge-contract lint` |
| Type check | `pnpm --filter @gchub/edge-contract typecheck` |
| Tests | `pnpm --filter @gchub/edge-contract test` |

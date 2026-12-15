# 0018. Protocolo entre el borde y la nube: MQTT 5 con mTLS, comandos firmados y evidencia por HTTPS

- Estado: Aceptada para el simulador. Contrato en borrador v0 (`CONTRACT_VERSION` 1). Pendiente de aprobación de BHP Technology para producción (INT-02).
- Fecha: 2026-11-12
- Modificada por [0024](0024-camaras-por-rol.md): cámaras por rol y contrato v2.
- Nota del 2026-11-24: el ADR [0025](0025-sql-server-con-kysely-y-almacen-de-lectura.md) cambia la sesión de la nube de 600 s a 3.600 s (sección 4 del ADR 0025).
- Alcance: paquete `packages/edge-contract`, borde simulado (`apps/simulator/src/edge`), ingesta de la aplicación (`apps/web/layers/ola1/server/edge`) y broker de desarrollo (`infra/sim`). Fases 2 a 6 del simulador.

## Contexto

El sistema tiene 2 interfaces:

| Interfaz | Entre | Protocolos | Quién la define |
| --- | --- | --- | --- |
| I1 | Cámara y borde, en la red local del punto | RTSP y ONVIF | La norma (HW-04) |
| I2 | Borde y nube | Esta decisión | GC-HUB propone. BHP Technology aprueba (INT-02). |

- La nube nunca habla con una cámara. La aplicación habla con el borde por I2. El borde habla con las cámaras por I1.
- El borde abre todas las conexiones. El punto no tiene puertos de entrada.
- Hoy no hay cámaras, borde ni red de faena. El simulador (ADR 0016) implementa las 2 interfaces.
- Esta decisión describe lo que existe en el código. El borrador original está en `docs/simulador/02_propuesta_protocolo_seguridad.md`. Su última sección lista las diferencias.

Requerimientos que limitan la elección:

| ID | Requerimiento | Efecto en el protocolo |
| --- | --- | --- |
| ARQ-19 | Interfaces abiertas: MQTT, HTTPS, TLS 1.2 o superior y API REST | MQTT 5, HTTPS y TLS 1.3 |
| ARQ-16 | Sin diseños cerrados ni muy dependientes de un componente propietario | Normas abiertas: MQTT, CloudEvents, JWS |
| ARQ-13 | Secretos, certificados, tokens y llaves bajo gestión segura | Certificado por borde. Llaves fuera del código. |
| PRI-03 | La anonimización se aplica en el borde | Todo hallazgo y todo snapshot traen `anonymized: true` |
| PRI-04 | Sin identificar personas por nombre | El contrato no tiene campos de personas |
| SEG-04 | Registro auditable de accesos y eventos | Cada comando lleva `issuedBy` y queda en la auditoría de los 2 lados |
| KPI-15 | Latencia de hallazgos críticos: 95 % en 0 a 2 min desde la captura | 3 horas por mensaje. El borde guarda en disco y reenvía. |
| TBD-10 | Cómo se mide la latencia con el enlace caído | La hora de captura la pone el borde. La nube la compara con su hora de recepción. |
| DAT-08 | Gestión de errores, duplicados e interrupciones | Duplicados por `source` + `id`. Huecos por `seq`. |
| HW-04 | Cámaras con ONVIF y RTSP | I1 usa ONVIF y RTSP. Solo el borde los habla. |

## Decisión

### 1. Transporte e identidad

| Tema | Decisión |
| --- | --- |
| Protocolo | MQTT 5 sobre TLS 1.3, con autenticación mutua (mTLS). El borde y la nube son clientes del broker. |
| Broker de desarrollo | Eclipse Mosquitto 2.1.2, puerto 8883 (`infra/sim/mosquitto.conf`). Publicado solo en `127.0.0.1`. |
| TLS | `tls_version tlsv1.3`, `require_certificate true`. Los 2 clientes verifican el certificado del broker. |
| Identidad del borde | Un certificado X.509 por borde. CN = ID del punto (`P-01`). |
| Identidad de la nube | Un certificado con CN `cloud`. |
| Usuario del broker | `use_identity_as_username true`: el CN del certificado es el usuario. |
| ACL del broker | Deniega por defecto (`infra/sim/mosquitto.acl`). Ver la tabla siguiente. |
| Tamaño máximo | 64 KiB por mensaje. `message_size_limit 65536` en el broker y `parseEvent` en el código. |
| Sesión | `clean: false`. Sesión del borde: 3600 s. Sesión de la nube: 600 s (3.600 s desde el ADR 0025). |
| Keepalive | Borde: 10 s. Nube: 30 s. |
| Reconexión | Espera exponencial con jitter. La nube usa 1 s a 30 s. |
| PKI de desarrollo | El servicio `pki` crea una CA privada y los certificados. Curva `prime256v1`, vida de 30 días. Las llaves no entran en git. |
| Llave de comandos | Ed25519. La llave privada está solo en la carpeta `cloud`. El borde recibe solo la pública. |

ACL por identidad del certificado:

| Identidad | Escribe | Lee |
| --- | --- | --- |
| `cloud` | `gchub/v1/+/cmd/+/req`, `gchub/v1/+/cfg/zones`, `gchub/v1/+/cfg/rules` | `gchub/v1/#` |
| Borde (`%u` = CN) | `gchub/v1/%u/` con `state`, `evt/finding`, `evt/evidence`, `evt/health`, `tel`, `cmd/+/res`, `cfg/ack` | `gchub/v1/%u/` con `cmd/+/req`, `cfg/zones`, `cfg/rules` |

El paquete `@gchub/edge-contract` aplica la misma regla en código (`edgeMayPublish`, `edgeMaySubscribe`). Un test del simulador comprueba que el código y la ACL coinciden.

### 2. Temas

Prefijo: `gchub/v1/{pointId}`. `{name}` es `ptz`, `live.start`, `live.stop`, `snapshot` o `config.apply`.

| Tema | Sentido | QoS | Retenido | Mensaje |
| --- | --- | --- | --- | --- |
| `…/state` | Borde → nube | 1 | Sí | `edgeState` o `will` |
| `…/evt/finding` | Borde → nube | 1 | No | `finding` |
| `…/evt/evidence` | Borde → nube | 1 | No | `evidenceManifest` |
| `…/evt/health` | Borde → nube | 1 | No | `health` |
| `…/tel` | Borde → nube | 0 | No | `telemetry` |
| `…/cmd/{name}/req` | Nube → borde | 1 | No | Comando |
| `…/cmd/{name}/res` | Borde → nube | 1 | No | Respuesta del comando |
| `…/cfg/zones` | Nube → borde | 1 | Sí | `zonesConfig` |
| `…/cfg/rules` | Nube → borde | 1 | Sí | `rulesConfig` |
| `…/cfg/ack` | Borde → nube | 1 | No | `cfgAck` |

### 3. Sobre del mensaje

| Campo | Regla |
| --- | --- |
| Formato | CloudEvents 1.0 en JSON. `datacontenttype` es `application/json`. |
| `specversion`, `id`, `source`, `type`, `time`, `data` | Campos de CloudEvents. `id` es un UUID que el emisor crea una vez. Un reintento usa el mismo `id`. |
| `source` | `gchub/edge/P-01` (borde) o `gchub/cloud` (nube). Debe coincidir con el tema. |
| `type` | `cl.gchub.<origen>.<mensaje>.v1`. Ejemplo: `cl.gchub.edge.finding.v1`. |
| `seq` (extensión) | Entero que crece por `source`. El valor 0 queda reservado para el mensaje Will. |
| `sentat` (extensión) | Hora de envío, puesta por el emisor. |
| Tamaño máximo | 64 KiB. `parseEvent` lo comprueba antes de `JSON.parse`. |
| Validación | Todo esquema es `z.strictObject`. Un campo desconocido invalida el mensaje. |

### 4. Tres horas y latencia

| Hora | Quién la pone | Cuándo |
| --- | --- | --- |
| `capturedAt` (en `data`) o `time` (en el sobre) | Borde | En la captura. Usa el reloj del borde, no la hora del escenario. |
| `sentat` | Borde | En el envío |
| `receivedAt` | Nube | En la recepción. No viaja en el mensaje. |

- La latencia de KPI-15 es `receivedAt − capturedAt`. `publishedOnTime` es `true` hasta 120 s.
- Si `capturedAt` está más de 30 s en el futuro, la nube marca el hallazgo con desfase de reloj y no calcula la latencia.
- La telemetría trae `clockOffsetMs` y la latencia del enlace.
- `queuedLocally` es `true` si el borde envió el hallazgo más de 10 s después de la captura.

### 5. Guardar y reenviar

| Tema | Decisión |
| --- | --- |
| Cola | Outbox en disco (`apps/simulator/src/edge/outbox.ts`). Un archivo por evento. |
| Cuándo se asignan `id` y `seq` | Al encolar, una sola vez. Se escriben en disco antes del primer envío. |
| Escritura | Archivo temporal y renombrado. Un corte no deja un archivo a medias. |
| Contador `seq` | Llega al disco antes que el evento. Un corte deja un hueco, nunca un `seq` repetido. |
| Envío | En orden de `seq`. El borde borra el archivo cuando el broker confirma (PUBACK). |
| Reinicio | El borde lee los archivos y sigue la secuencia. |
| Límite | 5000 eventos por defecto. |
| Qué se descarta primero | 1. Telemetría. 2. Cualquier otra clase, excepto hallazgos, del más antiguo al más nuevo. |
| Hallazgos | Nunca se descartan. Con la cola llena de hallazgos, la cola crece sobre el límite y el borde registra una advertencia. |

### 6. Duplicados y huecos

| Caso | Tratamiento en la nube |
| --- | --- |
| Par `source` + `id` repetido | `SeenSet` lo descarta y lo cuenta (`duplicates`). El conjunto guarda 50 000 pares. |
| `seq` con hueco | `SequenceGapDetector` cuenta y registra el hueco (DAT-08). El mensaje se aplica igual. |
| `seq` menor que el máximo visto | Se cuenta como desorden y se registra. El mensaje se aplica igual. |
| `seq` 0 | Es el Will. El detector lo ignora. Un mensaje Will con otro `seq` se rechaza. |
| `source` distinto del tema | Se rechaza. Evento de seguridad `edge_message_spoofed`. |
| `pointId` de `data` distinto del tema | Se rechaza. Evento de seguridad. |
| Mensaje inválido | Se cuenta y se registra sin su contenido. |

### 7. Comandos

| Tema | Decisión |
| --- | --- |
| Comandos | `ptz`, `live.start`, `live.stop`, `snapshot`, `config.apply` |
| Firma | JWS detached (`header..firma`), algoritmo EdDSA (Ed25519), `typ` `gchub-cmd+jws`. |
| Qué cubre la firma | El JSON canónico del evento completo (llaves ordenadas, sin espacios). |
| Dónde viaja | En la propiedad de usuario MQTT 5 `jws`. Máximo 512 caracteres. |
| Vencimiento | `data.expiresAt`. La nube lo fija en 30 s después de `time`. El contrato admite 300 s como máximo. |
| Message Expiry | 10 s. Un comando en cola durante un corte no se ejecuta después. |
| Repetición | `jti` UUID nuevo en cada comando. `ReplayGuard` lo guarda hasta `expiresAt` + 30 s. Máximo 10 000 entradas. |
| Guarda llena | El borde rechaza (falla cerrado) con el código `busy`. |
| Desfase de reloj | El borde acepta 30 s por defecto. |
| Auditoría | Todo comando lleva `issuedBy` (`sub` y nombre del usuario) y `reason`. El borde registra cada comando, aceptado o rechazado, en `edge/audit/commands.jsonl`. |
| Respuesta | Tema `…/cmd/{name}/res`. `requestId` es el `id` del comando. Usa Response Topic y Correlation Data. |
| Códigos de error | `bad_signature`, `expired`, `replayed`, `busy`, `camera_offline`, `unknown_camera`, `unsupported` y otros del contrato. |
| Tiempo de espera de la nube | 10 s por defecto. Máximo 500 comandos pendientes. |
| Efecto en la nube | Un rechazo por firma, repetición o vencimiento escribe el evento de seguridad `edge_command_refused`. |

- `config.apply` existe en el contrato. El borde simulado responde `unsupported`. La configuración viaja por `cfg/zones` (sección 11).
- El borde no recibe el host del relé en un comando. Lo lee de su configuración (ADR 0019).

### 8. Evidencia y snapshots

Flujo de la evidencia:

1. El hallazgo viaja primero por MQTT, con los descriptores (suma SHA-256 y tamaño) de la miniatura y del clip.
2. El borde publica un manifiesto en `…/evt/evidence`. El manifiesto es un mensaje propio, no una actualización del hallazgo.
3. El borde sube cada archivo con `PUT /api/edge/v1/evidence/{findingId}/{thumbnail|clip}`.
4. La nube escribe el cuerpo en un archivo temporal. Corta al pasar el tamaño del manifiesto. Verifica el tamaño y la suma SHA-256. Después renombra el archivo.
5. Una suma o un tamaño distinto responde `422` y escribe el evento de seguridad `edge_evidence_rejected`.

| Límite o regla | Valor |
| --- | --- |
| Miniatura | `image/jpeg`, 1 MiB como máximo |
| Clip | `video/mp4`, 500 000 000 bytes como máximo |
| Cabeceras de la subida | `Authorization: Bearer`, `Content-Type`, `Content-Length`, `X-Content-SHA256`, `X-Point-Id` |
| Reintentos del borde | Espera exponencial, 8 intentos como máximo. Reintenta `404`, `408`, `425`, `429`, `5xx` y errores de red. |
| Nombre del archivo | UUID del hallazgo más el tipo. La petición no elige la ruta. |
| Jobs de subida | Un archivo por job en el disco del borde. Sobreviven a un reinicio. |
| Destino en la nube | La carpeta `NUXT_OLA1_EDGE_EVIDENCE_DIR`. Los archivos son del dueño, modo 0600. |

Snapshots:

- La aplicación envía el comando `snapshot` cada 30 s a cada cámara en línea (usuario `system:snapshot`).
- El borde responde con la suma SHA-256, el tamaño y `anonymized: true`. Después sube el JPEG con `PUT /api/edge/v1/snapshots/{requestId}`.
- La nube guarda el JPEG solo si el tamaño y la suma coinciden con la respuesta. La expectativa vence a los 120 s.

Excepciones de máquina en la aplicación (`apps/web/server/utils/machine-routes.ts`):

| Ruta | Método | Autenticación | Otros controles |
| --- | --- | --- | --- |
| `/api/edge/v1/evidence/<uuid>/<thumbnail\|clip>` | `PUT` | Token bearer del borde (`NUXT_OLA1_EDGE_UPLOAD_TOKEN`, mínimo 32 caracteres) | Respuesta `404` con el modo `sim` apagado |
| `/api/edge/v1/snapshots/<uuid>` | `PUT` | El mismo token bearer | El UUID es el `id` de un comando `snapshot` reciente |
| `/api/edge/v1/relay/auth` | `POST` | Credencial Basic del relé (`mediamtx:<secreto>`, mínimo 32 caracteres), ADR 0019 | Cuerpo con `z.strictObject` |

- ADVERTENCIA: estas 3 rutas no usan sesión de usuario ni verificación de origen. El handler las reemplaza con la autenticación de la tabla.
- Los middlewares saltan solo la ruta exacta y un método. Toda otra ruta y método siguen con sesión y origen.
- La comparación del token es en tiempo constante. Un fallo escribe `edge_auth_failed` o `relay_auth_failed`.
- Las 3 rutas usan un cupo propio del limitador: 240 peticiones por minuto e IP.
- Agregar una ruta de máquina necesita un ADR.

### 9. Presencia

| Elemento | Decisión |
| --- | --- |
| Estado | `…/state` retenido, QoS 1. Trae versiones de software, modelo y reglas, y las cámaras en línea. |
| Latido del borde | El borde republica `state` cada 60 s. Envía telemetría cada 10 s. |
| Will | El borde configura un Will con `online: false` y `reason: connection_lost`. Va en `…/state`, retenido, `seq` 0. Una desconexión limpia no lo activa. |
| Regla en la nube | Un punto pasa a `offline` con el Will, o si pasan más de 2 × `NUXT_OLA1_EDGE_HEARTBEAT_SECONDS` sin un mensaje válido. El valor por defecto es 30 s, es decir 60 s. |
| Señal de vida | Cualquier mensaje válido del borde, excepto el Will. |
| Comprobación | La nube revisa la presencia cada 5 s como máximo. |
| Efecto | Evento SSE `point.status` y motivo en español. |

### 10. Privacidad del contrato

- Ningún mensaje tiene un campo con el nombre o la identidad de una persona (PRI-04).
- Ningún mensaje tiene un ID de seguimiento por persona. Los esquemas rechazan `personId` y `trackId`. Un test lo comprueba.
- Un hallazgo trae siempre `anonymized: true` y `anonymizedAt: 'edge'` (PRI-03).
- La respuesta de `snapshot` trae `anonymized: true`.
- Ningún mensaje contiene `rtsp://` ni credenciales de cámara. La nube usa IDs opacos de cámara.
- El cliente no puede enviar un host en un comando. La nube solo llama a URLs de su configuración (AGENTS.md §5.8).

### 11. Entrega de configuración

1. Publicar una versión de zonas en P9 envía el mensaje retenido `…/cfg/zones` del punto. La versión queda `pending_delivery`.
2. El borde valida el mensaje, guarda la versión y responde en `…/cfg/ack` con `applied`.
3. La nube marca la versión como `delivered` solo con el `ack` de esa versión.
4. Un punto sin enlace recibe el mensaje retenido al conectarse.
5. Si la aplicación no tiene conexión al broker al publicar, envía otra vez las versiones pendientes al reconectarse.

- Desde la Fase 10 (etapa 10.2), el borde simulado aplica `…/cfg/rules` al detector de su punto: activa o desactiva cada tipo de evento y cambia su severidad. La versión de reglas que informa es `<versión del punto>+cfg.<versión>`.
- Desde la Fase 10 (etapa 10.2), el borde simulado aplica `…/cfg/zones` al mundo de su punto: reemplaza las zonas y publica otra vez el `inventory` con el `zonesVersion` nuevo. Una configuración que el mundo no admite responde `rejected` y la anterior queda.

## Revisión de seguridad (13-nov-2026)

La revisión de la Fase 7 encontró 6 problemas en la aplicación. Esta tabla tiene las correcciones.

| Severidad | Problema | Corrección |
| --- | --- | --- |
| Media | La excepción de máquina usaba la ruta normalizada. El router usa la ruta cruda. `PUT /api/ola1/zones/..\..\edge\v1\snapshots\<uuid>` saltaba la sesión y el origen. | `machineRequestOf(event)` exige que la ruta del router, el destino crudo y la ruta normalizada sean iguales y exactos. La excepción existe solo con el modo `sim` activo. Los middlewares de sesión y de origen comprueban toda forma de la ruta bajo `/api`. |
| Media | Un cuerpo `chunked` no tenía límite antes de la autenticación: h3 y el `xssValidator` lo guardaban completo en memoria. | Middleware `00.body-limit.ts`: `411` con `Transfer-Encoding`, `413` sobre el límite de la ruta, antes de leer el cuerpo (`04_contrato_api.md` §8.6). Las rutas de máquina y el WHEP apagan el `xssValidator` y leen con un contador de bytes. |
| Baja | La evidencia no tenía cuota total. Un fallo dejaba archivos `.part`. | Cuota `NUXT_OLA1_EDGE_EVIDENCE_QUOTA_BYTES` (`507` y `edge_storage_quota_exceeded`). Al iniciar, la ingesta borra los `.part` y los archivos sin hallazgo en memoria. |
| Baja | La cola de la ingesta tenía límite de mensajes, no de bytes. Cada mensaje inválido escribía un log. | Límite de 16 MiB. Logs agregados: 1 línea por minuto por acción y origen. |
| Baja | Una redirección del relé podía llevar el token de lectura a otro host. | El cliente del relé usa `redirect: 'manual'` siempre. Un `3xx` es un fallo (`502`). El cliente OIDC (oauth4webapi) ya usa `redirect: 'manual'`. La subida del borde usa `redirect: 'error'`. |
| Info | `NUXT_OLA1_EDGE_ALLOW_IN_PRODUCTION` no tenía efecto. | Variable borrada. El modo `sim` nunca funciona en producción. |

Riesgos residuales aceptados:

- Un solo token de subida para todos los bordes (sección "Consecuencias").
- El nombre del usuario viaja dentro de los comandos firmados (Fase 6, ADR 0019).
- Un cliente que envía un cuerpo `chunked` puede no recibir el `411`: la aplicación cierra la conexión sin leer el cuerpo y el sistema operativo puede enviar un reset.
- El límite del cuerpo supone HTTP/1.1 detrás de un proxy que envía `Content-Length` (§8.6 del contrato).

## Cambios de la versión 0.2

Fecha: 2026-11-13. Fase 10 del simulador (ADR 0020). Los cambios son agregados. `CONTRACT_VERSION` sigue en 1 y el prefijo de tema sigue en `gchub/v1`. Se agrega `CONTRACT_REVISION = '0.2'`.

- Mensaje `inventory` (retenido, QoS 1): tema `gchub/v1/{pointId}/inventory`. Describe el punto, sus cámaras, sus zonas aplicadas y un plano opcional. Cabe en 64 KiB.
- Mensaje `observations` (QoS 1, no retenido): tema `gchub/v1/{pointId}/obs`. Conteos EPP agregados de una zona en un período de 1 a 60 min. Sin identificadores.
- Comando `evidence.fetch`: la nube pide la foto o el clip de un hallazgo. El borde responde y sube el archivo por la subida de evidencia. Códigos de error nuevos: `not_found` y `gone`.
- `finding`: campos opcionales `location`, `groupSize`, `modelVersion` y `rulesVersion`.
- `telemetry`: campos opcionales `linkTxKb`, `storageUsedPct` y `uptimeSec`. Después se agregaron `cpuPct`, `gpuPct`, `framesVideo`, `framesAnalyzed` e `inferenceMs` (carga del borde), también opcionales.
- `finding`: campo opcional `path` (hasta 600 puntos `{at, x, y}`, recorrido anónimo de la persona durante el episodio) y uso de `status: "open"` y `"closed"` como episodio (ADR [0034](0034-episodios-recorrido-y-ocupacion-anonima.md)). `observations`: campo opcional `occupancy` (grilla anónima de conteos por celda). Son las 2 excepciones a la regla «ningún campo de posición de personas»; ningún mensaje lleva identificador de persona.
- `health`: sin cambios. Los motivos actuales ya sirven para `link`, `energy` y `edge`.
- La ACL de `infra/sim/mosquitto.acl` permite al borde publicar en `…/inventory` y `…/obs`.
- Compatibilidad: `COMMAND_NAMES` y `CommandName` mantienen los 5 comandos de la versión 0.1. `ALL_COMMAND_NAMES` incluye `evidence.fetch`.
- El paquete también define el esquema de la semilla de desarrollo (`seed`). No es parte del protocolo (ADR 0020).

## Alternativas descartadas

Fuente: `docs/simulador/01_bap.md` §4.5.

| Alternativa | Motivo del descarte |
| --- | --- |
| HTTPS + WebSocket | Guardar y reenviar, comando y respuesta, y presencia se construyen a mano. MQTT 5 los tiene (QoS 1, Response Topic, Will). ARQ-19 nombra MQTT. |
| NATS (leaf node + JetStream) | Sin organismo de normas. Ajuste débil con ARQ-19 y ARQ-16. |
| Sparkplug 3.0 (ISO/IEC 20237) | Apunta a telemetría de PLC. No se ajusta a eventos con evidencia. |
| Túnel hasta las cámaras (WireGuard) | Une la zona de cámaras con la nube. Rompe la regla de que la nube no habla con una cámara. Difícil de justificar ante IEC 62443. |

## Consecuencias

Positivas:

- El simulador y la aplicación usan el mismo contrato. Un test de paridad compara los temas de `asyncapi.yaml` con el código.
- Un borde con el certificado de otro punto no puede publicar en el punto ajeno: el broker lo rechaza.
- Un comando capturado y reenviado no se ejecuta: el borde lo rechaza por `jti` repetido o por vencimiento.
- Un corte del enlace no pierde hallazgos. La cola vive en disco.

Negativas:

- El contrato es un borrador v0. Un cambio incompatible exige subir la versión y el prefijo del tema.
- El borde simulado usa certificados de 30 días y una CA de desarrollo. No prueba la renovación ni la revocación.
- La evidencia se sube con una sola petición `PUT`, sin reanudación. Un clip grande se reintenta desde cero.
- El token de subida es un secreto compartido por todos los bordes. Una fuga permite subir archivos con un manifiesto válido, pero no crear hallazgos.
- El manifiesto de la evidencia no tiene firma propia. Lo protegen mTLS y la ACL.
- El borde guarda la guarda de repetición en memoria. Un reinicio la borra. El vencimiento de 30 s limita la ventana.

Abierto:

- Todo lo de la sección siguiente.
- La tasa máxima de mensajes por punto no existe en el código. Solo hay límites de tamaño, de cola del broker (`max_queued_messages 2000`) y de la cola del borde.

## Lo que falta para producción

| Tema | Estado en el simulador | Decisión pendiente |
| --- | --- | --- |
| Operador de la CA | Un script crea una CA privada de desarrollo | Decide: quién opera la CA, GC-HUB o BHP |
| TPM o elemento seguro | La llave del borde es un archivo | Decide: si el borde real tiene TPM |
| Alta y renovación de certificados | El servicio `pki` genera todo de nuevo con menos de 2 días de vida | Decide: EST (RFC 7030) con certificados de vida corta |
| Revocación | No existe | Decide: lista de revocación en el broker y el tiempo de efecto |
| Broker administrado o propio | Mosquitto 2.1.2 propio | Decide: el broker de producción (TBD-12). Un broker administrado cambia QoS, sesiones y ACL. |
| Firma del manifiesto de evidencia | Sin firma. Protege mTLS | Decide: firmar el manifiesto con la llave del borde |
| Firma de `cfg/zones` y `cfg/rules` | Sin firma. Protege la ACL | Decide: firmar la configuración como los comandos |
| Red de salida del sitio | Sin restricción | Decide: si BHP permite solo TCP 443. El puerto 8883 no se probó con esa restricción. |
| Proxy con inspección TLS | No probado | Decide: BHP Technology. Un proxy con inspección rompe mTLS. |
| Subida reanudable | `PUT` simple | Decide: tus 1.0.0 para clips grandes |
| Credenciales únicas por cámara en I1 | Un usuario para todas las cámaras simuladas | Decide: una credencial por cámara, solo en el borde |
| Hora autenticada | El simulador usa el reloj del equipo | Decide: NTS (RFC 8915) si la red lo permite |
| Nivel objetivo de IEC 62443 | Sin definir | Decide: BHP y GC-HUB |
| Cola máxima del borde | 5000 eventos por defecto | Decide: tamaño y política de descarte con el hardware real |

## Cómo cambiar el contrato

1. Escribe un ADR nuevo que describa el cambio, o actualiza este.
2. Cambia el esquema en `packages/edge-contract/src/messages.ts` y sus tests.
3. Cambia `packages/edge-contract/asyncapi.yaml`. El test `asyncapi.spec.ts` comprueba los temas y los valores.
4. Si el cambio rompe la compatibilidad, sube `CONTRACT_VERSION` y el prefijo del tema (`gchub/v2`). Actualiza la ACL de `infra/sim/mosquitto.acl`.
5. Si el cambio solo agrega un campo opcional, no subas la versión. Documenta el cambio en el ADR.
6. Cambia el borde simulado y la ingesta de la aplicación en el mismo cambio. Agrega tests en los 2 lados.
7. Ejecuta `pnpm --filter @gchub/edge-contract lint`, `typecheck` y `test`. Después ejecuta `pnpm lint`, `pnpm typecheck` y `pnpm test`.
8. Pide la revisión de seguridad (AGENTS.md §5.10).

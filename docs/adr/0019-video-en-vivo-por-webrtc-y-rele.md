# 0019. Video en vivo por WebRTC con un relé de medios, PTZ y snapshots por comandos firmados

- Estado: Propuesta
- Fecha: 2026-11-12
- Alcance: modo `sim` de la aplicación (`apps/web`) y borde simulado (`apps/simulator`). Fase 6 del simulador.

## Contexto

La pantalla P5 tiene video en vivo bajo demanda, control PTZ de la cámara superior y snapshots cada 30 s (VIS-03, VIS-04, DIF-02).
Hasta la Fase 5, el modo `sim` mostraba imágenes de reemplazo, sin video en vivo, y el PTZ solo cambiaba números en memoria.

Condiciones:

- El navegador habla solo con el origen de la aplicación. La CSP es estricta. No hay CORS (AGENTS.md §5.7).
- El borde abre todas las conexiones. La nube nunca se conecta al borde (`docs/simulador/02_propuesta_protocolo_seguridad.md` §5).
- Cada comando lleva al usuario, vence pronto y queda en la auditoría de los 2 lados (PR-4, SEG-04).
- El servidor solo llama a URLs de su configuración (regla SSRF, AGENTS.md §5.8).
- Una sesión en vivo dura 300 s como máximo. El relé no puede seguir entregando video después.

## Decisión

### 1. Relé de medios

Un segundo MediaMTX, `media-relay`, en `infra/compose.dev.yaml` (antes `infra/compose.sim-web.yaml`, que se fusionó en la Fase 10). Usa la misma imagen y el mismo digest que el servidor de medios del sitio (`bluenviron/mediamtx:1.21.3-ffmpeg@sha256:208e9f17…`). Configuración: `infra/sim/media-relay.yml`.

| Puerto | Uso | Publicado en el equipo |
| --- | --- | --- |
| 8554/TCP (RTSP) | El borde publica `live/<sessionId>` | No |
| 8889/TCP (HTTP, WHEP) | La aplicación entrega la oferta SDP | No |
| 8190/UDP (ICE) | Medios WebRTC hacia el navegador | Sí, `127.0.0.1:8190` |
| 9997/TCP (API) | Healthcheck. Solo en el loopback del contenedor | No |

- El puerto UDP del relé (8190) es distinto del puerto del servidor del sitio (8189).
- `webrtcIPsFromInterfaces: no` y `webrtcAdditionalHosts: [127.0.0.1]`: el único candidato ICE es el puerto publicado. No hay servidor STUN.
- Solo existen rutas `live/<uuid>`. `overridePublisher: no`: un segundo publicador no reemplaza al primero.
- `authMethod: http`: cada publicación y cada lectura preguntan a la aplicación.

### 2. Flujo de una sesión y autenticación en cada salto

| Salto | Quién se autentica | Cómo |
| --- | --- | --- |
| Navegador → aplicación | Usuario | Cookie de sesión, permiso `ola1-cameras:live`, alcance por punto, dueño de la sesión, verificación de origen. |
| Aplicación → borde | Nube | MQTT 5 con mTLS (CN `cloud`) y comando `live.start` firmado (JWS Ed25519, `jti`, vence en 30 s, Message Expiry 10 s). |
| Borde → relé | Borde del punto | RTSP con usuario = ID del punto y contraseña = token de publicación de la sesión. El relé pregunta a la aplicación. |
| Relé → aplicación | Relé | `POST /api/edge/v1/relay/auth` con `Authorization: Basic mediamtx:<secreto>`. El secreto va en `MTX_AUTHHTTPADDRESS`. |
| Aplicación → relé | Aplicación | Oferta WHEP con un token de lectura de la sesión (`Bearer`). El token nunca sale del servidor. |
| Navegador → relé | Ninguno extra | Solo medios ICE/DTLS-SRTP. Las credenciales ICE vienen en la respuesta SDP, que la aplicación entrega solo al dueño de la sesión. |

Pasos:

1. El usuario abre la sesión: `POST /api/ola1/cameras/:id/live-session`. La aplicación comprueba el estado en vivo del borde: punto sin enlace o cámara sin video responden `409` con el motivo.
2. La aplicación escribe la auditoría `live_session_start`. Crea 2 tokens aleatorios de 256 bit: publicación y lectura. Guarda solo la suma SHA-256 de cada uno.
3. La aplicación envía `live.start` firmado con `sessionId`, `publishPath` (`live/<sessionId>`), `publishToken`, `sessionExpiresAt` e `issuedBy` (`sub` y nombre).
4. El borde valida firma, vencimiento, repetición, cámara y estado de la cámara. Lee el URI RTSP de la cámara por ONVIF `GetStreamUri`. Inicia `ffmpeg` con un arreglo de argumentos, sin shell y sin recodificar (`-c copy`). Publica en el relé de su configuración. El comando no elige el host.
5. El relé pregunta a la aplicación. La aplicación autoriza solo: publicación RTSP del punto de la cámara, con el token de la sesión, en la ruta de la sesión, para un solo publicador (`id` de MediaMTX). La respuesta lleva `expireAt` = fin de la sesión.
6. El navegador envía su oferta SDP a `POST /api/ola1/cameras/:id/live/whep?session=…`. La aplicación comprueba sesión, permiso, alcance y vencimiento. Reenvía la oferta a `relayWhepUrl` de la configuración con el token de lectura. Reintenta mientras el relé responde `404` (publicador aún no listo), hasta 12 s.
7. El relé pregunta a la aplicación por la lectura WebRTC y recibe `expireAt`. La aplicación devuelve la respuesta SDP al navegador.
8. Fin de la sesión (cerrar, reemplazar o vencer): la aplicación borra el lector WHEP en el relé, borra los tokens (el hook deniega desde ese momento) y envía `live.stop` firmado. El borde detiene `ffmpeg` (SIGTERM, SIGKILL a los 3 s).
9. El borde también detiene el publicador a `sessionExpiresAt` sin esperar `live.stop`, y nunca acepta una sesión de más de 300 s. El relé cierra los 2 lados a `expireAt`.

Si la autenticación externa no funcionara, la alternativa era una credencial fija del relé en el servidor y rutas imposibles de adivinar. No fue necesaria: la autenticación externa funciona con MediaMTX 1.21.3.

### 3. PTZ

- `POST /ptz/command` envía un comando `ptz` firmado y espera la respuesta (15 s). La respuesta trae la posición que el borde leyó por ONVIF (`GetStatus`). La aplicación la muestra en P5 (pan de 0 a 360°).
- `POST /ptz/lock` lee la posición real con un movimiento de 0°: el contrato no tiene un comando de estado.
- `DELETE /ptz/lock` libera el control y envía `home`.
- Las reglas de bloqueo no cambian: un usuario, 300 s, `423` para otro usuario, `409` sin control.

### 4. Snapshots

- Cada 30 s (`NUXT_OLA1_EDGE_SNAPSHOT_SECONDS`), la aplicación envía un comando `snapshot` firmado a cada cámara en línea de cada punto con enlace. Usuario del comando: `system:snapshot`.
- El borde lee 1 cuadro del flujo RTSP de la cámara, lo escala a 640 px de ancho y lo guarda en JPEG (unos 30 KB). Responde con la suma SHA-256, el tamaño, la hora y `anonymized: true`.
- Después sube el JPEG con `PUT /api/edge/v1/snapshots/:requestId` y el token del borde. La aplicación guarda el archivo solo si el tamaño y la suma son iguales a los de la respuesta.

Motivo de elegir el comando y no un tema nuevo de eventos:

- No hay tema nuevo ni cambio de la ACL del broker.
- El snapshot tiene la misma firma, el mismo vencimiento y la misma auditoría que los otros comandos.
- Un comando no espera en cola durante un corte (Message Expiry 10 s): el snapshot se envía solo con el enlace activo.
- Desventaja: la nube decide la cadencia. Con 10 puntos y 4 cámaras son 80 comandos por minuto. Un borde real puede enviar los snapshots por iniciativa propia.

### 5. Configuración de zonas

- Publicar una versión en P9 envía el mensaje retenido `cfg/zones` del punto. La versión queda `pending_delivery`.
- El borde valida el mensaje, guarda la versión en disco y responde en `cfg/ack`. Con `applied`, la versión pasa a `delivered`.
- Un punto sin enlace recibe el mensaje retenido al conectarse. Si la aplicación no tiene broker al publicar, envía otra vez las versiones pendientes al reconectarse.
- El borde guarda los polígonos. No los aplica al mundo simulado: el detector usa las zonas del escenario.

### 6. Códigos HTTP de los comandos

| Código | Caso |
| --- | --- |
| `409` | Punto sin enlace, cámara sin video, cámara desconocida u ocupada, acción no disponible (preset no configurado). `data.reason` en español. |
| `502` | El borde rechazó el comando (firma, repetición, vencimiento) o falló. Evento de seguridad `edge_command_refused`. |
| `503` | Sin conexión al broker, sin llave de firma o relé sin configurar. |
| `504` | El borde no respondió a tiempo. |

### 7. Efecto en la CSP

No cambia. Verificación en Chrome 157 sin interfaz (headless):

- La señalización WHEP es un `fetch` al mismo origen: `connect-src 'self'` la permite.
- La CSP no controla `RTCPeerConnection`. La conexión ICE/UDP al puerto 8190 no necesita una directiva.
- `<video>` recibe un `MediaStream` por `srcObject`. `media-src` controla solo URLs: no aplica.
- La única infracción registrada es `script-src eval` desde `zod.js` del servidor de desarrollo de Vite. Aparece en todas las páginas, también sin video en vivo. No viene de este cambio.

Directivas sin cambios: `default-src 'self'`, `script-src 'self' 'nonce-…' 'strict-dynamic'`, `connect-src 'self'` (más `ws:` en desarrollo), `img-src 'self' data:`, `object-src 'none'`.

### 8. Excepciones de máquina

`server/utils/machine-routes.ts` agrega 2 rutas exactas, sin sesión ni verificación de origen:

- `PUT /api/edge/v1/snapshots/<uuid>`: token bearer del borde (`requireEdgeUploader`).
- `POST /api/edge/v1/relay/auth`: credencial Basic del relé (`requireRelayHook`). Comparación en tiempo constante. Cuerpo con `z.strictObject`.

Las 2 rutas usan el cupo `edge` del limitador de tasa (240 peticiones por minuto e IP).

## Alternativas

| Alternativa | Motivo del descarte |
| --- | --- |
| Navegador conectado directo al borde | El borde no acepta conexiones de entrada. Exige exponer cada punto y otra credencial por punto. |
| LL-HLS por el origen de la aplicación | Latencia de 0,8 s a 5 s (`01_bap.md` §4.3). Necesita `hls.js` y `media-src blob:` en la CSP. |
| WHIP (WebRTC) del borde al relé | Primera opción de la propuesta. No se probó en esta fase. Necesita UDP de salida en el punto. RTSP por TCP basta dentro de la red de Compose. |
| SRT del borde al relé | Bueno con pérdida de paquetes. Necesita UDP de salida y una frase de cifrado por sesión. Queda para la red real. |
| RTSPS (RTSP sobre TLS) por TCP 443 | Opción para una red que solo permite TCP 443. No se usó en el simulador: necesita un certificado del relé y su verificación en `ffmpeg`. |
| Credencial fija del relé y rutas secretas | Más simple, pero una credencial filtrada abre todas las sesiones. Respaldo si falla la autenticación externa. |
| Snapshots por un tema nuevo `evt/snapshot` | Más superficie: tema, ACL y esquema nuevos. Ver la sección 4. |

## Consecuencias

- P5 muestra video en vivo en tiempo real. Medición (Chrome 157 sin interfaz, mismo equipo): primer cuadro 2,3 s a 3,2 s después del clic, 1280 × 720, 15 cuadros/s, H.264, sin paquetes perdidos.
- El PTZ mueve la cámara virtual. La imagen en vivo cambia. Ida y vuelta de un comando PTZ: unos 350 ms.
- Cada sesión, comando y snapshot queda en la auditoría de la aplicación y en `edge/audit/commands.jsonl` del borde.
- Un comando repetido o vencido: el borde lo rechaza y la aplicación registra `edge_command_refused` (tipo `security`).
- El token de publicación va en los argumentos de `ffmpeg`. Otro proceso del mismo contenedor del borde lo puede leer en la lista de procesos. Vale 300 s como máximo y sirve para un solo publicador.
- En desarrollo, las respuestas de error de Nuxt incluyen la traza. El relé copia el cuerpo de una respuesta `403` en su log. En producción Nuxt no envía la traza.
- El borde agrega su credencial de lectura RTSP solo a un URI de cámara del servidor de medios del sitio (mismo host y puerto que `SIM_ONVIF_RTSP_BASE`). Una cámara falsa no recibe la credencial.
- El relé y el servidor de medios del sitio corren como root dentro del contenedor, sin límites de memoria ni de procesos. Tienen `read_only`, `cap_drop: [ALL]` y `no-new-privileges`. Pendiente: usuario sin privilegios y límites.
- El relé no tiene alta disponibilidad. Un reinicio corta las sesiones abiertas.
- Las sesiones y la posición PTZ quedan en memoria (ADR 0013). Un reinicio de la aplicación las pierde. El borde corta por vencimiento.

## Qué cambia con una red real

- **UDP de salida:** el navegador necesita UDP hacia el relé. Con una red que bloquea UDP, agrega un TURN con TLS en el puerto 443 y su credencial de corta vida.
- **Candidatos ICE:** reemplaza `127.0.0.1` por la IP o el nombre público del relé.
- **Borde → relé:** usa RTSPS o SRT cifrado. RTSP sin TLS solo es aceptable dentro de la red de Compose.
- **Relé ↔ aplicación:** usa HTTPS. Fija el certificado (`authHTTPFingerprint`) si es propio. Cambia la credencial Basic por mTLS si el relé lo permite.
- **Escala:** varias réplicas de la aplicación necesitan compartir las sesiones (Valkey) y el hook debe llegar a la réplica correcta.
- **Anonimización del video en vivo (TBD-04):** el borde real debe anonimizar antes de publicar. El simulador ya dibuja personas sin rasgos.

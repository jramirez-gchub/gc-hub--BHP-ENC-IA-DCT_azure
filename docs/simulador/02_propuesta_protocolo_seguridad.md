# 02. Propuesta de protocolo y de seguridad entre el borde y la nube

> Confidencial. Uso interno bajo el NDA con GC-HUB SpA.

Estado: **borrador histórico**. La decisión vigente está en el [ADR 0018](../adr/0018-protocolo-borde-nube.md) y en `packages/edge-contract`. Si este archivo y el código difieren, vale el código. La última sección lista las diferencias. La evidencia está en `01_bap.md`.

## 1. Alcance

El sistema tiene 2 interfaces. El simulador implementa las 2.

| Interfaz | Entre | Protocolos | Quién la define |
| --- | --- | --- | --- |
| I1 (red local del punto) | Cámara y borde | RTSP y ONVIF | La norma (HW-04). El proyecto elige perfiles y endurecimiento. |
| I2 (enlace) | Borde y nube | Por definir en este archivo | GC-HUB propone. BHP Technology aprueba (INT-02). |

Regla base: **la nube nunca habla con una cámara.** La aplicación web habla con el borde por I2. El borde habla con las cámaras por I1.

```text
 Punto de monitoreo (red local)                      Nube
┌──────────────────────────────────┐         ┌───────────────────────────────┐
│ Cámara ──RTSP/ONVIF (I1)── Borde │──I2────▶│ Broker MQTT ── Nuxt (ingesta) │
│ Cámara ──────────────────▶       │  solo   │ Relé de medios ── Navegador   │
│ Cámara ──────────────────▶       │ salida  │ Almacén de evidencia          │
│ Cámara ──────────────────▶       │         │                               │
└──────────────────────────────────┘         └───────────────────────────────┘
```

## 2. Principios

1. **Solo salida.** El borde abre todas las conexiones. El punto no tiene puertos de entrada.
2. **Dos zonas.** La red de las cámaras no tiene ruta hacia el enlace. Solo el borde tiene una interfaz en cada zona.
3. **Canales separados.** Control y eventos por un canal de mensajes. Video en vivo por un canal de medios, solo bajo demanda. Evidencia por HTTPS.
4. **Los eventos tienen prioridad.** Un clip o una sesión en vivo no retrasa un hallazgo crítico (KPI-15).
5. **Guardar y reenviar.** El borde guarda en disco y envía cuando el enlace vuelve. Cada mensaje tiene un ID único.
6. **Identidad por dispositivo.** Cada borde tiene su certificado. Un borde solo publica en sus temas.
7. **Cada comando lleva a la persona.** El comando incluye el `sub` del usuario, el motivo y el vencimiento. El borde lo registra (SEG-04, PR-4).
8. **Sin datos de personas.** El contrato no tiene nombres ni identificadores estables de una persona (PRI-04, PR-1, PR-6).
9. **Interfaces abiertas.** MQTT, HTTPS, TLS y WebRTC (ARQ-16, ARQ-19).

## 3. Interfaz I1: cámara y borde

| Tema | Propuesta |
| --- | --- |
| Perfiles ONVIF | Exige T y M. No aceptes una cámara que solo declara S (retiro en marzo de 2027). |
| Autenticación ONVIF | HTTP Digest (SHA-256 si la cámara lo tiene). WS-UsernameToken solo por compatibilidad. |
| Transporte ONVIF | HTTPS si la cámara lo permite. |
| Video | RTSP con Digest. RTSPS y SRTP si la cámara lo permite. Transporte TCP intercalado. |
| Flujos | Principal para la inferencia y la evidencia. Secundario (H.264, sin cuadros B, GOP de 1 s) para el video en vivo. |
| Eventos de la cámara | Pull-point: pérdida de video, manipulación, imagen oscura o borrosa y preset alcanzado. |
| PTZ | `ContinuousMove` con timeout, `AbsoluteMove`, `Stop`, `GetStatus` y presets. Solo el borde envía comandos. |
| Credenciales | Únicas por cámara. Solo el borde las conoce. Nunca viajan por I2. |
| Descubrimiento | WS-Discovery solo durante la puesta en marcha. Después, modo no descubrible y lista fija. |
| Hora | La cámara toma la hora del borde (NTP local). |

## 4. Interfaz I2: canal de control y eventos

**MQTT 5 sobre TLS, con autenticación mutua (mTLS).** El borde es el cliente. Puerto 8883, o 443 si la red solo permite ese puerto.

### 4.1 Temas

Prefijo: `gchub/v1/{pointId}`. Ejemplo: `gchub/v1/P-01`.

| Tema | Sentido | QoS | Retenido | Contenido |
| --- | --- | --- | --- | --- |
| `…/state` | Borde → nube | 1 | Sí | Estado del borde: en línea, versión de software, de modelo y de reglas. El mensaje Will publica "sin conexión". |
| `…/evt/finding` | Borde → nube | 1 | No | Hallazgo: tipo, cámara, zona, hora de captura y referencia a la evidencia. |
| `…/evt/health` | Borde → nube | 1 | No | Cambio de salud: cámara, enlace, energía o borde. |
| `…/tel` | Borde → nube | 0 | No | Telemetría periódica: batería, solar, temperatura, FPS de inferencia y latencia del enlace. |
| `…/cmd/{nombre}/req` | Nube → borde | 1 | No | Comando: `ptz`, `live.start`, `live.stop`, `snapshot`, `config.apply`. |
| `…/cmd/{nombre}/res` | Borde → nube | 1 | No | Respuesta del comando, con el mismo Correlation Data. |
| `…/cfg/zones`, `…/cfg/rules` | Nube → borde | 1 | Sí | Configuración deseada, con versión. El borde confirma en `…/state`. |

### 4.2 Reglas de los mensajes

- **Sobre:** CloudEvents 1.0 en JSON. `source` es el punto. `id` es un UUID que el borde crea una vez. Un reintento usa el mismo `id`.
- **Duplicados:** la nube descarta un mensaje con un par `source` + `id` que ya procesó.
- **Orden:** cada mensaje tiene un número de secuencia por punto. La nube detecta un hueco y lo registra (DAT-08).
- **Horas:** `capturedAt` (borde, en la captura), `sentAt` (borde, en el envío) y `receivedAt` (nube). La latencia de KPI-15 es `receivedAt − capturedAt`. La nube marca un desfase de reloj mayor que el límite.
- **Comandos:** usan Response Topic y Correlation Data. Message Expiry: 10 s. Un comando PTZ que queda en cola durante un corte no se ejecuta después.
- **Firma del comando:** la nube firma cada comando (JWS) con `jti`, `exp`, `sub` del usuario, motivo y `sessionId`. El borde rechaza un `jti` repetido.
- **Presencia:** 2 latidos perdidos o el mensaje Will cambian el punto a "sin enlace". Coincide con el evento SSE `point.status`.
- **Configuración:** una versión de zonas queda `pending_delivery` hasta que el borde confirma esa versión. Coincide con P9.
- **Validación:** la nube valida cada mensaje con un esquema Zod estricto (`AGENTS.md` §5.3). Un mensaje inválido se rechaza y se registra.
- **Límites:** tamaño máximo de mensaje, tasa por punto y cola máxima en el borde. Cuando la cola se llena, el borde descarta primero la telemetría y nunca los hallazgos críticos.

## 5. Interfaz I2: video en vivo bajo demanda

1. El usuario abre una sesión: `POST /api/tower/cameras/:id/live-session` (permiso `tower-cameras:live`). Esto ya existe.
2. Nuxt escribe la auditoría y envía el comando firmado `live.start` al borde, con `sessionId` y vencimiento de 300 s.
3. El borde lee el flujo secundario de la cámara por RTSP. Aplica la anonimización (TBD-04).
4. El borde publica el video en el relé de medios de la nube. Primera opción: WebRTC con WHIP (RFC 9725).
5. El navegador reproduce por WHEP. La señalización pasa por el origen de la aplicación.
6. El relé pregunta a Nuxt si el token de la sesión es válido. Nuxt responde con la hora de vencimiento. El relé corta la sesión a los 300 s.
7. Al cerrar, Nuxt envía `live.stop` y escribe la auditoría.

| Situación de red | Transporte del borde al relé |
| --- | --- |
| UDP de salida permitido | WHIP (WebRTC) |
| Solo TCP 443 | RTSPS por TCP, o WebRTC por un TURN con TLS |
| Enlace con mucha pérdida | SRT, si UDP está permitido |

La elección depende de la red de BHP. El simulador prueba las 3 rutas. El contrato de la aplicación (`live-session`) no cambia.

## 6. Interfaz I2: evidencia

1. El hallazgo viaja primero, con una miniatura pequeña. Así cumple los 2 min con un enlace lento.
2. El clip sube después por HTTPS con reanudación (tus 1.0.0) y con suma SHA-256.
3. El borde publica un manifiesto firmado: ID del hallazgo, suma del clip, horas de captura e ID del punto.
4. La nube verifica la suma antes de mostrar el clip. Una suma distinta crea un evento de seguridad.

## 7. Identidad y control de acceso

| Tema | Propuesta | Norma |
| --- | --- | --- |
| Identidad del borde | Un certificado X.509 por borde, de una CA privada del proyecto. Llave en TPM o elemento seguro. | RFC 8446; IEC 62443-3-3 SR 1.2 |
| Alta y renovación | EST, con certificados de vida corta. | RFC 7030 |
| ACL del broker | El CN del certificado es el usuario. Un borde solo publica y lee bajo `gchub/v1/{su punto}/`. | Mínimo privilegio |
| Endpoints HTTPS del borde | mTLS, o token ligado al certificado. | RFC 8705 |
| Revocación | Lista de certificados revocados en el broker. Un borde revocado se desconecta. | — |
| TLS | TLS 1.3. TLS 1.2 solo si BHP lo exige (ARQ-19 pide 1.2 o superior). | — |
| Hora | NTP autenticado (NTS) si la red lo permite. | RFC 8915 |
| Secretos | Ningún secreto en el código ni en los logs. En desarrollo, un script genera la CA y los certificados. | `AGENTS.md` §5.5, ARQ-13 |

## 8. Amenazas y controles

| Amenaza | Control | Cómo lo prueba el simulador |
| --- | --- | --- |
| RTSP u ONVIF expuestos | Sin puertos de entrada; red de cámaras sin ruta de salida | Las cámaras simuladas están en una red de Compose sin acceso desde la aplicación |
| Credencial por defecto o compartida | Credencial única por cámara, solo en el borde | Cámara con credencial incorrecta: el borde informa la falla y no entrega video |
| Credencial dentro de una URL o de un log | La nube usa IDs opacos de cámara | Test: ningún mensaje de I2 contiene `rtsp://` ni contraseñas |
| Repetición de un comando PTZ | Firma, `jti`, vencimiento y Message Expiry | Reenvío de un comando capturado: el borde lo rechaza |
| Eventos falsos de otro borde | mTLS y ACL por punto | Borde con el certificado de P-02 publica en P-01: el broker lo rechaza |
| Certificado vencido o revocado | Vida corta y revocación | Escenario con certificado vencido: sin conexión y con evento de seguridad |
| Reloj alterado | 3 horas por mensaje y alarma de desfase | Escenario con el reloj 10 min adelantado |
| Saturación del enlace | Prioridad de eventos y límites | Ancho de banda reducido con un clip en subida: el hallazgo llega en plazo |
| Evidencia alterada | SHA-256 y manifiesto firmado | Clip con 1 byte cambiado: la nube lo rechaza |
| Fuga por video en vivo | Bajo demanda, 300 s, permiso, alcance por punto y auditoría | Sesión vencida: el relé corta. Usuario fuera del alcance: 404 |
| Mensaje malformado o muy grande | Esquema estricto y límites | Mensajes inválidos generados por el simulador |

## 9. Decisiones abiertas

| ID | Decisión | Quién decide | Efecto |
| --- | --- | --- | --- |
| SIM-D1 | Tráfico de salida que permite la red de BHP: solo TCP 443, UDP, proxy con inspección TLS | BHP Technology | Transporte del video en vivo. Un proxy con inspección rompe mTLS. |
| SIM-D2 | Broker MQTT de producción: administrado o propio | GC-HUB + BHP (TBD-12) | QoS, sesiones y ACL |
| SIM-D3 | Quién opera la CA y si el borde tiene TPM | GC-HUB + BHP | Alta de certificados |
| SIM-D4 | Anonimización del video en vivo | BHP Data Privacy (TBD-04) | El borde recodifica o solo retransmite |
| SIM-D5 | Perfiles ONVIF y funciones de la cámara elegida: HTTPS, RTSPS, firma de video | GC-HUB (BOM) | Endurecimiento de I1 |
| SIM-D6 | Tamaño de la cola del borde y qué se descarta primero | GC-HUB | Guardar y reenviar |
| SIM-D7 | Seguir el Perfil V de ONVIF cuando sea final | GC-HUB | Posible reemplazo de partes de I2 por la norma |
| SIM-D8 | Nivel de seguridad objetivo de IEC 62443 y modelo de zonas | BHP + GC-HUB | Controles obligatorios |

## 10. Diferencias entre el borrador y lo construido

Fecha de la comparación: 2026-11-12. Fuente: código de `packages/edge-contract`, `apps/simulator/src/edge` y `apps/web/layers/tower/server/edge`.

| Tema | Borrador | Construido |
| --- | --- | --- |
| Puerto del broker | 8883, o 443 si la red lo exige | Solo 8883. El puerto 443 no se probó. |
| Temas | `…/state`, `…/evt/finding`, `…/evt/health`, `…/tel`, `…/cmd`, `…/cfg` | Agrega `…/evt/evidence` (manifiesto) y `…/cfg/ack` (confirmación de la configuración) |
| Confirmación de la configuración | El borde confirma en `…/state` | El borde confirma en `…/cfg/ack` |
| Subida del clip | HTTPS con reanudación (tus 1.0.0) | `PUT` simple con token bearer. Sin reanudación. 8 intentos con espera exponencial. |
| Manifiesto de evidencia | Firmado | Sin firma. Lo protegen mTLS y la ACL. |
| Autenticación de la subida | mTLS, o token ligado al certificado | Token bearer compartido (`NUXT_TOWER_EDGE_UPLOAD_TOKEN`) |
| Miniatura del hallazgo | Viaja con el hallazgo | Viaja como archivo, con descriptores en el hallazgo y manifiesto aparte |
| Vencimiento del comando | No fijado | 30 s en la nube. El contrato admite 300 s como máximo. Message Expiry de 10 s. |
| Presencia | 2 latidos perdidos o Will | Will, o más de 2 × 30 s sin un mensaje válido (`NUXT_TOWER_EDGE_HEARTBEAT_SECONDS`). Cualquier mensaje cuenta. |
| Cola del borde | Descarta primero la telemetría. Nunca los hallazgos críticos. | Descarta primero la telemetría y después cualquier clase, excepto hallazgos. Ningún hallazgo se descarta. Límite de 5000 eventos. |
| Video en vivo | WHIP del borde al relé (primera opción) | RTSP por TCP del borde al relé, WHEP al navegador (ADR 0019). WHIP, SRT y RTSPS no se probaron. |
| Snapshots | No previstos | Comando `snapshot` cada 30 s y subida `PUT` (ADR 0019) |
| `config.apply` | Comando de configuración | Existe en el contrato. El borde responde `unsupported`. La configuración viaja por `cfg/zones` retenido. |
| Reglas (`cfg/rules`) | Configuración deseada | Existe en el contrato. El borde simulado no la aplica. |
| Certificados | CA privada, TPM, EST, revocación | CA de desarrollo, curva `prime256v1`, 30 días. Sin TPM, sin EST y sin revocación. |
| TLS | TLS 1.3 | TLS 1.3 solamente en el broker y en los 2 clientes |
| Límites de mensajes | Tamaño, tasa por punto y cola | Tamaño (64 KiB) y cola. No hay tasa por punto en el código. |
| Excepciones de máquina en la app | No previstas | 3 rutas exactas: subida de evidencia, subida de snapshots y hook del relé |
| Hora autenticada | NTS | No implementado |

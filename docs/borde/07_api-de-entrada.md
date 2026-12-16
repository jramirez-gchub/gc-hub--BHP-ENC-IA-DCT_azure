# 7. API de entrada del borde (borrador v1)

Este documento es el borrador de la API que `hss-edge` ofrece a la percepción. La decisión está en el [ADR 0036](../adr/0036-api-de-entrada-del-borde.md).

- Estado: borrador v1 (`1.0.0-draft`), del 2026-12-15. Los nombres y los formatos pueden cambiar con la respuesta del equipo de percepción.
- Especificación completa: [`apps/edge/src/hss_edge/api/openapi.json`](../../apps/edge/src/hss_edge/api/openapi.json) (OpenAPI 3.1). El servidor valida cada cuerpo con ese archivo.
- Implementación: fuente `api` de `hss-edge` (`apps/edge/src/hss_edge/sources/api.py`, `apps/edge/src/hss_edge/api/`).

ADVERTENCIA: en desarrollo usa la API solo con datos simulados. `make edge SOURCE=api` crea hallazgos del punto de prueba `P-11` en la base de desarrollo.

## 7.1 Qué resuelve

El borde tiene 2 partes:

- **Percepción**: conecta las cámaras, anonimiza y detecta. Es el sistema del equipo de percepción.
- **`hss-edge`**: habla con la nube. Tiene el contrato borde–nube, la cola en disco, el reenvío después de un corte y los certificados.

La percepción envía sus datos a `hss-edge` por HTTP local. La percepción no conoce MQTT, certificados ni la cola.

```text
percepción (cámaras, anonimización, modelos)
  └─▶ HTTP local con token ─▶ hss-edge, fuente api (127.0.0.1:8780)
                                ├─▶ MQTT 5 con mTLS ─▶ nube   (hallazgos, salud, observaciones, telemetría)
                                └─▶ HTTPS ─▶ nube             (foto del evento)
```

| La percepción envía | Operación | `hss-edge` publica en la nube |
| --- | --- | --- |
| Evento (inicio y fin) | `POST /v1/events` | Hallazgo (`evt/finding`), abierto y cerrado |
| Foto anonimizada del evento | `PUT /v1/events/{eventId}/thumbnail` | Foto por HTTPS y manifiesto (`evt/evidence`) |
| Estado de cada cámara y de la anonimización | `POST /v1/cameras` | Salud (`evt/health`) y estado (`state`) |
| Muestras de personas por cuadro | `POST /v1/frames` | Observaciones EPP (`obs`). El movimiento queda en el borde |
| FPS de inferencia y temperatura | `POST /v1/metrics` | Telemetría (`tel`) |

## 7.2 Cómo probarla con el mundo simulado

Requisitos: Docker con Compose y GNU Make. No necesitas Python ni Node en el equipo.

1. Ejecuta `make up OBSERVATION_PERIOD=60 HEARTBEAT=15`. Levanta la aplicación y el mundo simulado. La primera vez tarda varios minutos.
2. Ejecuta `make edge SOURCE=api`. Levanta `hss-edge` con la fuente `api` como punto `P-11`, y el emisor de ejemplo.
3. Abre <http://localhost:3100> y entra con un usuario de prueba. El punto `P-11` aparece en línea. Sus hallazgos aparecen en la pantalla de decisiones.
4. Para detener todo, ejecuta `make down`.

El emisor de ejemplo (`apps/edge/dev/api_sender/sender.py`) ocupa el lugar de la percepción:

- Lee del simulador las personas de la cámara virtual `p01-pan1`, 2 veces por segundo: recuadro, casco, chaleco, celular y posición en el suelo.
- Envía esas muestras a `POST /v1/frames`, el estado de la cámara a `POST /v1/cameras` y las métricas a `POST /v1/metrics`.
- Crea un evento si una condición dura 3 muestras seguidas: sin casco, sin chaleco, persona en la zona de exclusión o celular en la zona prohibida. Cierra el evento si la condición falta 10 s seguidos.
- Abre como máximo 1 evento del mismo tipo y zona cada 30 s.
- No abre eventos hasta 1 s después de su primer informe de cámara con la anonimización activa.
- La foto es una carta de ajuste sintética fija. El emisor no tiene video. La carta prueba la ruta completa de la foto sin mostrar personas.
- Es un ejemplo de cliente. Sirve como referencia del orden de las llamadas.

### Conectar otro emisor

1. Ejecuta `make edge SOURCE=api SENDER=0`. `hss-edge` escucha y ningún emisor envía datos.
2. Usa el token: es el valor de `SIM_EDGE_API_TOKEN` en el archivo `.env` de la raíz. `make edge` lo crea. No lo copies a un commit ni a un log. La sección 6.4 muestra cómo cargarlo en una variable.
3. Envía las peticiones a `http://127.0.0.1:8780` desde el mismo equipo.

Un contenedor propio alcanza la API de 2 formas:

- Con `--network host`: usa `http://127.0.0.1:8780`.
- Conectado a la red `gchub-sim_site` de Docker: usa `http://hss-edge:8780`.

PRECAUCIÓN: el puerto está publicado solo en `127.0.0.1` del equipo. Otro equipo de la red no lo alcanza. Es intencional.

## 7.3 Reglas generales

| Tema | Regla |
| --- | --- |
| Base | `http://127.0.0.1:8780/v1`. Sin TLS: la API no sale del equipo |
| Autenticación | Toda operación exige `Authorization: Bearer <token>`. Sin token válido: 401 |
| Cuerpo JSON | `Content-Type: application/json`, UTF-8, `Content-Length` obligatorio, 256 KiB como máximo |
| Campos | Objetos estrictos. Un campo desconocido responde 422 |
| Cabeceras | 16 KiB como máximo entre la línea de petición y las cabeceras |
| Plazo | 2 s para el primer byte de una conexión nueva y para la cabecera completa. 5 s para la petición completa |
| Conexiones | 8 a la vez. Usa conexiones persistentes (keep-alive): el borde cierra una conexión después de 15 s sin peticiones. Toda respuesta 401 cierra la conexión |
| Horas | ISO 8601 con desfase: `2026-12-14T15:04:05.000Z`. Entre 3600 s antes y 300 s después de la hora del borde |
| Recuadros | `[x, y, ancho, alto]` en píxeles, origen arriba a la izquierda. Envía también el tamaño del cuadro |
| Posición en el suelo | `{ "x": metros, "y": metros }` en el marco local del punto: `x` al este, `y` al norte. Opcional |
| Identidad | Ningún campo lleva la identidad de una persona |
| Atomicidad | Un error rechaza la petición completa. El borde no aplica una parte |

Los IDs de cámara y de zona son los del inventario del punto. `GET /v1/point` los entrega.

### Errores

Todo error tiene el mismo cuerpo. Lleva códigos y rutas. Nunca lleva el valor recibido.

```json
{ "error": { "code": "validation_failed", "issues": [{ "path": "/events/0/confidence", "code": "maximum" }] } }
```

| Estado | Códigos | Qué hacer |
| --- | --- | --- |
| 400, 408 | `bad_request`, `incomplete_body`, `request_timeout` | Corrige la petición. Envía el cuerpo completo dentro del plazo |
| 401 | `unauthorized` | Revisa el token |
| 404 | `not_found`, `event_not_found` | Revisa la ruta o envía antes el evento |
| 405, 411, 413, 414, 415, 431 | `method_not_allowed`, `length_required`, `payload_too_large`, `uri_too_long`, `unsupported_media_type`, `headers_too_large` | Corrige la petición |
| 409 | `event_conflict`, `thumbnail_not_declared`, `anonymization_not_active` | No reintentes igual. Ver cada operación |
| 422 | `validation_failed`, `invalid_json` (también un número no finito, como `1e999`), `empty_body`, `unknown_camera`, `unknown_zone`, `duplicate_camera`, `time_out_of_range`, `closed_before_captured`, `box_outside_frame`, `contract_refused`, `hash_mismatch`, `not_jpeg` | Corrige el cuerpo. `issues` dice el campo y la regla |
| 429 | `queue_full`, `rate_limited`, `upload_queue_full` | Espera los segundos de `Retry-After` y reintenta |
| 501 | `not_implemented` | Operación del borrador sin implementación |
| 500 | `internal_error` | Error del borde. Revisa el log de `hss-edge` |
| 503 | `busy`, `stopping`, `storage_error` | Espera y reintenta |
| 503 | `upload_not_configured` | No reintentes. El borde no tiene configurada la subida de fotos |

Regla de reintento: reintenta con el mismo cuerpo en 429, en 503 (salvo `upload_not_configured`) y en un corte de conexión. El `eventId` hace el reintento seguro.

## 7.4 Operaciones

Los ejemplos funcionan en orden, desde la raíz del repositorio, con `make edge SOURCE=api SENDER=0` en marcha. Necesitan `curl`.

Prepara 3 variables antes del primer ejemplo. El comando no muestra el token:

```sh
TOKEN=$(grep '^SIM_EDGE_API_TOKEN=' .env | cut -d= -f2-)
NOW=$(date -u +%Y-%m-%dT%H:%M:%S.000Z)
FOTO=apps/edge/dev/api_sender/placeholder.jpg
```

- `NOW` es la hora actual. El borde rechaza una hora con más de 3600 s de antigüedad (422). Calcula `NOW` otra vez si pasan varios minutos.
- `FOTO` es la carta de ajuste sintética del emisor de ejemplo. Sirve como foto de prueba.

### `GET /v1/status`

Entrega la versión de la API, el punto, el período de observación, el estado de cada cámara según el borde y el tamaño de las colas.

```sh
curl -sS -H "Authorization: Bearer $TOKEN" http://127.0.0.1:8780/v1/status
```

### `GET /v1/point`

Entrega lo que el emisor necesita saber del punto: cámaras, zonas con su polígono en metros, tipos de evento, condiciones y motivos de salud.

```sh
curl -sS -H "Authorization: Bearer $TOKEN" http://127.0.0.1:8780/v1/point
```

### `POST /v1/cameras`

Informa el estado de 1 a 8 cámaras. Envíalo al iniciar, en cada cambio y cada 5 a 10 s.

```sh
curl -sS -X POST http://127.0.0.1:8780/v1/cameras \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"cameras":[{"cameraId":"P-11-PAN-1","online":true,"reason":null,"anonymization":"active","observedAt":"'"$NOW"'"}]}'
```

- `online`: `true` si la percepción recibe video de la cámara.
- `reason`: `null`, `video_loss`, `tamper`, `image_too_dark`, `image_too_blurry` o `low_fps`. Con `online: true` y un motivo, la cámara queda degradada.
- `anonymization`: `active` o `inactive`. Sin `active`, el borde rechaza la foto de un evento de esa cámara.
- Si pasan 30 s sin informe de una cámara, el borde la informa caída (`video_loss`).
- El borde cuenta la edad de un informe desde `observedAt`. Un informe con más de 30 s no deja la cámara en línea y no confirma la anonimización.
- Límite de cambios de estado por cámara (`online`, `reason` o `anonymization`): 1 cada 5 s, con una ráfaga de 10. Sobre el límite: 429 `rate_limited`. Un informe sin cambio no cuenta.

### `POST /v1/events`

Envía de 1 a 20 eventos. Cada evento es un hallazgo en la nube.

El ejemplo espera 1 s y calcula `NOW` otra vez: la hora de captura debe ser posterior al primer informe `active` de la cámara. Si no, el borde rechaza la foto (ver `PUT /v1/events/{eventId}/thumbnail`).

```sh
sleep 1
NOW=$(date -u +%Y-%m-%dT%H:%M:%S.000Z)
SHA=$(sha256sum "$FOTO" | cut -d' ' -f1)
BYTES=$(wc -c < "$FOTO")
curl -sS -X POST http://127.0.0.1:8780/v1/events \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"events":[{
    "eventId":"evt-000123","eventType":"no_helmet","cameraId":"P-11-PAN-1","zoneId":"Z-P11-MON",
    "capturedAt":"'"$NOW"'","status":"open","confidence":0.91,
    "frame":{"width":1920,"height":1080},
    "boxes":[{"kind":"person","bbox":[812,340,64,180]}],
    "ground":{"x":12.4,"y":48.1},
    "thumbnail":{"sha256":"'"$SHA"'","bytes":'"$BYTES"'}}]}'
```

| Campo | Obligatorio | Significado |
| --- | --- | --- |
| `eventId` | Sí | ID propio de la percepción, 1 a 64 caracteres (`A-Z a-z 0-9 _ -`). Es la llave de idempotencia |
| `eventType` | Sí | Tipo del contrato: `no_helmet`, `no_vest`, `restricted_zone_entry`, `phone_in_prohibited_zone` y los otros de `GET /v1/point` |
| `cameraId`, `zoneId` | Sí | IDs del inventario. `zoneId` puede ser `null` |
| `capturedAt` | Sí | Hora de inicio del evento |
| `status` | Sí | `open` al inicio. `closed` al fin, con `closedAt` |
| `confidence` | Sí | Confianza del modelo, 0 a 1 |
| `frame`, `boxes` | Sí | Tamaño del cuadro y hasta 20 recuadros (`person` o `vehicle`) |
| `ground` | No | Posición del evento en metros |
| `condition`, `groupSize`, `modelVersion` | No | Condición de la imagen, cantidad anónima de personas y versión del modelo. Sin `modelVersion`, el borde usa el valor del inventario del punto |
| `thumbnail` | No | Anuncio de la foto: `{ "sha256", "bytes" }`. Con `null`, el evento no tiene foto |

Respuesta 200: 1 resultado por evento, con el ID del hallazgo en la nube.

```json
{ "results": [{ "eventId": "evt-000123", "result": "accepted", "findingId": "0b6e3c1e-5d0a-5f0e-9a55-3f2c1c1d9b10" }] }
```

- `accepted`: evento nuevo. `closed`: cierre de un evento abierto. `duplicate`: el borde ya lo tenía; no envía nada.
- Para cerrar un evento, envía el mismo `eventId` con `status: "closed"` y `closedAt`.
- Si repites los ejemplos, cambia el `eventId`. El borde recuerda `evt-000123` y responde `duplicate`.
- El mismo `eventId` con otro tipo u otra cámara responde 409 `event_conflict`.
- Límite de eventos nuevos por cámara: 1 por segundo, con una ráfaga de 20. Sobre el límite: 429 `rate_limited` y el borde rechaza la petición completa. Los cierres y las repeticiones no cuentan.
- Si el borde tiene 4000 hallazgos o más sin enviar a la nube, responde 429 `queue_full` a los eventos nuevos. Desde 4500, responde 429 también a los cierres.
- Foto: el borde anuncia la foto a la nube solo si la cámara tiene la anonimización activa sin cortes desde antes de `capturedAt`. En otro caso el hallazgo sale sin foto.

### `PUT /v1/events/{eventId}/thumbnail`

Envía la foto anonimizada de un evento. El cuerpo es el archivo JPEG, 1 MiB como máximo.

```sh
curl -sS -X PUT http://127.0.0.1:8780/v1/events/evt-000123/thumbnail \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: image/jpeg" \
  --data-binary @"$FOTO"
```

Orden obligatorio:

1. Informa la cámara con `anonymization: "active"` (`POST /v1/cameras`) antes del evento, y repite el informe cada 5 a 10 s.
2. Envía el evento con `thumbnail: { "sha256", "bytes" }` de la foto.
3. Envía la foto. El borde compara el tamaño y el SHA-256 con el anuncio.

Regla de la anonimización (falla cerrada): el borde acepta la foto solo si la cámara informó `active` sin cortes desde antes de `capturedAt` hasta la llegada de la foto. Un informe `inactive`, 30 s sin informe, un salto del reloj del equipo de más de 2 s o un reinicio de `hss-edge` cortan esa prueba. Un evento con `capturedAt` más de 2 s adelante del reloj del borde nunca tiene prueba, tampoco si anuncia la foto después, en el cierre. El 409 es definitivo para ese evento: un informe `active` posterior no lo cambia.

| Respuesta | Motivo |
| --- | --- |
| 404 `event_not_found` | El borde no conoce ese `eventId` |
| 409 `thumbnail_not_declared` | El evento se envió con `thumbnail: null` |
| 409 `anonymization_not_active` | La cámara no tuvo la anonimización activa sin cortes desde antes del evento. Definitivo: no reintentes |
| 422 `hash_mismatch`, `not_jpeg` | La foto no coincide con el anuncio o no es JPEG |
| 503 `upload_not_configured` | El borde no tiene configurada la subida a la nube |

ADVERTENCIA: la foto debe salir anonimizada de la percepción. `hss-edge` no puede comprobar la imagen. Solo comprueba la declaración de la cámara.

### `PUT /v1/events/{eventId}/clip`

Responde 501 `not_implemented`. El borrador reserva la ruta para el clip de evidencia. `hss-edge` aún no sube clips.

### `POST /v1/frames`

Envía de 1 a 10 muestras. Una muestra tiene las personas que una cámara ve en 1 cuadro.

```sh
curl -sS -X POST http://127.0.0.1:8780/v1/frames \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"frames":[{
    "cameraId":"P-11-PAN-1","capturedAt":"'"$NOW"'",
    "frame":{"width":1920,"height":1080},
    "people":[
      {"bbox":[812,340,64,180],"helmet":"yes","vest":"no","ground":{"x":12.4,"y":48.1},"track":17},
      {"bbox":[300,410,50,150],"helmet":"unknown","vest":"yes"}
    ]}]}'
```

| Campo de la persona | Obligatorio | Significado |
| --- | --- | --- |
| `bbox` | Sí | Recuadro en píxeles |
| `helmet`, `vest` | Sí | `yes`, `no` o `unknown` |
| `phone` | No | `yes`, `no` o `unknown`. El borde lo acepta y aún no lo usa |
| `ground` | No | Posición en el suelo, en metros |
| `track` | No | Número de seguimiento efímero de la percepción. Entero |

- Frecuencia sugerida: 1 a 2 muestras por segundo por cámara. Máximo: 10 por segundo por cámara (429 `rate_limited`).
- Envía también los cuadros sin personas (`people: []`). El borde necesita el denominador.
- Una muestra con más de 60 s de antigüedad responde 422.
- `vehicles` es opcional: recuadros de equipos móviles. El borde lo acepta y aún no lo usa.
- Privacidad: `track` vive solo en la memoria del borde, dentro de 1 período. No llega a la nube, al disco ni a un log. Envía un número sin significado.

Uso en el borde:

- **Observaciones EPP**: por zona y por período, cuántas muestras de personas con y sin casco y chaleco. Es el denominador del cumplimiento en la Torre de Control HSS.
- **Movimiento**: ver 7.5.

### `POST /v1/metrics`

Envía las métricas de la percepción. Frecuencia sugerida: cada 10 s. El borde usa un valor durante 60 s.

```sh
curl -sS -X POST http://127.0.0.1:8780/v1/metrics \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"inferenceFps":14.5,"edgeTempC":61.0,"observedAt":"'"$NOW"'"}'
```

### `GET /v1/movement`

Entrega el movimiento agregado. Sin filtro, entrega por cámara el período en curso y los 2 últimos períodos cerrados. Con `?cameraId=P-11-PAN-1`, entrega los últimos 12 períodos cerrados de esa cámara y el período en curso. Ver 6.5.

```sh
curl -sS -H "Authorization: Bearer $TOKEN" http://127.0.0.1:8780/v1/movement
```

### Cerrar el evento

Envía el mismo `eventId` con `status: "closed"`. La respuesta trae `"result": "closed"`.

```sh
curl -sS -X POST http://127.0.0.1:8780/v1/events \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"events":[{
    "eventId":"evt-000123","eventType":"no_helmet","cameraId":"P-11-PAN-1","zoneId":"Z-P11-MON",
    "capturedAt":"'"$NOW"'","status":"closed","closedAt":"'"$(date -u +%Y-%m-%dT%H:%M:%S.000Z)"'","confidence":0.91,
    "frame":{"width":1920,"height":1080},"boxes":[]}]}'
```

## 7.5 Propuesta: mapa de calor de movimiento

BHP pidió ver por dónde se mueven las personas en el frente de trabajo. Esta sección es una propuesta. En esta entrega **el dato llega hasta el borde y no sale de él**.

### Qué calcula el borde

El borde agrega las muestras de `POST /v1/frames` por celda y por período. El período es el mismo de las observaciones (300 s por defecto).

| Medida | Significado | Necesita `track` |
| --- | --- | --- |
| `presenceSec` | Segundos de presencia de personas en la celda. Cada muestra suma el tiempo desde la muestra anterior de la cámara (máximo 2 s) por cada persona de la celda | No |
| `entries` | Entradas a la celda. Una persona entra si su muestra anterior estaba en otra celda, o si es nueva en el período | Sí |

`presenceSec` muestra dónde hay personas más tiempo. `entries` muestra por dónde pasan. Una ruta se ve como una cadena de celdas con `entries` altas.

### Las 2 cuadrículas

| Cuadrícula | Cuándo | Celda |
| --- | --- | --- |
| `ground` | La persona trae `ground` | Cuadrado de `cellM` metros (1 m por defecto, `HSS_EDGE_MOVEMENT_CELL_M`) en el marco local del punto. `x` e `y` son la esquina inferior izquierda |
| `image` | La persona no trae `ground` | Cuadrícula fija de 32 × 18 sobre el cuadro. El punto es el centro del borde inferior del recuadro (los pies) |

La cuadrícula `ground` permite dibujar el mapa sobre el plano del punto y sumar varias cámaras. La cuadrícula `image` solo permite un mapa sobre la imagen de 1 cámara.

### Respuesta

```json
{
  "cellM": 1,
  "imageGrid": { "columns": 32, "rows": 18 },
  "periodSec": 300,
  "periods": [
    {
      "cameraId": "P-11-PAN-1", "grid": "ground",
      "periodStart": "2026-12-14T15:00:00.000Z", "periodEnd": "2026-12-14T15:05:00.000Z",
      "open": true, "samples": 412,
      "cells": [{ "x": 12, "y": 48, "presenceSec": 37.5, "entries": 4 }],
      "droppedCells": 0
    }
  ]
}
```

- El borde guarda en memoria los últimos 12 períodos cerrados y el período en curso, por cámara. Un reinicio de `hss-edge` los borra.
- Límites: 5000 celdas y 1000 números de seguimiento por cámara y período.
- La respuesta no lleva números de seguimiento.
- PRECAUCIÓN: una celda con 1 sola persona es la posición de esa persona. El período en curso la entrega casi en vivo. Por eso el dato no sale del borde sin un ADR de privacidad.

### Qué falta para verlo en la Torre de Control HSS

Nada de esto está implementado para la fuente `api`:

1. Un mensaje nuevo del contrato borde–nube (`obs/movement`), con las celdas por período.
2. Una tabla en SQL Server y su ingesta.
3. Una capa nueva en el mapa de P3, sobre el plano del punto. La vista satelital necesita además la posición geográfica y la orientación del marco local de cada punto.

Relación con el [ADR 0034](../adr/0034-episodios-recorrido-y-ocupacion-anonima.md): la fuente `camera-lab` ya envía a la nube `observations.occupancy`, una grilla de conteos por celda del cuadro de 1 cámara. P5 la muestra como mapa de calor. La fuente `api` no envía ese campo. Una opción más corta que el mensaje nuevo es llenar `occupancy` con las muestras de `POST /v1/frames` (cuadrícula `image`). El movimiento en metros (cuadrícula `ground`) no cabe en ese campo.

Decisiones que el equipo debe tomar antes:

- **Privacidad**: el principio PR-1 de la Torre de Control HSS dice "No muestres, cuentes ni ordenes personas". Un mapa de movimiento agrega presencia de personas. Necesita un ADR propio.
- **Umbral mínimo**: una celda con 1 sola persona en un período muestra la ruta de esa persona. Propuesta: publicar una celda solo sobre un mínimo de presencia, y solo en períodos largos (1 turno).
- **Origen de la posición**: quién proyecta la imagen al suelo (la percepción o `hss-edge`) y quién calibra cada cámara.
- **Seguimiento entre cámaras**: `entries` cuenta 2 veces a una persona que 2 cámaras ven a la vez. `presenceSec` también. Falta definir una regla.

## 7.6 Límites de la API

| Límite | Valor |
| --- | --- |
| Cuerpo JSON | 256 KiB |
| Foto | 1 MiB, JPEG |
| Eventos por petición | 20 |
| Muestras por petición | 10 |
| Personas por muestra | 200 |
| Muestras por cámara | 10 por segundo |
| Línea de petición más cabeceras | 16 KiB |
| Conexiones a la vez | 8 |
| Plazo de una petición | 5 s (2 s para la cabecera) |
| Eventos nuevos por cámara | 1 por segundo, ráfaga de 20 |
| Cambios de estado por cámara | 1 cada 5 s, ráfaga de 10 |
| Hallazgos pendientes de envío a la nube | 4000: sobre ese valor, 429 a los eventos nuevos. 4500: sobre ese valor, 429 también a los cierres |
| Eventos que el borde recuerda (idempotencia) | 2000 |

## 7.7 Preguntas abiertas para el equipo de percepción

1. ¿La percepción puede entregar la posición en el suelo en metros, o solo el recuadro en la imagen?
2. ¿Tiene un número de seguimiento por persona dentro de 1 cámara? ¿Cuánto dura?
3. ¿Qué frecuencia de muestras puede enviar por cámara sin afectar la inferencia?
4. ¿Informa el fin de un evento, o solo el inicio?
5. ¿Qué tipos de evento detecta hoy? ¿Faltan tipos en la lista de `GET /v1/point`?
6. ¿La foto del evento sale siempre anonimizada? ¿Cómo sabe la percepción que la anonimización falló?
7. ¿Entrega un clip del evento? ¿Con qué formato y qué tamaño?
8. ¿Prefiere HTTP en `127.0.0.1` con token o un socket Unix?
9. ¿Qué condición de imagen distingue (polvo, noche, niebla)?
10. ¿Detecta equipos móviles (vehículos) con recuadro y posición?

## 7.8 Qué no demuestra esta entrega

- La API con el sistema real de percepción y con cámaras reales: SIN VERIFICAR.
- La fuente `api` contra el ambiente DEV de AKS ([ADR 0035](../adr/0035-exposicion-del-borde-en-aks-dev.md)): SIN VERIFICAR. ADVERTENCIA: ese ambiente acepta solo datos simulados o video de banco de prueba, sin personas reales. Con la fuente `api`, usa ahí solo el emisor de ejemplo.
- La anonimización: el emisor de ejemplo no tiene video. Su foto es sintética.
- El movimiento en la nube: no existe.
- El clip de evidencia: no existe.

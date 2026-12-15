# hss-edge

`hss-edge` es el borde real de la Torre de Control HSS (ADR 0033). Es un paquete Python en `apps/edge`.

Hoy cubre la etapa 2 del ADR 0033 (el canal con la nube), la fuente `camera-lab` de la etapa 3 y la fuente `api` (API de entrada del borde, ADR 0034, borrador v1).

- Habla MQTT 5 con TLS mutuo (TLS 1.3 como mínimo) con el broker de la nube.
- Envía mensajes del contrato borde–nube (`packages/edge-contract`, versión 2, revisión 2.1): `state`, `inventory`, `evt/health`, `tel`, `evt/finding`, `evt/evidence` y `obs`.
- Lee el banco de `camera-lab` por su API HTTP local y convierte sus eventos en hallazgos (sección "Fuente `camera-lab`").
- Sube la miniatura de cada hallazgo a la nube por HTTPS, con el mismo protocolo que el borde simulado.
- Guarda cada evento en un outbox en disco antes de enviarlo.
- Valida cada evento contra el contrato antes de guardarlo. Un evento inválido nunca sale.

No tiene los comandos ni la configuración que envía la nube (etapa 4).

## Estructura

| Ruta | Contenido |
| --- | --- |
| `src/hss_edge/contract/` | Lado Python del contrato: copia del JSON Schema, sobre CloudEvents, temas, reglas que el JSON Schema no expresa y validación completa |
| `src/hss_edge/link.py` | Conexión MQTT 5 con mTLS, sesión persistente, Will y reconexión de 1 s a 30 s |
| `src/hss_edge/outbox.py` | Outbox en disco: un archivo por evento, `id` y `seq` asignados 1 sola vez |
| `src/hss_edge/agent.py` | Agente: `state` e `inventory` al conectar, latido, telemetría, salud y parada limpia |
| `src/hss_edge/sources/` | Interfaz `Source`, la fuente `camera-lab` (`camera_lab.py`), la fuente `api` (`api.py`) y la fuente `fake` (1 cámara panorámica en línea, doble de prueba) |
| `src/hss_edge/api/` | API de entrada del borde (ADR 0034): especificación `openapi.json`, validación con sus esquemas (`schema.py`), servidor HTTP (`server.py`), mapa al contrato (`mapping.py`) y movimiento por celda (`movement.py`) |
| `src/hss_edge/mapping.py` | Evento del banco → `finding` y `evidence`. Valida cada valor del banco |
| `src/hss_edge/observer.py` | Conteo de `observations` por zona y período |
| `src/hss_edge/uploader.py` | Subida de la miniatura: trabajos en disco, reintentos y HTTPS verificado |
| `src/hss_edge/storage.py` | Archivos privados de la carpeta de datos: escritura atómica, lectura sin enlaces simbólicos |
| `src/hss_edge/config.py` | Configuración desde variables de entorno |
| `src/hss_edge/log.py` | Logs JSON, una línea por evento |
| `config/inventory.P-11.json` | Inventario de ejemplo del punto de prueba `P-11` |
| `tests/` | Tests de pytest. No necesitan broker. `fake_bench.py` es un banco falso en 127.0.0.1 |
| `tests/fixtures/camera_lab/` | Respuestas reales del banco, recortadas. Datos simulados: doble de `visionkit` y cámara virtual del simulador |
| `dev/visionkit_standin/` | Doble de `visionkit` y sus tests. Solo para el contenedor de desarrollo de `camera-lab` (sección "Doble de `visionkit`") |
| `dev/api_sender/` | Emisor de ejemplo de la API de entrada y sus tests. Solo desarrollo, solo datos simulados (sección "Fuente `api`") |
| `dev/upload_tls_proxy.py` | Punto TLS de desarrollo delante de la aplicación, para la subida de evidencia (servicio `edge-upload`). Nunca producción |
| `dev/mqtt_observe.py` | Observador MQTT de solo lectura de un punto, para `make edge-e2e` (servicio `edge-observer`) |

## Configuración

Toda la configuración viene de variables de entorno. Si una variable es inválida, el proceso escribe un error claro y termina con el código 2.

| Variable | Obligatoria | Significado |
| --- | --- | --- |
| `HSS_EDGE_POINT_ID` | Sí | ID del punto, por ejemplo `P-11`. Es también el client id MQTT y el CN del certificado |
| `HSS_EDGE_MQTT_URL` | Sí | URL del broker: `mqtts://host:puerto`. Solo `mqtts`. Puerto por defecto: 8883 |
| `HSS_EDGE_TLS_DIR` | Sí | Carpeta con `ca.crt`, `client.crt` y `client.key`. Si otro usuario puede leer `client.key` (modo distinto de 0600 o 0400), el proceso termina |
| `HSS_EDGE_DATA_DIR` | Sí | Carpeta con escritura. El outbox vive en `<carpeta>/outbox`. La imagen usa `/var/lib/hss-edge` |
| `HSS_EDGE_INVENTORY_FILE` | Sí | Archivo JSON con el `inventory` del contrato para el punto. El proceso lo valida al iniciar |
| `HSS_EDGE_HEARTBEAT_SEC` | No | Período del latido `state`, de 5 a 3600 s. Por defecto: 60 |
| `HSS_EDGE_SOURCE` | Sí | Fuente de cámaras y eventos: `camera-lab`, `api` o `fake` |
| `HSS_EDGE_ALLOW_FAKE_SOURCE` | Con `fake` | Debe valer `1` para usar `fake`. `fake` es un doble de prueba: no envía hallazgos. Solo desarrollo |
| `HSS_EDGE_CAMERA_LAB_URL` | Con `camera-lab` | URL del banco: `http://127.0.0.1:<puerto>` o `http://localhost:<puerto>`. Solo la interfaz de loopback. Sin credenciales, ruta, query ni fragmento |
| `HSS_EDGE_CAMERA_LAB_POLL_SEC` | No | Período de lectura del banco, de 1 a 10 s. Por defecto: 2. Es la ventana de las pruebas de la foto: un valor corto la achica |
| `HSS_EDGE_OBSERVATION_PERIOD_SEC` | No | Período de `observations` y del movimiento de la fuente `api`, de 60 a 3600 s. Por defecto: 300 |
| `HSS_EDGE_API_TOKEN` | Con `api` | Token Bearer de la API de entrada: de 32 a 512 caracteres ASCII visibles. Es un secreto: viene solo de una variable de entorno y nunca va a un log. Debe ser distinto de `HSS_EDGE_UPLOAD_TOKEN` |
| `HSS_EDGE_API_LISTEN` | No | Dirección de la API de entrada: `127.0.0.1:<puerto>`. Por defecto: `127.0.0.1:8780` |
| `HSS_EDGE_API_ALLOW_NON_LOOPBACK` | No | Con `1`, `HSS_EDGE_API_LISTEN` acepta `0.0.0.0`. Solo para un contenedor de desarrollo con el puerto publicado en `127.0.0.1` del equipo |
| `HSS_EDGE_MOVEMENT_CELL_M` | No | Lado de una celda de movimiento, de 0.5 a 10 m. Por defecto: 1 |
| `HSS_EDGE_UPLOAD_URL` | No | URL base de la nube para subir la evidencia: `https://host[:puerto]`. Solo HTTPS. Sin credenciales, ruta, query ni fragmento. Sin esta variable, los hallazgos salen sin miniatura |
| `HSS_EDGE_UPLOAD_TOKEN` | Con `HSS_EDGE_UPLOAD_URL` | Token Bearer de subida: de 32 a 512 caracteres ASCII visibles. Es un secreto: viene solo de una variable de entorno y nunca va a un log |
| `HSS_EDGE_UPLOAD_CA_FILE` | No | Archivo PEM de la CA que firma el servidor de subida. Sin la variable, el proceso usa el almacén del sistema |

Notas:

- El `inventory` debe tener al menos 1 zona. Sin zona, la nube no crea hallazgos (ADR 0033, decisión abierta 3).
- El agente publica el `inventory` con su propio `softwareVersion` (`hss-edge/0.1.0`). `modelVersion`, `rulesVersion` y `zonesVersion` del `state` vienen del archivo.
- La telemetría envía `null` en cada valor sin fuente: batería, energía, temperatura, FPS y desfase de reloj. `link.type` es `other`.

## Fuente `camera-lab`

`src/hss_edge/sources/camera_lab.py` lee la API HTTP local del banco de `camera-lab`. El mapa campo a campo está en `docs/borde/02_mapa-camera-lab-a-contrato.md`.

- `hss-edge` no importa `camera-lab` ni `visionkit`. Habla con el banco solo por HTTP (ADR 0033).
- El banco no tiene autenticación y escucha solo en `127.0.0.1`. `hss-edge` debe compartir la red local del banco.
- La fuente solo lee (`GET`). No cambia el banco: no necesita la cabecera `Origin` de las escrituras del banco.
- Un hilo propio lee el banco cada `HSS_EDGE_CAMERA_LAB_POLL_SEC`. Un banco lento o caído no bloquea el agente.
- Si el hilo no termina una lectura en 3 períodos (30 s como mínimo), `state` informa la cámara fuera de línea.

Rutas que lee la fuente:

| Ruta | Uso |
| --- | --- |
| `/api/status` | Estado del video (`live`), resolución del cuadro y dibujos del banco (`overlays`) |
| `/api/anonimizacion` | Estado de la anonimización (`activa`), fuente (`visionkit`) y mosaico de la cámara (`camera_mosaic`) |
| `/api/health` | Anonimización por cámara (`camaras.panorama.anonimizada` y `error_anonimizacion`) y estado de la licencia (solo al log, como código) |
| `/api/observations` | Personas de ahora: recuadro y estado de casco y chaleco |
| `/api/epp/eventos?limit=100` | Últimos eventos, el más nuevo primero |
| `/api/epp/eventos/{id}.jpg` | Foto de un evento. El `id` debe cumplir `^[0-9a-f]{12}$` antes de entrar en la ruta |

Reglas:

1. Toda respuesta del banco es una entrada no confiable. Cada respuesta tiene un límite de bytes (256 KiB para JSON, 1 MiB para la foto), un plazo total de 3 s y una revisión de tipos. Ningún payload va a un log.
   - El plazo total cubre la conexión, la línea de estado, las cabeceras y el cuerpo. Un temporizador cierra el socket al vencer el plazo: un banco que entrega las cabeceras byte a byte, o que repite `100 Continue`, no detiene el hilo.
   - Una respuesta intermedia (1xx) como respuesta final es un error.
2. Un evento produce 1 solo `finding`, `closed`, con `closedAt` igual a `capturedAt`. `confidence` es 0.5 fijo y `condition` es `normal` (ADR 0033, decisión abierta 1). `modelVersion` viene del `inventory` y declara la fuente.
3. `findingId` es un UUID versión 5 del punto y del `id` del evento. Un reintento o un reinicio produce el mismo `findingId`.
4. La fuente guarda los `id` ya entregados al agente en `<HSS_EDGE_DATA_DIR>/camera-lab/seen.json` (2000 como máximo). Guarda un `id` en la llamada siguiente a `poll()`, cuando el evento ya está en el outbox. Si el proceso cae antes, el evento sale otra vez con el mismo `findingId` y la nube responde `repeated`.
5. La fuente no envía un evento de más de 1 h de antigüedad.
6. El recuadro: la fuente une el evento con la persona de `/api/observations` que tiene el mismo número de seguimiento. El número vive solo en memoria, 30 s como máximo (reloj monotónico) y 400 números como máximo. Ningún mensaje ni log lo lleva. Si la persona ya no está, `boxes` va vacía.
7. La zona del hallazgo: si el nombre de la zona del banco es un `zoneId` o un nombre de zona del `inventory`, la fuente envía ese `zoneId`. Si no, envía `null` y la nube elige la zona de la cámara.
8. Un evento sin tipo del contrato (`vehiculo`) o de una cámara sin `cameraId` en el `inventory` no sale. La fuente lo cuenta.

Cámara en línea: el banco informa video `live` y anonimización activa. La anonimización está activa si se cumplen las 2 condiciones:

- `/api/anonimizacion` informa el estado `activa`, la fuente `visionkit` y `camera_mosaic` nulo. La fuente `camara` (el mosaico de la propia cámara) no cuenta: el banco la marca como no verificada.
- `/api/health` informa `camaras.<rol>.anonimizada` verdadero y `error_anonimizacion` nulo. Un campo que falta no cuenta.

En otro caso la cámara queda fuera de línea en `state` y la fuente envía `evt/health` con `down` y `video_loss`. Un banco que no responde es el mismo caso: el proceso sigue en marcha y lee otra vez en el período siguiente.

ADVERTENCIA: falla cerrada de la foto. La fuente descarga, guarda y sube una foto solo si vio estas 2 condiciones sin cortes desde antes de la hora del evento:

1. La anonimización activa para la cámara del evento (reglas de arriba).
2. Los dibujos del banco apagados: `/api/status` informa `overlays` en `false`. Con los dibujos encendidos, la foto lleva los recuadros y el número de seguimiento de cada persona (`#4 C- V-`). Un valor que falta o que no es booleano cuenta como encendido. Solo la panorámica informa `overlays`: otra cámara nunca recibe foto.

- Orden de cada ciclo: primero la lista de eventos, después las 3 lecturas de estado. La foto de un evento listado es anterior a la lectura de la lista: el banco la toma al registrar el evento.
- El inicio de una prueba se toma después de la última de las 3 lecturas. Un banco que no responde es un corte de las 2 condiciones.
- Un evento con una hora posterior al inicio de las lecturas de estado del mismo ciclo no se confirma: sale sin foto. El hallazgo sale con su propio `capturedAt`. Si esa hora es futura, la nube la marca como desfase de reloj del borde y usa su hora de recepción (`apps/web/layers/tower/server/edge/map.ts`).
- Límite: la fuente lee el banco cada `HSS_EDGE_CAMERA_LAB_POLL_SEC`. Un cambio que se deshace entre 2 lecturas (dibujos encendidos y apagados otra vez) no se ve. `camera-lab` no ofrece un contador de cambios (ADR 0033, riesgo aceptado).
- En otro caso el hallazgo sale sin miniatura y sin manifiesto. El log dice el motivo con un código: `anonymization_not_confirmed`, `drawings_not_confirmed_off`, `event_after_the_proof` o `upload_queue_full`.
- Al iniciar, los eventos anteriores a la primera lectura salen sin foto.
- El banco de `camera-lab` enciende sus dibujos en cada inicio y no los guarda. En desarrollo, `infra/camera-lab/entrypoint.py` los apaga con `POST /api/overlays`. En un punto real, alguien debe apagarlos: `hss-edge` solo lee el banco.

`observations` (`src/hss_edge/observer.py`):

- Períodos alineados a múltiplos de `HSS_EDGE_OBSERVATION_PERIOD_SEC`. El primer período, incompleto, no sale.
- Zonas: las zonas `monitoring` del `inventory` que incluyen la cámara y activan `no_helmet` o `no_vest`. Hoy cada zona cubre el cuadro completo: el borde no tiene la proyección de metros a imagen.
- Una persona con los pies dentro de la zona al menos 1 vez en el período es 1 observación. Es `noHelmet` o `noVest` si una lectura vio el elemento faltante. Es `compliant` si ninguna lectura vio un faltante y al menos 1 lectura vio casco y chaleco.
- Una persona solo con estados desconocidos cuenta como observación, sin cumplimiento ni incumplimiento. Una persona sin número de seguimiento no cuenta.
- `dataGap` es `true` si una lectura no tuvo datos (banco caído, sin video o sin anonimización) o si las lecturas cubren menos de la mitad del período.
- Límite de memoria: cada zona guarda 1000 números de seguimiento por período como máximo. Un número nuevo sobre el límite no cuenta, el período sale con `dataGap` en `true` y el log registra la cantidad descartada (`camera-lab observations capped`).

## Fuente `api` (API de entrada del borde)

Borrador v1 (ADR 0034). La percepción envía sus datos a `hss-edge` por HTTP local. La guía para quien envía está en `docs/borde/06_api-de-entrada.md`. La especificación es `src/hss_edge/api/openapi.json`.

- El servidor usa `http.server` de la librería estándar y `jsonschema`. No agrega dependencias.
- El servidor valida cada cuerpo con los esquemas de `openapi.json`. Un cambio de la API empieza en ese archivo.
- Cada llamada exige el token Bearer. La comparación es en tiempo constante.
- La API no usa TLS: escucha solo en `127.0.0.1`. `0.0.0.0` exige `HSS_EDGE_API_ALLOW_NON_LOOPBACK=1` y el log lo advierte.
- Límites: 16 KiB de cabeceras, 256 KiB por cuerpo JSON, 1 MiB por foto, 5 s por petición (2 s para la cabecera), 8 conexiones y colas con tope.
- Límites por cámara: 10 muestras por segundo, 1 evento nuevo por segundo (ráfaga de 20) y 1 cambio de estado cada 5 s (ráfaga de 10). Sobre el límite: 429.
- Con 4000 hallazgos o más pendientes en el outbox, el borde responde 429 a los eventos nuevos. Desde 4500, responde 429 también a los cierres.
- Toda respuesta 401 cierra la conexión. Con las 8 conexiones ocupadas, una conexión nueva reemplaza a la más antigua que no mostró el token.
- Un error lleva códigos y rutas. Nunca lleva el valor recibido.
- `findingId` es un UUID versión 5 del punto y del `eventId` del emisor. El borde guarda los últimos 2000 eventos en `<HSS_EDGE_DATA_DIR>/api/events.json`: un reintento no crea otro hallazgo.
- El hallazgo sale de inmediato, con el anuncio de la foto. La foto llega después (`PUT /v1/events/{eventId}/thumbnail`), entra en la subida de evidencia y el manifiesto sale. La nube responde 404 a la subida hasta recibir el manifiesto: el borde reintenta.
- ADVERTENCIA: falla cerrada de la foto. El borde acepta una foto solo si la cámara informó `anonymization: active` sin cortes desde antes de la captura del evento hasta la llegada de la foto. Un informe `inactive`, 30 s sin informe (la edad se cuenta desde `observedAt`), un salto del reloj del equipo de más de 2 s o un reinicio cortan la prueba. Una racha nueva de informes `active` no sirve para un evento anterior. Sin la prueba, el hallazgo sale con `evidence.thumbnail: null` y la foto recibe 409, de forma definitiva.
- `hss-edge` no comprueba la imagen. Confía en la declaración de la percepción.
- Una cámara está en línea solo con un informe `online: true` de los últimos 30 s. Un emisor que calla produce `down` con `video_loss`.
- El número de seguimiento (`track`) vive solo en memoria, dentro del período en curso. No sale en un mensaje, un log, un archivo ni una respuesta.
- Movimiento: el borde agrega las muestras por celda y por período. Guarda en memoria los últimos 12 períodos por cámara. El dato no sale del borde (`GET /v1/movement`). Sin `cameraId`, la respuesta trae el período en curso y los 2 últimos cerrados por cámara.

### Emisor de ejemplo

`dev/api_sender/sender.py` ocupa el lugar de la percepción en desarrollo. Usa solo la librería estándar. No entra en el paquete ni en la etapa de producción de la imagen: el stack lo monta como volumen.

- Exige `API_SENDER_SIMULATED_ONLY=1`.
- Lee la verdad de la cámara virtual en `GET /truth/<cámara>/latest` del simulador, con `SIM_TRUTH_TOKEN`.
- Su foto es `dev/api_sender/placeholder.jpg`, una carta de ajuste sintética de 320 × 180. No muestra personas.
- Abre como máximo 1 evento del mismo tipo y zona cada 30 s.
- `make edge-test` ejecuta sus tests.

## Subida de evidencia

`src/hss_edge/uploader.py` copia el protocolo del borde simulado (`apps/simulator/src/edge/uploader.ts`):

```text
PUT {HSS_EDGE_UPLOAD_URL}/api/edge/v1/evidence/{findingId}/thumbnail
Authorization: Bearer <HSS_EDGE_UPLOAD_TOKEN>    Content-Type: image/jpeg
Content-Length: <bytes>                          X-Content-SHA256: <hex>    X-Point-Id: <punto>
```

1. La fuente descarga la foto, la guarda en `<HSS_EDGE_DATA_DIR>/uploads/files` (modo 0600) y calcula el SHA-256.
2. El agente publica el `finding` con el descriptor de la miniatura y después el manifiesto `evt/evidence`.
3. Un hilo propio sube el archivo. Antes de cada envío, revisa otra vez el tamaño y el SHA-256. Los bytes que salen son los del manifiesto.

- 200, 201 y 409 significan guardado. 404, 408, 425, 429, 5xx y los errores de red se reintentan, con espera exponencial de 2 s a 60 s y 10 intentos como máximo (cerca de 5 min). Otro estado es final.
- La nube responde 404 mientras no recibe el manifiesto por MQTT. Por eso el 404 se reintenta.
- Los trabajos viven en `<HSS_EDGE_DATA_DIR>/uploads/jobs`. Sobreviven a un reinicio.
- Límite de disco: 200 trabajos y 64 MiB de archivos como máximo. La carpeta comparte el disco con el outbox. Sobre el límite, la fuente no guarda la foto: el hallazgo sale sin miniatura y el log registra `evidence queue full: file refused` con un contador.
- Al iniciar, el proceso borra cada archivo de `uploads/files` sin trabajo (una caída entre las 2 escrituras) y cada archivo `.tmp`.
- TLS 1.2 como mínimo, con verificación de la cadena y del nombre del servidor. `http.client` no sigue redirecciones: el token nunca sale hacia otro host.
- El token nunca va a un log ni a la representación de la configuración.

## Doble de `visionkit`

ADVERTENCIA: el doble no es un anonimizador. Oculta solo las cabezas que informa el simulador. Úsalo solo con el video del mundo simulado, sin personas reales.

`dev/visionkit_standin/visionkit/` es un doble de prueba del SDK privado `visionkit` (ADR 0033). No es `visionkit`.

- Implementa solo las llamadas que hace `camera-lab` (commit `623d02c`). No ejecuta modelos y no mira la imagen.
- Toma los datos del mundo simulado (`_truth.py`). El flujo codificado `lab-p01-pan1` lleva un código de cuadro: el tick del mundo en que el simulador dibujó el cuadro. El doble lee el código y pide la verdad de ese tick al simulador (`GET /truth/p01-pan1?tick=<n>`, puerto 8710).
- La verdad trae cada persona visible: recuadro, recuadro de la cabeza, casco, chaleco y celular. El detector de EPP y el de celular devuelven esas personas, con el recuadro en píxeles del cuadro recibido.
- El anonimizador cubre la cabeza de cada persona con un parche plano de su color medio: el recuadro de la cabeza y el margen `padding` (25 %), ampliado a la cuadrícula de 8 px de los bloques de luminancia del JPEG. Así la luminancia de la cabeza sigue plana en la foto del evento. Después estampa el aviso "DOBLE DE PRUEBA - SOLO VIDEO SIMULADO" en una franja negra al pie del cuadro. El aviso no tapa el código de cuadro.
- Falla cerrada: si el código no se lee, o si el simulador no tiene la verdad de ese tick, el anonimizador devuelve un cuadro negro y los detectores no devuelven personas. Una cámara real no tiene código: ninguna imagen suya sale del doble.
- Exige `VISIONKIT_STANDIN_SIMULATED_ONLY=1`. Sin la variable, ninguna clase funciona y la licencia queda negada (falla cerrada).
- Configuración, leída 1 vez y validada: `VISIONKIT_STANDIN_TRUTH_URL` (`http://<host>:<puerto>`, sin credenciales ni ruta), `VISIONKIT_STANDIN_CAMERA` (`p01-pan1`) y `VISIONKIT_STANDIN_TRUTH_TOKEN_FILE` (por defecto `/run/camera-lab/truth-token`). El archivo del token es del usuario del proceso, con modo 0600 o 0400, sin enlace simbólico. Una configuración inválida detiene cada clase. El token no va a un argumento, a un log ni a un mensaje de error.
- Cliente HTTP: biblioteca estándar, 1 conexión persistente por hilo, plazo de 0,3 s, respuesta de 256 KiB como máximo, cada campo revisado con límites. Caché de 64 ticks. Tras una falla de red, el cliente espera 1 s antes de otra petición.
- No entra en ninguna imagen. El contenedor de desarrollo de `camera-lab` monta `dev/visionkit_standin/visionkit` en modo lectura y lo pone en `PYTHONPATH` (`infra/compose.camera-lab.yaml`). No entra en el paquete `hss-edge` ni en su imagen: está fuera de `src/` y `.dockerignore` no la incluye. `tests/test_packaging.py` lo comprueba.
- `dev/visionkit_standin/truth_check.py` compara una miniatura de `P-11` con la verdad del simulador. Solo lo usa `make edge-e2e` (grupo v), dentro del contenedor `camera-lab`.
- ruff revisa la carpeta. mypy no la revisa: importa numpy y OpenCV, que `uv.lock` no tiene.

Tests del doble (`dev/visionkit_standin/tests/test_standin.py`, 87 tests):

- Los tests de lógica pura (guarda, licencia, bits del código contra `frame_code_vectors.json`, configuración, archivo del token y cliente contra un simulador falso en `127.0.0.1`) corren en `make edge-test`, sin numpy ni OpenCV.
- Los tests con imagen (lectura del código en 3 tamaños, tras JPEG con calidad 80 y tras un desenfoque; cuadro negro sin código o sin verdad; recuadros en píxeles; cabeza plana; aviso fuera del código) necesitan numpy y OpenCV. En `make edge-test` se omiten.
- `scripts/standin-test.sh` ejecuta los 87 tests en la imagen `gchub-camera-lab:dev` (la construye `make edge CAMERA_LAB_DIR=<ruta>`). El script instala pytest desde `uv.lock` (grupo de desarrollo, con hashes) en una carpeta temporal y lo monta en modo lectura. El contenedor corre sin red, sin root y con la raíz de solo lectura.
- `frame_code_vectors.json` es la copia normativa del código de cuadro. Un test de Vitest del simulador lo lee (`apps/simulator/src/video/frame-code.spec.ts`). No lo cambies sin cambiar el simulador.

## Cómo ejecutar los tests

El equipo no necesita Python ni uv. Los comandos usan contenedores con imágenes fijadas por etiqueta y digest.

`make edge-test` (`scripts/edge-test.sh`) ejecuta todas las verificaciones: `uv lock --check`, ruff, mypy y pytest en Python 3.10 y 3.12, los vectores con Vitest y `validate-events.ts` sobre los eventos de pytest. El job `edge` del CI ejecuta el mismo comando. Los pasos de abajo hacen lo mismo a mano.

- El script monta solo `apps/edge`, `packages/edge-contract` e `infra/sim/mosquitto.acl`, en modo de lectura. Las herramientas no ven `.env` ni `.git`.
- ruff, mypy y pytest corren sin red (`--network none`). Solo `uv lock --check` y `uv sync --locked` usan la red.
- El script define `HSS_EDGE_REQUIRE_OPENSSL=1`. Con esa variable, los tests de TLS fallan si la imagen no tiene `openssl`. Sin la variable, los tests se omiten.

1. Extrae el binario de uv de su imagen a una carpeta temporal:

   ```sh
   UV_IMAGE=ghcr.io/astral-sh/uv:0.13.12@sha256:9a080616fc96583cc7014041433121eec66b0e00d255a25b4d9ba81397716fbb
   mkdir -p /tmp/hss-edge && cid=$(docker create "$UV_IMAGE") && docker cp "$cid:/uv" /tmp/hss-edge/uv && docker rm "$cid"
   ```

2. Ejecuta las verificaciones desde la raíz del repositorio. Cambia la imagen a `python:3.10-slim-bookworm@sha256:5be5aaecb962a41567bc8041f1e9e3432cb085b037fe057f9a562630b2e4b370` para probar Python 3.10:

   ```sh
   docker run --rm --user "$(id -u):$(id -g)" -e HOME=/tmp/home -e UV_CACHE_DIR=/tmp/home/cache \
     -e UV_PROJECT_ENVIRONMENT=/tmp/home/venv -e UV_PYTHON_DOWNLOADS=never \
     -v /tmp/hss-edge/uv:/usr/local/bin/uv:ro -v "$PWD:/repo:ro" -w /repo/apps/edge \
     python:3.12-slim-bookworm@sha256:44cf1793efa7c7a476bb0f2cff81443f4a072c90c1cb127e2924933daa3e8c64 \
     sh -c 'uv sync --locked && uv run --locked ruff check && uv run --locked ruff format --check && uv run --locked mypy && uv run --locked pytest'
   ```

Los tests leen archivos de `packages/edge-contract`. Ejecútalos desde el repositorio completo.

## Stack de desarrollo

`make edge` levanta `hss-edge` como punto `P-11`, junto al mundo simulado (`infra/compose.edge.yaml`).

1. Levanta el stack: `make up` o `make dev`.
2. Ejecuta `make edge`. El comando construye `gchub-edge:dev`, inicia el servicio `hss-edge` y espera la línea `mqtt connected` (60 s como máximo).
3. Revisa los logs con `docker compose --env-file .env -f infra/compose.yaml -f infra/compose.sim.yaml -f infra/compose.dev.yaml -f infra/compose.edge.yaml logs hss-edge`.

- `make up` y `make dev` no inician `hss-edge` (perfil `edge`). `make down` y `make reset` lo detienen y lo borran.
- `hss-edge` llega al broker por el contenedor `link`, igual que el borde simulado. Las fallas del enlace también aplican a `P-11`.
- El servicio monta solo la carpeta `P-11` del volumen de la PKI, en modo lectura.
- El outbox vive en el volumen `edge-data`. Sobrevive a un reinicio. `make reset` lo borra.
- PRECAUCIÓN: la nube guarda el `inventory` de `P-11` en SQL Server. `P-11` sigue en la flota (offline) después de detener `hss-edge`, también tras `make down` y `make up`. Solo `make reset` lo borra. `make smoke` cuenta solo los puntos `P-01` a `P-10`. Las pruebas de navegador no: mientras `P-11` exista, 6 pruebas de P3, P4 y P9 fallan por el conteo (`e2e/README.md`).
- PRECAUCIÓN: si el volumen de la PKI se creó sin `P-11`, el servicio `pki` crea toda la PKI otra vez (una CA nueva). Ejecuta `make down` y `make up` antes de `make edge`.
- `make edge` toma el período de observación y el latido del stack en marcha (`make up OBSERVATION_PERIOD=60 HEARTBEAT=15`). Una variable de la llamada tiene prioridad.

### Con la fuente `camera-lab` (etapa 3)

ADVERTENCIA: el doble de `visionkit` no es un anonimizador. Usa esta forma solo con la cámara virtual del simulador.

`make edge CAMERA_LAB_DIR=<ruta de un clon de camera-lab>` agrega `infra/compose.camera-lab.yaml`:

1. Construye `gchub-edge:dev` y `gchub-camera-lab:dev` con `scripts/camera-lab-image.sh` (`infra/camera-lab/Dockerfile.dev`, desde el clon). El script resuelve la ruta a una carpeta absoluta y rechaza otro valor. Make rechaza un valor con `$`.
2. Inicia `edge-upload`, el punto TLS de desarrollo de la subida.
3. Inicia `hss-edge` con `HSS_EDGE_SOURCE=camera-lab`, `HSS_EDGE_UPLOAD_URL=https://web:8443` y la CA de `edge-upload`.
4. Actualiza el simulador y MediaMTX si el stack corre sin la verdad de los flujos codificados (`SIM_TRUTH_TOKEN`).
5. Inicia `camera-lab` dentro del espacio de red de `hss-edge`, sobre el flujo codificado `lab-p01-pan1`. El entrypoint pide las zonas al simulador, escribe el token de la verdad en un archivo privado y apaga los dibujos del banco.
6. Espera la línea `camera-lab camera online` (180 s como máximo) y la línea `mqtt connected`.

- `make edge-e2e` prueba la cadena completa (unos 3 min).
- `make edge` sin `CAMERA_LAB_DIR` y sin `SOURCE` vuelve a la fuente `fake` y borra los contenedores `camera-lab`, `edge-upload` y `edge-sender`.
- `make reset` borra también el volumen `edge-upload-tls` (llave y CA de `edge-upload`).
- Detalle, decisiones y límites: `docs/borde/05_integracion-camera-lab-con-doble.md`.

### Con la fuente `api` (ADR 0034)

ADVERTENCIA: usa esta forma solo con datos simulados.

`make edge SOURCE=api` agrega `infra/compose.edge-api.yaml`:

1. Comprueba que el simulador corre con `SIM_TRUTH_TOKEN`.
2. Construye `gchub-edge:dev` e inicia `edge-upload`.
3. Inicia `hss-edge` con `HSS_EDGE_SOURCE=api`. Docker publica el puerto solo en `127.0.0.1:8780` del equipo. El token es `SIM_EDGE_API_TOKEN` de `.env` (`make sim-env` lo crea).
4. Inicia el emisor de ejemplo (`edge-sender`) y espera la línea `api camera state` con el estado `ok` (90 s como máximo).

- `make edge SOURCE=api SENDER=0` no inicia el emisor: otro proceso envía los datos.
- `SOURCE=api` y `CAMERA_LAB_DIR` no van juntos: los 2 archivos de Compose definen la fuente de `hss-edge`.
- Guía y ejemplos `curl`: `docs/borde/06_api-de-entrada.md`.

## Imagen

```sh
docker build --target runtime -t gchub-edge:dev apps/edge
```

- La etapa `build` instala las dependencias de `uv.lock` con `uv sync --locked --no-dev --no-build`: solo wheels. Una dependencia sin wheel hace fallar el build.
- uv construye el paquete con su backend propio (`uv_build`, construcción directa), con `--offline`. Si el paso necesita una descarga, falla.
- `tests/test_packaging.py` comprueba que la versión de la imagen de uv está dentro del rango `uv_build` de `pyproject.toml`.
- La etapa `runtime` tiene Python y el entorno virtual. No tiene `pip`, `ensurepip` ni `uv`.
- La etapa `runtime` actualiza 15 paquetes de Debian (glibc, util-linux, PAM y zlib) con `apt-get install --only-upgrade`. Motivo: la imagen base fijada tiene avisos altos con corrección y el escaneo de la imagen falla. Es temporal: quita cada paquete de la lista cuando el digest de la imagen base lo traiga corregido.
- El proceso corre con el usuario `edge` (uid 10001). `ENTRYPOINT ["python", "-m", "hss_edge"]`.
- El stack de desarrollo construye la imagen con `EDGE_UID=1000`. Motivo: la PKI de desarrollo entrega cada llave del borde al uid 1000, con modo 0600.
- El inventario de ejemplo queda en `/etc/hss-edge/inventory.P-11.json`.
- SIGTERM y SIGINT detienen el agente: publica `state` con `online: false`, vacía el outbox (5 s como máximo) y se desconecta sin Will.

## Conformidad con el contrato

El contrato tiene 2 implementaciones: TypeScript (`packages/edge-contract`) y Python (este paquete).

- `src/hss_edge/contract/edge-contract.schema.json` es una copia exacta de `packages/edge-contract/schema/edge-contract.schema.json`. Un test compara los 2 archivos byte a byte. Si el contrato cambia, copia el archivo otra vez.
- `packages/edge-contract/vectors/*.json` tiene casos válidos e inválidos de cada mensaje que el borde envía. Vitest (`src/vectors.spec.ts`) comprueba el veredicto con el parser real de TypeScript. pytest (`tests/test_vectors.py`) comprueba el mismo veredicto en Python.
- `packages/edge-contract/scripts/validate-events.ts` valida un archivo NDJSON de eventos con el contrato real. Si `HSS_EDGE_DUMP_DIR` tiene una carpeta, pytest escribe ahí `events.ndjson` con cada evento que el agente publicó en los tests:

  ```sh
  # 1. pytest con HSS_EDGE_DUMP_DIR=/tmp/dump (agrega -e HSS_EDGE_DUMP_DIR y un volumen al comando de los tests)
  # 2. Validación con Node 24:
  node packages/edge-contract/scripts/validate-events.ts /tmp/dump/events.ndjson
  ```

Diferencias entre Python y JavaScript que el validador corrige:

- `pattern` del JSON Schema: Python `re` acepta dígitos no ASCII en `\d` y un salto de línea final antes de `$`. El validador compila los patrones en modo ASCII y con `$` solo al final del texto, como JavaScript.
- Hora: `iso_to_epoch_ms` calcula la duración de `observations` igual que `Date.parse`.
- `z.string().trim().min(1)`: el JSON Schema acepta un texto de blancos. `rules.py` lo rechaza.

Diferencia conocida: Zod recorta los blancos antes de medir el largo máximo. El JSON Schema mide el texto completo. Un texto con blancos en los extremos y largo mayor que el máximo es válido en TypeScript e inválido en Python. Python es más estricto: el borde no envía ese texto.

## Dependencias

Regla: `AGENTS.md` sección 7. Las versiones exactas y los hashes SHA-256 de cada archivo están en `uv.lock`.

| Paquete | Versión | Uso | Licencia | Última versión |
| --- | --- | --- | --- | --- |
| `paho-mqtt` | 2.2.0 | Cliente MQTT 5 con TLS, Will y sesión persistente | EPL-2.0 OR BSD-3-Clause. GC-HUB usa la opción BSD-3-Clause | 2026-11-04 |
| `jsonschema` | 4.26.0 | Valida el `data` de cada mensaje con el JSON Schema del contrato | MIT | 2026-01-07 |

Motivos:

- `paho-mqtt` es el cliente MQTT de Eclipse para Python. Soporta MQTT 5, TLS con `ssl.SSLContext` propio y reconexión con espera exponencial. La librería estándar de Python no tiene un cliente MQTT.
- `jsonschema` aplica el JSON Schema generado del contrato sin copiar las reglas a mano. Así un cambio del contrato llega a Python con la copia del archivo.

Dependencias transitivas de ejecución (todas MIT, salvo `typing-extensions`): `attrs` 26.1.0, `jsonschema-specifications` 2025.9.1, `referencing` 0.37.0, `rpds-py` (2026.9.1; 0.30.0 en Python 3.10) y `typing-extensions` 4.16.0 (PSF-2.0, solo Python < 3.13).

- `jsonschema-specifications` (2025-09) y `referencing` (2025-10) no tienen una versión de los últimos 12 meses. Las mantiene el mismo autor de `jsonschema`, que sí tiene una versión reciente.
- `rpds-py` es una extensión nativa (Rust). Tiene wheels para `x86_64` y `aarch64` (ZED Box).

Dependencias de desarrollo (no entran en la imagen): `pytest`, `ruff`, `mypy`, `types-jsonschema` (Apache-2.0). `mypy` trae `pathspec` (MPL-2.0): es solo una herramienta de desarrollo y no se distribuye.

Vulnerabilidades: `uv audit --frozen` (OSV) informa "Found no known vulnerabilities" para Python 3.12 y 3.10 (2026-12-11). `uv audit` es experimental en uv 0.13.12.

Cuarentena de versiones: `[tool.uv] exclude-newer = "7 days"` copia la regla `minimumReleaseAge` de `pnpm-workspace.yaml`. `uv.lock` guarda el período (`exclude-newer-span = "P7D"`), no una fecha. Un lockfile antiguo sigue válido con `--locked`: uv no lo resuelve otra vez.

Para cambiar una dependencia:

1. Cambia `pyproject.toml`.
2. Ejecuta `uv lock` en el contenedor de los tests.
3. Ejecuta `uv audit --frozen`.
4. Justifica la dependencia en este archivo y en la descripción del pull request.

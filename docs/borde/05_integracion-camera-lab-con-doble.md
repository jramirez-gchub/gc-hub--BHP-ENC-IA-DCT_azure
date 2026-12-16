# 5. Integración de `camera-lab` con el doble de `visionkit` (etapa 3)

Este documento explica cómo levantar la cadena completa en desarrollo y qué demuestra. La decisión está en el [ADR 0033](../adr/0033-borde-real-hss-edge-sobre-camera-lab.md), etapa 3.

ADVERTENCIA: el doble de `visionkit` no es un anonimizador. Oculta solo las cabezas que informa el simulador. Usa esta integración solo con el video del mundo simulado. Nunca conectes una cámara real al banco de desarrollo.

## 5.1 La cadena

```text
cámara virtual p01-pan1, flujo codificado lab-p01-pan1 (simulador, MediaMTX, RTSP)
  └─▶ camera-lab (banco, con el doble de visionkit)        contenedor camera-lab
        │   └─▶ verdad del cuadro: GET simulator:8710/truth/p01-pan1?tick=<n> (token SIM_TRUTH_TOKEN)
        └─▶ hss-edge, fuente camera-lab (GET 127.0.0.1:8765) contenedor hss-edge, punto P-11
              ├─▶ MQTT 5 con mTLS ─▶ link ─▶ broker ─▶ nube
              └─▶ HTTPS ─▶ edge-upload ─▶ link ─▶ nube (PUT de la miniatura)
```

| Pieza | Imagen | Archivo | Qué hace |
| --- | --- | --- | --- |
| `camera-lab` | `gchub-camera-lab:dev` | `infra/camera-lab/Dockerfile.dev`, `infra/camera-lab/requirements.txt`, `infra/camera-lab/entrypoint.py`, `scripts/camera-lab-image.sh` | El banco lee la cámara virtual, toma las personas del simulador con el doble, aplica las zonas y guarda eventos con foto |
| `hss-edge` | `gchub-edge:dev` | `infra/compose.edge.yaml`, `infra/compose.camera-lab.yaml` | Lee el banco y habla con la nube por el contrato borde–nube |
| `edge-upload` | `gchub-edge:dev` | `apps/edge/dev/upload_tls_proxy.py` | Punto TLS de desarrollo delante de la aplicación, para la subida de evidencia |
| `edge-observer` | `gchub-edge:dev` | `apps/edge/dev/mqtt_observe.py` | Observador MQTT de solo lectura. Solo lo usa `make edge-e2e` |

`camera-lab` no entra al repositorio. El stack toma un clon local con `CAMERA_LAB_DIR=<ruta>`.

## 5.2 Cómo se ejecuta

Requisitos: Docker con Compose, GNU Make y un clon de `camera-lab` (rama `integra/zedbox`, probado con `623d02c`).

1. Levanta el stack con períodos cortos: `make up OBSERVATION_PERIOD=60 HEARTBEAT=15`.
2. Levanta el borde con el banco: `make edge CAMERA_LAB_DIR=<ruta del clon>`. El comando construye las 2 imágenes y espera la línea `camera-lab camera online` (180 s como máximo).
3. Ejecuta la prueba de extremo a extremo: `make edge-e2e` (unos 6 min).
4. Opcional: ejecuta los 87 tests del doble en la imagen de `camera-lab`: `./scripts/standin-test.sh`.
5. Para volver a la fuente `fake`, ejecuta `make edge` sin `CAMERA_LAB_DIR`. El comando borra los contenedores `camera-lab` y `edge-upload`.
6. Al terminar, ejecuta `make down`. Ejecuta `make reset` antes de las pruebas de navegador: borra `P-11` de la base de desarrollo.

- `make edge` toma el período de observación y el latido del stack en marcha. Una variable de la llamada (`OBSERVATION_PERIOD`, `HEARTBEAT`) tiene prioridad.
- `make edge CAMERA_LAB_DIR=<ruta>` necesita la verdad de los flujos codificados en el simulador (`SIM_TRUTH_TOKEN`). El comando agrega la variable a `.env` (`make sim-env`) y ejecuta `up --no-build --no-deps simulator`: Compose crea otra vez el simulador solo si cambió su configuración. El comando no construye la imagen del simulador: `make up` lo hace. Si MediaMTX corre sin la ruta `lab-`, el comando lo crea otra vez. Un simulador nuevo empieza el mundo de nuevo.
- `make up` y `make dev` nunca inician estos servicios (perfiles `edge`, `camera-lab` y `edge-e2e`).
- `make down` y `make reset` borran sus contenedores. `make reset` borra también los volúmenes `edge-data` y `edge-upload-tls`.
- PRECAUCIÓN: cada inicio del contenedor `camera-lab` crea eventos nuevos, porque la carpeta de datos del banco es un tmpfs. Cada evento es un hallazgo nuevo de `P-11` en la base de desarrollo.
- `CAMERA_LAB_DIR` llega al shell solo por el entorno y entre comillas. `scripts/camera-lab-image.sh` la resuelve a una carpeta absoluta con `cd -- … && pwd -P` y rechaza un valor que no es una carpeta. Make rechaza un valor con `$` antes de ejecutar un comando.

## 5.3 Decisiones del stack de desarrollo

### Espacio de red

El banco escucha solo en `127.0.0.1:8765` y no tiene autenticación. `camera-lab` corre dentro del espacio de red de `hss-edge` (`network_mode: service:hss-edge`).

- El espacio de red es de `hss-edge`. Un reinicio del contenedor `camera-lab` no corta el enlace MQTT de `P-11`.
- Los 2 contenedores comparten la red, no los archivos. La llave MQTT de `P-11` y el token de subida quedan fuera del alcance de `camera-lab`.
- ADVERTENCIA: `camera-lab` es código externo y alcanza la red `site` y la salida a internet de Docker. La consola del simulador (`simulator:8700`) no pide token con el valor por defecto `SIM_CONTROL_AUTH=off`, y su revisión de la cabecera `Host` no detiene a un cliente que la falsifica. Desde `camera-lab`, código externo puede mover el mundo simulado. Es un riesgo aceptado solo de desarrollo (sección 5.9).
- Si `hss-edge` se reinicia, `camera-lab` pierde la red: `make edge CAMERA_LAB_DIR=<ruta>` crea los 2 contenedores otra vez.

### Punto TLS de la subida

`hss-edge` sube la evidencia solo por `https://` y verifica el certificado. La aplicación de desarrollo escucha en HTTP (`web:3100`). El producto no recibe un interruptor inseguro: el stack agrega `edge-upload`.

1. Al primer inicio, `edge-upload` crea una CA privada y un certificado de servidor para el nombre `web`, con el binario `openssl` de la imagen. Borra la llave de la CA al terminar.
2. `edge-upload` guarda la llave del servidor en el volumen `edge-upload-tls` (`key/`, modo 0600). Solo `edge-upload` monta esa carpeta.
3. `hss-edge` monta solo `ca/ca.crt`, en modo lectura (`HSS_EDGE_UPLOAD_CA_FILE`).
4. `hss-edge` llama a `https://web:8443`. `extra_hosts` lleva el nombre `web` a la dirección fija de `edge-upload` (`10.231.77.250`). El servidor de desarrollo de la aplicación ya acepta el nombre `web`.
5. `edge-upload` copia los bytes a `web:3100` de la red `site`, que es el contenedor `link`. La subida de `P-11` pasa por el mismo enlace que la del borde simulado: las fallas del enlace también aplican.

El tramo `edge-upload` → `link` → `web` va en HTTP dentro de las redes de Docker, igual que la subida del borde simulado.

### Credencial RTSP

- La credencial de lectura de las cámaras viene de `SIM_RTSP_READ_USER` y `SIM_RTSP_READ_PASS`, por variables de Compose.
- `infra/camera-lab/entrypoint.py` la escribe en `/run/camera-lab/credenciales.dat` (tmpfs, modo 0600), con el formato del modo kit de `camera-lab`.
- El entrypoint se inicia otra vez (`execve`) con un entorno sin las 2 variables. Después arranca el banco como proceso hijo: `camera-lab kit serve --config /run/camera-lab/kit.json`. La URL RTSP no lleva credencial y ningún argumento del proceso la lleva.
- El entorno inicial del proceso 1 del contenedor (el entrypoint) y el del banco no tienen las 2 variables. `make edge-e2e` lo comprueba en `/proc/1/environ`.

### Datos del doble: código de cuadro y verdad del simulador

El doble no ejecuta modelos. Toma las personas del mundo simulado, cuadro por cuadro:

1. El simulador entrega el flujo `rtsp://mediamtx:8554/lab-p01-pan1`: los cuadros de `p01-pan1` con un código de cuadro en la franja del OSD. Los flujos existentes no cambian.
2. El código es 1 fila de 28 celdas blancas y negras: sincronía `1010`, 16 bits del tick del mundo (módulo 65536) y un CRC-8. A 1280 × 720, cada celda mide 8 px y el código ocupa el rectángulo `[760, 1, 240, 24]` con su borde negro. La copia normativa es `apps/edge/dev/visionkit_standin/tests/frame_code_vectors.json`.
3. El doble lee el código en el cuadro que recibe. El umbral es el punto medio entre las celdas blancas y negras de la sincronía. El doble exige la sincronía, el borde negro y el CRC.
4. El doble pide la verdad de ese tick: `GET http://simulator:8710/truth/p01-pan1?tick=<n>`, con el token `SIM_TRUTH_TOKEN`. La verdad trae cada persona visible: recuadro, recuadro de la cabeza, casco, chaleco, celular, posición en el suelo en metros (`ground`, desde el 2026-12-15) y un número de seguimiento propio del simulador (nunca el id del actor). El doble no usa `ground`.
5. El detector de EPP y el de celular devuelven esas personas. El anonimizador cubre cada cabeza con un parche plano de su color medio: el recuadro de la cabeza y el margen `padding` (25 %), ampliado a la cuadrícula de 8 px de los bloques de luminancia del JPEG. Después estampa el aviso "DOBLE DE PRUEBA - SOLO VIDEO SIMULADO" al pie del cuadro.

- Falla cerrada: sin código legible, sin respuesta del simulador (plazo de 0,3 s) o sin la verdad del tick, el anonimizador entrega un cuadro negro y los detectores no entregan personas. Una cámara real no tiene código: ninguna imagen suya sale del doble.
- El simulador guarda la verdad de un cuadro 5 min. Un reinicio del mundo la borra.
- Medido el 2026-12-12 en la cadena real (H.264 de 1100 kbit/s de MediaMTX y JPEG con calidad 80 del banco): el doble leyó el código en 20 de 20 cuadros de `/api/frame.jpg`.
- En la panorámica de 180°, una persona a 20 m mide unos 5 × 12 px y su cabeza unos 3 px. El parche mide 8 × 8 px como mínimo: tapa la cabeza y deja visible el resto de la persona. La alineación con los bloques de luminancia del JPEG deja plana la luminancia de la cabeza en la foto: sin ella, la prueba del 2026-12-12 midió una desviación de hasta 16. El color del parche puede tomar un tinte de la escena vecina (los bloques de color del JPEG miden 16 px). Ese tinte no viene de la cabeza: el doble la reemplaza antes del JPEG.

### Token de la verdad

- `SIM_TRUTH_TOKEN` es un secreto distinto de `SIM_RAW_TOKEN` (el token del video crudo). `scripts/generate-dev-env.mjs --add-missing` lo crea (`make up`, `make sim-env`). El simulador rechaza un valor igual al de `SIM_RAW_TOKEN`.
- El contenedor `camera-lab` recibe solo `SIM_TRUTH_TOKEN`, en la variable `CAMERA_LAB_TRUTH_TOKEN`. Nunca recibe `SIM_RAW_TOKEN`.
- El entrypoint lo escribe en `/run/camera-lab/truth-token` (tmpfs, modo 0600) y lo quita del entorno del banco, igual que la credencial RTSP. El doble lo lee del archivo (`VISIONKIT_STANDIN_TRUTH_TOKEN_FILE`). No va en un argumento ni en un log.
- Sin el token en el simulador, las rutas `/truth/*` y el flujo `lab-` responden 404: el entrypoint no recibe las zonas, termina con el código 2 y dice qué hacer (`make up`, después `make edge CAMERA_LAB_DIR=<ruta>`).

### Zonas y fuentes

`hss-edge` solo lee el banco (GET). Las zonas y la selección de fuentes deben existir antes del inicio del banco.

- Al iniciar, el entrypoint pide las zonas del suelo de la cámara, ya proyectadas a la imagen: `GET /truth/p01-pan1/zones`. Reintenta 120 s mientras el simulador inicia.
- El entrypoint escribe en `kit.json` los valores iniciales del modo kit (`inicial`): las zonas y las fuentes. `camera-lab` los copia a su carpeta de datos al iniciar.

| Zona del simulador (`p01-frente-carguio`) | Zona del banco | Marcas | Evento del banco | Tipo del contrato |
| --- | --- | --- | --- | --- |
| `excavadora` (`exclusion`) | `Z-P11-EXC` | solo `people` | `zona` | `restricted_zone_entry` |
| `cruce-via` (`no_phone`) | `Z-P11-CEL` | solo `phone` | `celular` | `phone_in_prohibited_zone` |
| Ninguna (cuadro completo) | `Z-P11-MON` | ninguna | ninguno | Observaciones de EPP de `hss-edge` |

- El nombre de cada zona del banco es un `zoneId` del `inventory` de `P-11`: así `hss-edge` une la zona del evento con la zona del contrato.
- El `inventory` de `P-11` (`apps/edge/config/inventory.P-11.json`, `zonesVersion` 2) declara las 3 zonas con los polígonos en metros del escenario. `Z-P11-CEL` es de tipo `restricted`, igual que `Z-P01-CRU`. La cámara `P-11-PAN-1` copia la pose de `p01-pan1`: 9 m de altura, inclinación de 10° hacia abajo, 180° de campo y 120 m de alcance.
- Los eventos de casco y chaleco no traen zona: `camera-lab` no la informa.
- Fuentes de la panorámica: `visionkit` (el doble) para personas, casco, chaleco y celular.

### Dibujos del banco

El banco dibuja sobre su video los recuadros, el estado de EPP y el número de seguimiento de cada persona (por ejemplo `#4 C- V-`). La foto de un evento es ese cuadro. Con los dibujos encendidos, la miniatura lleva el número de seguimiento en sus píxeles.

- `camera-lab` enciende los dibujos en cada inicio. No tiene un valor de `kit.json` para ellos y no los guarda.
- El entrypoint los apaga con `POST /api/overlays {"enabled": false}` cuando el banco responde. La escritura lleva la cabecera `Origin` que exige el banco. El log de `camera-lab` dice `camera-lab drawings off`.
- Con los dibujos apagados, la foto es el cuadro anonimizado sin recuadros ni números (`camera_lab_core/video.py`, `623d02c`). El aviso del doble y el código de cuadro siguen en la foto: el anonimizador dibuja el aviso al pie y no toca el código.
- `hss-edge` sube una foto solo si `/api/status` informa `overlays` en `false`, sin cortes, desde antes del evento y hasta una lectura posterior a la lista de eventos. Los eventos de los primeros segundos de cada inicio salen sin foto.
- La prueba es un muestreo cada 1 a 10 s: un cambio que se deshace entre 2 lecturas no se ve (sección 5.9).
- `CAMERA_LAB_OVERLAYS=1` deja los dibujos encendidos. Solo `make edge-e2e` lo usa, para probar que `hss-edge` no sube ninguna foto (grupo e).

### Imagen de `camera-lab`

- Base `python:3.12-slim-bookworm` con digest, la misma de `hss-edge`. 2 etapas. La etapa `runtime` no tiene `pip`.
- Usuario sin privilegios (uid 10002). Raíz de solo lectura, sin capacidades, `no-new-privileges`, límites de memoria (768 MiB), CPU (2) y procesos (256). Sin puertos publicados.
- Copia del clon solo `core` y 4 módulos: `anonimizacion`, `epp_zonas`, `fuente_camara` y `fuente_visionkit`.
- Dependencias de terceros: `infra/camera-lab/requirements.txt`, con versión exacta y SHA-256 de cada archivo. `camera-lab` no tiene lockfile: este archivo es el lockfile de la imagen. pip instala con `--require-hashes --only-binary=:all: --no-deps`.
- El archivo sale de `infra/camera-lab/requirements.in` con uv 0.13.12 y un corte de 7 días (cuarentena de `AGENTS.md` sección 7). Su cabecera dice cómo generarlo otra vez. El job OSV de `.github/workflows/dependencies.yml` lo escanea.
- `setuptools` 84.2.1 y `wheel` 0.48.0 entran en la misma lista, sin avisos conocidos el 2026-12-11. Solo construyen los paquetes de `camera-lab` y se desinstalan después.
- `scripts/camera-lab-image.sh` copia del clon solo `core` y los 4 módulos, sin las carpetas `build` ni `*.egg-info`, y `requirements.txt` a un contexto temporal.
- OpenCV: la variante `headless` de la misma versión. La imagen no tiene librerías gráficas.
- El doble, el entrypoint y `truth_check.py` no entran en la imagen. El contenedor los monta en modo lectura. `PYTHONPATH=/standin`.
- `VISIONKIT_STANDIN_SIMULATED_ONLY=1` solo existe en `infra/compose.camera-lab.yaml`.
- La construcción usa el constructor clásico de Docker: no necesita BuildKit.

### Fuente `fake`

`HSS_EDGE_SOURCE=fake` exige `HSS_EDGE_ALLOW_FAKE_SOURCE=1`. `infra/compose.edge.yaml` la define. `infra/compose.camera-lab.yaml` la deja vacía.

La fuente `fake` sigue en el paquete y en la imagen de producción de `hss-edge`: 2 variables de entorno la activan (sección 5.9).

## 5.4 Qué comprueba `make edge-e2e`

| Grupo | Comprobación |
| --- | --- |
| 0 | `hss-edge` usa la fuente `camera-lab` y períodos de 60 s. El banco tiene la variable del doble en 1, lee el flujo `lab-p01-pan1` y su proceso no tiene la credencial RTSP ni el token de la verdad en el entorno. El token está en un archivo con modo 600. El observador MQTT se conecta |
| 1 | Un banco nuevo entrega video en vivo, informa la anonimización activa y los dibujos apagados (`overlays: false`), tiene las zonas `Z-P11-EXC` (solo `people`), `Z-P11-CEL` (solo `phone`) y `Z-P11-MON` (sin marcas) y usa el doble como fuente. La aplicación ve la cámara `P-11-PAN-1` en línea |
| 2 | La consola del simulador pone 4 faltas en el mundo de `P-01`: persona 12 sin casco, persona 13 sin chaleco, persona 9 hacia `excavadora` y persona 11 con celular hacia `cruce-via`. Al terminar, el script las deshace |
| a | Un evento del banco llega como hallazgo de `P-11` a la API de la aplicación, con su miniatura. El SHA-256 de la imagen de la aplicación es igual al del mensaje `evt/evidence`, al de `evt/finding` y al de la foto del banco |
| v | Concordancia, 1 hallazgo nuevo con miniatura de cada tipo (casco, chaleco, zona y celular; el script los espera hasta 180 s): el código de cuadro de la miniatura da un tick con verdad; el recuadro del hallazgo coincide con una persona de la verdad (IoU de 0,3 o más, o el centro dentro del recuadro de la verdad); esa persona tiene la falta del tipo; la cabeza de cada persona es un parche plano en la miniatura (desviación de la luminancia de 5 o menos). `apps/edge/dev/visionkit_standin/truth_check.py` lo calcula dentro del contenedor `camera-lab` |
| b | Un mensaje `obs` de `P-11` llega a la nube. El indicador IND-09 de P6 para `P-11` sube |
| c | Ningún mensaje MQTT de `P-11` lleva `trackId`, `track_id` ni `personId`. El log de `hss-edge` tampoco |
| d | Sin `VISIONKIT_STANDIN_SIMULATED_ONLY=1`, el banco no entrega cuadros (`/api/frame.jpg` no responde 200) y no informa la anonimización activa. `hss-edge` informa la cámara offline y no envía hallazgos durante 60 s. La aplicación ve la cámara offline. Después, el script inicia el banco otra vez con la variable en 1 y los dibujos encendidos |
| e | Con los dibujos encendidos (`CAMERA_LAB_OVERLAYS=1`), el banco tiene la foto de cada evento, pero ningún `evt/finding` de esos eventos lleva miniatura y no sale ningún `evt/evidence`. El log de `hss-edge` registra `drawings_not_confirmed_off`. Después, el script inicia el banco otra vez como lo deja `make edge` |

El observador usa la identidad `cloud` de la PKI de desarrollo. El script solo se suscribe a `gchub/v2/P-11/#`.

ADVERTENCIA: la identidad `cloud` no es de solo lectura. La ACL del broker le permite publicar comandos y configuración en todos los puntos. El contenedor del observador también puede leer las llaves de firma de comandos y de versiones. Es un riesgo aceptado solo de desarrollo (ADR 0033, pendiente).

Comprobaciones manuales del 2026-12-11, fuera del script:

- El banco escucha solo en `127.0.0.1:8765` (`/proc/net/tcp` del contenedor). Otro contenedor de `site` no llega a su API.
- Con `mediamtx` detenido unos 25 s, el banco registra `RTSP video interrupted (OSError); reconnecting` y `hss-edge` informa `video_no_signal`. Los logs de `camera-lab` y de `hss-edge` no contienen el usuario ni la contraseña RTSP, ni una URL `rtsp://` con credencial.

Resultado del 2026-12-11, después de agregar la condición de los dibujos: `45 ok, 0 fallas`, en unos 2 min. En el grupo e, el banco con los dibujos encendidos creó 7 eventos con foto, y `hss-edge` envió sus hallazgos sin miniatura (`drawings_not_confirmed_off`). En el grupo d, el banco sin la variable informa el decodificador en `live` y la anonimización como "visionkit en modo evaluación: falta la llave de licencia". El filtro de anonimización de `camera-lab` falla y el banco descarta cada cuadro (falla cerrada).

## 5.5 Qué demuestra

- La cadena completa funciona en desarrollo: cámara virtual, `camera-lab`, `hss-edge`, MQTT, HTTPS y aplicación.
- El hallazgo, la miniatura y las observaciones de `P-11` cumplen el contrato y la nube los acepta.
- La foto que guarda la nube es la misma foto del banco: el SHA-256 coincide en las 4 partes.
- La subida de evidencia cruza el contenedor `link`, con TLS verificado entre `hss-edge` y `edge-upload`.
- El número de seguimiento no sale de `hss-edge`: ningún mensaje ni log lo lleva, y la miniatura no lo lleva en sus píxeles. `hss-edge` sube la foto solo con los dibujos del banco apagados (grupo e).
- La guarda del doble falla cerrada: sin la variable, no hay video ni hallazgos.

## 5.6 Qué no demuestra

- La exactitud de un modelo de detección. El doble no ve la imagen: las personas salen de la verdad del simulador. La prueba demuestra que las etiquetas coinciden con la imagen simulada, no que un modelo las encuentra.
- Un anonimizador real. El doble oculta las cabezas que informa el simulador, no las que ve. Con una cámara real entrega cuadros negros.
- El rendimiento con `visionkit` real, la GPU y la ZED Box.
- La seguridad del banco de `camera-lab` con cámaras reales.
- Los mensajes de la nube hacia el borde (etapa 4). `hss-edge` no responde el comando `snapshot`.
- La proyección de zonas en metros a la imagen por `hss-edge`. El simulador entrega las zonas ya proyectadas. Las observaciones de `hss-edge` usan el cuadro completo (`Z-P11-MON`).

## 5.7 Límites del doble

- Los hallazgos dependen del mundo simulado. Con la actividad por defecto (`SIM_ACTIVITY=1`), el director crea pocas faltas frente a `p01-pan1`: en 2 min de observación del 2026-12-12 no hubo ninguna. Para ver hallazgos, pon faltas desde la consola del simulador (pestaña del mundo de `P-01`) o ejecuta `make edge-e2e`.
- Una falta del mundo de `P-01` crea un hallazgo de `P-01` (borde simulado) y otro de `P-11` (borde real), de la misma persona.
- Memoria del simulador: el 2026-12-12 el kernel terminó 5 veces el proceso del simulador por el límite de memoria de su contenedor (768 MB). Docker lo inició otra vez y el mundo empezó de nuevo, sin la verdad de los cuadros anteriores. Causa: el codificador de un clip usaba 325 MB en un equipo de 20 núcleos, y coincidía con las capturas de las cámaras (unos 20 procesos `ffmpeg` cada 30 s). El codificador usa ahora 2 hilos (153 MB, mismo tiempo). Si el simulador se reinicia otra vez, revisa `docker inspect gchub-sim-simulator-1` (`RestartCount`) y el log del kernel.
- El doble informa la anonimización como activa (`/api/anonimizacion`, estado `activa`; `/api/health`, `anonimizada: true`). Con una cámara real entrega solo cuadros negros, y la variable de guarda lo detiene. `hss-edge` no puede distinguir el doble del paquete real (ADR 0033, pendiente).
- Cada cuadro lleva el aviso "DOBLE DE PRUEBA - SOLO VIDEO SIMULADO" al pie. La miniatura que guarda la nube también.
- El banco enciende sus dibujos en cada inicio. El entrypoint de desarrollo los apaga. En un punto real, alguien debe apagarlos: `hss-edge` solo lee el banco (ADR 0033, pendiente).
- La licencia del doble es "sin llave": `hss-edge` registra el estado `sin_llave` en su log.
- La confianza del hallazgo es fija (0.5). Las observaciones usan el cuadro completo como zona.
- Los tests del doble que usan numpy y OpenCV corren en la imagen de `camera-lab` (`./scripts/standin-test.sh`), no en `make edge-test`. En `make edge-test` se omiten.

## 5.8 Recursos medidos

Medición del 2026-12-11 con el doble, sin modelo, en un equipo de 20 núcleos:

| Contenedor | Memoria | CPU | Procesos |
| --- | --- | --- | --- |
| `camera-lab` | 137 MiB | 80 % de 1 núcleo | 28 |
| `hss-edge` | 18 MiB | menos de 1 % | 4 |
| `edge-upload` | 15 MiB | menos de 1 % | 2 |

La memoria de `camera-lab` crece con las fotos de su tmpfs (256 MiB como máximo). Con `visionkit` real y modelos, el consumo es otro: no está medido.

## 5.9 Riesgos y pendientes

Riesgos aceptados solo en desarrollo, con datos simulados (ADR 0033, riesgos declarados):

- `camera-lab` comparte el espacio de red de `hss-edge` en la red `site`. Alcanza la consola del simulador sin token (`SIM_CONTROL_AUTH=off` por defecto) y la salida a internet de Docker. Propuesta: `SIM_CONTROL_AUTH=token` y una red sin salida a internet cuando se usa el perfil `camera-lab`.
- `camera-lab` guarda el token de la verdad y alcanza el puerto 8710 del simulador. Ese puerto también entrega el video crudo de todas las cámaras, con otro token (`SIM_RAW_TOKEN`) que `camera-lab` no recibe. Con el token de la verdad, código externo puede leer las posiciones y el EPP de las personas simuladas de `p01-pan1` y sus zonas.
- El observador de `make edge-e2e` usa la identidad `cloud` completa de la PKI de desarrollo (sección 5.4).
- El doble informa la anonimización como activa (sección 5.7). No es un anonimizador.
- La construcción de la imagen ejecuta `setuptools` sobre el código del clon, que no es de confianza.

Riesgos para la etapa 5 y producción:

- La fuente `fake` sigue en el paquete y en la imagen de producción de `hss-edge`. Se activa con `HSS_EDGE_SOURCE=fake` y `HSS_EDGE_ALLOW_FAKE_SOURCE=1`. Propuesta: sacarla del paquete, o enviar una marca que la nube muestre.
- La API del banco no tiene autenticación. Si el banco está caído, otro proceso del equipo puede escuchar en `127.0.0.1:<puerto>` y entregar eventos y fotos falsos, con la anonimización y los dibujos informados como correctos.
- La prueba de la foto es un muestreo: un cambio de los dibujos o de la anonimización que se deshace entre 2 lecturas no se ve. Propuesta para `camera-lab`: un contador de cambios en `/api/status`, o el estado de los dibujos en cada evento.
- En un punto real, alguien debe apagar los dibujos del banco en cada inicio. Sin eso, `hss-edge` no sube ninguna foto (falla cerrada).

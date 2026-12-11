# 4. Experimento del 2026-12-11: `camera-lab` con un doble de `visionkit`

## Pregunta

¿Puede avanzar la integración de `camera-lab` con GC-HUB sin el paquete `visionkit`?

Respuesta: sí, para la conexión entre las partes. No para la exactitud de la detección.

## Qué se usó

- `camera-lab`, rama `integra/zedbox`, commit `623d02c`. Sin cambios en su código.
- Un doble de `visionkit` de 9 archivos, escrito a partir de las llamadas de `camera-lab` ([documento 3](03_visionkit-supuestos-y-preguntas.md), sección 3.2).
- GC-HUB en `main` (`77510cb`), con `make up`.
- Imagen `python:3.12.11-slim-bookworm`, con un entorno virtual. Sin GPU.

Nada de `visionkit` real se usó: ni código, ni modelos, ni llave.

Todo el video fue simulado: un clip sintético de rectángulos y la cámara virtual `p01-pan1` del simulador. No hubo imágenes de personas reales.

## Preparación

1. Instalar en el entorno virtual: `numpy`, `opencv-contrib-python-headless`, `fastapi`, `uvicorn`, `httpx`, `websockets`, `av` y `pytest`.
2. Instalar sin dependencias (`pip install --no-deps`): `core`, `modules/fuente_camara`, `modules/epp_zonas`, `modules/anonimizacion` y `modules/fuente_visionkit` de `camera-lab`.
3. Poner el doble en `PYTHONPATH`. No se instala como paquete.
4. Definir `VISIONKIT_STANDIN_SIMULATED_ONLY=1`.

PRECAUCIÓN: `camera-lab` declara `opencv-contrib-python`. El experimento usó la variante `headless`, porque la imagen no tiene las librerías gráficas.

Cada ejecución de `camera-lab` corrió en un contenedor, con un usuario sin privilegios. Las pruebas 1 a 3 corrieron sin red (`--network none`).

## Resultados

| Nº | Prueba | Comando dentro del contenedor | Resultado real |
| --- | --- | --- | --- |
| 1 | Pruebas unitarias de `camera-lab` de los 3 módulos | `python -m pytest -q modules/fuente_visionkit/tests modules/anonimizacion/tests modules/epp_zonas/tests` | `102 passed, 4 skipped` |
| 2 | Pruebas de extremo a extremo de `camera-lab`, con un clip sintético | `CAMERA_LAB_TEST_CLIP=<clip> CAMERA_LAB_PHONE_CLIP=<clip> python -m pytest -s tests/test_e2e_file_camera.py tests/test_phone_e2e.py` | `2 passed, 1 skipped`. La prueba omitida pide pesos de YOLO |
| 3 | Banco como proceso, con el clip como cámara | `python -m camera_lab_core.cli bench --camera-file <clip> --recordings <carpeta> --modules anonimizacion,epp_zonas --port 8765` | `state: live`; 8 eventos (`zona`, `casco`, `chaleco`, `celular`); 1 foto por evento |
| 4 | Banco contra la cámara virtual `p01-pan1` del simulador | El mismo comando, con `--camera-url rtsp://<usuario>:<clave>@127.0.0.1:8554/p01-pan1` | `state: live`; 1280x720; 15 cuadros por segundo; 0 cortes; 8 eventos |
| 5 | Los 8 eventos de la prueba 3, convertidos a `finding` y validados con `findingSchema` de `@gchub/edge-contract` | Script de Node 24 con el paquete real | 8 válidos, 0 inválidos. Contrato 2, revisión 2.1 |
| 6 | 1 mensaje `observations` de la zona, validado con `observationsSchema` | El mismo script | 1 válido |
| 7 | Casos de rechazo del contrato | El mismo script | `finding` con `trackId`: rechazado. `finding` con `confidence: null`: rechazado. `observations` con `zoneId: null`: rechazado |
| 8 | `PUT /api/epp/zonas` sin la cabecera `Origin` | Petición HTTP al banco | 403. Con `Origin`: 200 |
| 9 | La credencial RTSP en las salidas guardadas del banco | `grep` de la clave en la carpeta de salida | Sin resultados |

En la prueba 4, la credencial RTSP se leyó de una variable del contenedor del simulador. No se mostró ni se guardó.

Después del experimento: `make down`, exit 0. No quedó ningún contenedor del stack en marcha.

## Qué demuestra

- `camera-lab` corre en Linux sin GPU y sin cámaras Milesight.
- `camera-lab` lee una cámara virtual del simulador por RTSP. El mundo simulado sirve de cámara para el borde real en desarrollo.
- El código de `camera-lab` que llama a `visionkit` funciona con un objeto que cumple la tabla 3.2.
- La salida del banco alcanza para construir un `finding` y un `observations` válidos, con los valores provisionales del [documento 2](02_mapa-camera-lab-a-contrato.md).
- La foto del evento lleva el aviso del doble en cada cuadro.

## Qué no demuestra

- La exactitud de la detección. El doble no ve la imagen: en la prueba 4, los recuadros del guion no coinciden con las personas del mundo simulado.
- La anonimización. El doble no anonimiza.
- El rendimiento con modelos reales, la GPU y la ZED Box.
- La llegada del hallazgo a la nube. El prototipo validó el dato (`data`), no el sobre CloudEvents, ni MQTT, ni la subida de la foto. Eso es la etapa 3.
- Los mensajes de la nube hacia el borde.

## Hallazgos para el diseño

1. El contrato rechaza `confidence: null`, y `camera-lab` no entrega confianza. El ADR 0033 lo deja como decisión abierta.
2. El contrato exige `observations.zoneId`. Una persona fuera de zona no se puede contar.
3. El evento de `camera-lab` no trae recuadro. El prototipo lo unió por número de seguimiento con la lista de personas.
4. `camera-lab` recibe la URL RTSP con la credencial en los argumentos del proceso. El modo kit usa un archivo de credenciales: `hss-edge` debe usar ese modo.
5. El banco no tiene autenticación y escucha solo en `127.0.0.1`. `hss-edge` debe compartir la red local del banco.

## Dónde quedan los archivos

El doble, el generador del clip, la sonda del banco y el convertidor del prototipo están hoy en una carpeta temporal del equipo de desarrollo. Entran al repositorio en la etapa 3 (`apps/edge/dev/`), con sus tests.

La evidencia de este experimento no está en el repositorio: `AGENTS.md` sección 11.4 no permite hacer commit de imágenes de evidencia.

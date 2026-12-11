# 1. Qué es `camera-lab`

Fuente: lectura del repositorio `gc-hub--camera-lab`, rama `integra/zedbox`, commit `623d02c` (2026-12-06). El 2026-12-11 se ejecutó una parte, con un doble de `visionkit` ([documento 4](04_experimento-2026-12-11.md)).

PRECAUCIÓN: la rama `main` de `camera-lab` está 59 commits atrás de `integra/zedbox`. Lee siempre `integra/zedbox`.

## Resumen

`camera-lab` es un banco local de cámaras, escrito en Python. Corre en el equipo del punto. Tiene una API HTTP propia y una página web.

`camera-lab` no envía nada fuera del equipo. No usa MQTT, ni webhooks, ni el contrato borde–nube. Su único tráfico de red va hacia las cámaras. Su plan declara el envío a la nube como trabajo futuro, sin diseño.

Su README declara: "Nada está validado en terreno."

## Estructura

- Un núcleo (`camera_lab_core`): cámaras, video, API web, registro de módulos y operación sin atender.
- 18 módulos. Cada módulo es un paquete pip que se registra por entry points (`camera_lab.modules`).
- Fuentes de analítica, también por entry points (`camera_lab.sources`): `visionkit`, `ultralytics` (opcional) y `camara` (la IA de la cámara Milesight).
- Un solo proceso, con hilos. El modo kit agrega un supervisor que reinicia el banco.

## Qué hace

| Función | Cómo | Estado declarado por `camera-lab` |
| --- | --- | --- |
| Conectar cámaras | 1 panorámica de 180° y, como máximo, 1 PTZ. Milesight (WebSocket propio), Dahua y RTSP genérico (PyAV o GStreamer con NVDEC). También un archivo de video como cámara | Mapeo y lente probados en banco con cámaras reales |
| Detectar personas, casco y chaleco | Fuente `visionkit`, `ultralytics` o la IA de la cámara | Probado con un clip público y video grabado. No con cámaras en vivo |
| Detectar uso de celular | Fuente `visionkit` | No validado con cámaras en vivo |
| Detectar vehículos | Fuente `ultralytics` | Video grabado |
| Anonimizar | Solo `visionkit`. El filtro corre antes de publicar cada cuadro | Probado con un clip público |
| Zonas | Polígonos normalizados (0 a 1) sobre la imagen de la panorámica | Hecho en banco |
| Reglas y eventos | Persona en zona, sin casco, sin chaleco, celular en zona, vehículo en zona, persona cerca de vehículo | Hecho en banco |
| PTZ | ONVIF `AbsoluteMove`, en espacio normalizado (-1 a 1). Sin presets y sin movimiento continuo | Sin probar con la PTZ real en los módulos de cola y seguimiento |
| Operación sin atender | Instalador, servicio systemd, supervisor, reconexión de cámaras y página de salud | Probado en Ubuntu 22.04 sobre WSL2. No en la ZED Box |

## Falla cerrada de la anonimización

- Si el filtro de anonimización falla, el banco descarta el cuadro. No sale video.
- Si no hay filtro, el evento se guarda sin foto. Nunca se guarda una foto cruda.
- El análisis usa el cuadro crudo. Solo la salida pasa por el filtro.

## API local

El banco escucha solo en `127.0.0.1:8765`. No tiene autenticación. Una petición que no es `GET` necesita la cabecera `Origin` igual al host del banco.

Rutas que `hss-edge` usa o puede usar:

| Ruta | Contenido |
| --- | --- |
| `GET /api/status` | Estado de la cámara, resolución, cuadros por segundo y estado de la analítica |
| `GET /api/observations` | Personas actuales: recuadro normalizado, casco, chaleco, celular y número de seguimiento |
| `GET /api/epp/eventos` | Lista de eventos |
| `GET /api/epp/eventos/{id}.jpg` | Foto del evento: el cuadro publicado, anonimizado y con los dibujos |
| `GET /api/frame.jpg` | Cuadro actual, anonimizado |
| `GET /api/health` | Informe de salud: GPU, disco, llave de licencia, cámaras y funciones |
| `GET` y `PUT /api/epp/zonas` | Zonas. `PUT` reemplaza toda la lista |
| `POST /api/mapping/goto`, `POST /api/mapping/aim` | Mover la PTZ |

El banco no sirve RTSP, WebRTC ni WebSocket. La vista en vivo es MJPEG local.

## El evento

Campos: `id` (12 caracteres hexadecimales), `kind`, `camera` (el rol: `panorama` o `ptz`), `track_id`, `zone` (el nombre de la zona), `t`, `wall_time`, `vehicle_id` y `distance`.

El evento no trae: recuadro de la persona, confianza, id de la zona, id del punto, ni fin del evento. No existe un clip por evento, solo 1 foto.

Los eventos se guardan en disco: `epp-eventos/eventos.jsonl` y `epp-eventos/fotos/<id>.jpg`. No hay rotación ni límite.

## Dependencias y licencias

- Núcleo: `numpy`, `opencv-contrib-python`, `fastapi`, `uvicorn`, `httpx` y `websockets`. El banco agrega `av` y `onvif-zeep`.
- `visionkit`: privado, con llave de licencia. Ver el [documento 3](03_visionkit-supuestos-y-preguntas.md).
- Ultralytics (YOLO): AGPL-3.0, opcional. El plan de `camera-lab` dice que su entrega necesita una licencia comercial.
- `camera-lab` no tiene archivo `LICENSE`.
- Sin verificar: las licencias de las dependencias de terceros. No están en el repositorio de `camera-lab`.

## Lo que `camera-lab` no tiene y el contrato pide

- Canal con la nube: MQTT 5 con mTLS, cola en disco y comandos firmados.
- Identidad del punto y de las cámaras (`P-NN`, `P-NN-PAN-n`).
- Conteo de observaciones EPP por zona y período.
- Clip de evidencia.
- Salida de video anonimizado por RTSP para el video en vivo.
- Soporte para 2 panorámicas y 2 a 3 PTZ (ADR 0024).

`hss-edge` cubre los 3 primeros puntos. El detalle está en el [documento 2](02_mapa-camera-lab-a-contrato.md).

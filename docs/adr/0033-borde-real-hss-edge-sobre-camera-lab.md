# 0033. Borde real: `hss-edge` en Python sobre `camera-lab`, con un doble de `visionkit` en desarrollo

- Estado: Propuesta. Los supuestos sobre `visionkit` esperan confirmación.
- Fecha: 2026-12-11
- Relacionado: [0016](0016-simulador-en-el-monorepositorio.md) (simulador), [0018](0018-protocolo-borde-nube.md) (protocolo borde–nube), [0019](0019-video-en-vivo-por-webrtc-y-rele.md) (video en vivo), [0020](0020-fuente-unica-de-datos-y-almacen.md) (mundo simulado), [0024](0024-camaras-por-rol.md) (cámaras por rol), [0027](0027-valkey-y-licencias-del-nucleo.md) (licencias), [0028](0028-actualizacion-del-borde.md) (actualización del borde), [0030](0030-nombres-de-bases-de-datos-y-aks.md) (ingesta de producción)
- Detalle: [`docs/borde/`](../borde/README.md)

## Contexto

El ADR 0024 y el ADR 0028 nombran el borde real `hss-edge`, en Python. Los 2 ADR dejan pendiente su repositorio, su lenguaje definitivo y su licencia.

El 2026-12-11 el equipo recibió acceso al repositorio `gc-hub--camera-lab`. El usuario decidió 2 cosas ese día:

1. `camera-lab` es la base oficial del borde real.
2. `hss-edge` vive en este monorepositorio.

`camera-lab` es un banco local de cámaras en Python. Conecta las cámaras del punto, detecta personas y EPP, aplica zonas y guarda eventos con foto. No tiene ninguna salida hacia la nube: no usa MQTT ni el contrato borde–nube.

`camera-lab` necesita `visionkit` para anonimizar y para detectar. `visionkit` es otro repositorio, privado. El equipo no tiene el paquete, los modelos ni la llave de licencia. La persona que lo mantiene no está disponible.

El usuario ordenó avanzar sin `visionkit`: construir un doble de prueba a partir del código de `camera-lab` y validar con él la integración. El experimento del 2026-12-11 demostró que eso es posible ([`docs/borde/04_experimento-2026-12-11.md`](../borde/04_experimento-2026-12-11.md)).

## Decisión

### Qué reemplaza `camera-lab` del mundo simulado

`camera-lab` reemplaza las cámaras y el detector del simulador. No reemplaza el borde.

| Parte del simulador (`apps/simulator/src`) | Con el borde real |
| --- | --- |
| Cámaras: `world/`, `render/`, `runtime/feeds.ts`, MediaMTX, `onvif/` | Cámaras reales, que `camera-lab` conecta |
| Detector: `detector/`, `observer.ts`, `evidence/recorder.ts` | `camera-lab` con `visionkit` |
| Borde: `edge/agent.ts`, `link.ts`, `outbox.ts`, `commands.ts`, `uploader.ts` | `hss-edge`, que este ADR crea |
| Herramientas: `faults/`, `control/`, `history/`, `pki-init.ts` | Siguen en el simulador. Solo desarrollo |

El borde del simulador no se puede reusar: `edge/agent.ts` depende del mundo simulado.

### Decisiones

1. `hss-edge` es un paquete Python en `apps/edge`. Usa Python 3.10 o superior, por la ZED Box (JetPack 6).
2. `hss-edge` no importa `camera-lab` ni `visionkit`. Habla con el banco de `camera-lab` por su API HTTP local (`127.0.0.1`). Es un proceso separado, sin dependencias de GPU.
3. `camera-lab` no entra al repositorio: ni como submódulo de git ni como copia. El stack de desarrollo lo toma de una carpeta local (`CAMERA_LAB_DIR=<ruta>`).
4. El doble de `visionkit` vive en `apps/edge/dev/visionkit_standin/`. Solo se instala en la imagen de desarrollo de `camera-lab`. Nunca entra en una imagen de producción.
5. ADVERTENCIA: el doble no anonimiza. Exige la variable `VISIONKIT_STANDIN_SIMULATED_ONLY=1` y estampa un aviso en cada cuadro. Sin la variable no hay video (falla cerrada). Úsalo solo con datos simulados.
6. El punto de prueba es `P-11`. Su cámara es la cámara virtual `p01-pan1` del simulador, por RTSP.
7. Las dependencias de Python usan un lockfile con hashes. `AGENTS.md` sección 7 recibe las reglas de Python en el mismo pull request que agrega `apps/edge`. Herramienta: uv 0.13.12, verificada el 2026-12-11 (`apps/edge/README.md`):
   - `apps/edge/uv.lock` guarda la versión exacta y el hash SHA-256 de cada archivo.
   - `uv sync --locked` falla si el lockfile no coincide con `pyproject.toml`. El CI y la imagen lo usan.
   - uv construye el paquete con su backend propio (`uv_build`). El build no descarga un backend fuera del lockfile.
   - `exclude-newer = "7 days"` copia la cuarentena de `minimumReleaseAge`. `uv.lock` guarda el período, no una fecha.
8. El repositorio agrega 2 etiquetas de imagen: `gchub-edge:dev` y `gchub-camera-lab:dev`.
9. `visionkit` real nunca entra a este repositorio ni a su CI.

### Por qué `camera-lab` no entra como submódulo

- Usa otro stack: Python con CUDA, GStreamer y modelos. El CI de este repositorio no lo puede ejecutar.
- `AGENTS.md` sección 7 solo conoce pnpm. `camera-lab` trae dependencias que piden revisión de licencia (Ultralytics es AGPL-3.0, opcional).
- Es un repositorio privado. El CI necesitaría otra credencial.
- No tiene archivo `LICENSE`.
- Su rama `main` está 59 commits atrás de `integra/zedbox` (`623d02c`, 2026-12-06). La rama de trabajo no es la rama por defecto.

### Supuestos sobre `visionkit`

Cada fila reemplaza una respuesta que el equipo todavía no tiene. La lista de preguntas está en [`docs/borde/03_visionkit-supuestos-y-preguntas.md`](../borde/03_visionkit-supuestos-y-preguntas.md).

| Tema | SUPUESTO | Fuente |
| --- | --- | --- |
| API | SUPUESTO: la API de `visionkit` es exactamente lo que llama `camera_lab_fuente_visionkit/adapters.py` | Código de `camera-lab` (`623d02c`), verificado |
| Confianza | SUPUESTO: no hay confianza real. `camera-lab` recibe 1.0 siempre y la anula | `adapters.py:79` y `adapters.py:122` |
| Propiedad y licencia | SUPUESTO (peor caso): dependencia de un tercero, no abierta, con una llave que vence | Sin fuente |
| Llave | SUPUESTO: sin llave o con la llave vencida, `camera-lab` no entrega video | `camera_lab_fuente_visionkit/__init__.py:20` y README del módulo |
| Anonimización | SUPUESTO: tapa solo rostros. No resuelve TBD-04 | Plan FAT de `camera-lab` |
| Plataforma | SUPUESTO: no está probado en la ZED Box | `docs/zedbox-dependencias.md` de `camera-lab` |

Si una respuesta contradice un supuesto, este ADR se actualiza.

### Decisiones abiertas del contrato

1. Confianza. El contrato exige `finding.confidence` entre 0 y 1 y rechaza `null`. `camera-lab` no la tiene. Opciones:
   - `visionkit` expone la confianza real y `camera-lab` la pasa.
   - Una revisión 2.2 del contrato acepta `confidence: null`.
   - Mientras tanto, `hss-edge` envía un valor fijo (0.5) y lo declara en `modelVersion`. Es un valor provisional, no una medida.
2. Observaciones sin zona. El contrato exige `observations.zoneId`. Una persona fuera de toda zona no se puede contar. Opciones: una zona de tipo `monitoring` que cubre el cuadro, o no contar a esa persona.
3. Hallazgo sin zona. La nube necesita una zona para crear el hallazgo (`applyFinding` en `apps/web/layers/tower/server/edge/live.ts`). El `inventory` de `P-11` debe declarar al menos 1 zona.
4. Fin del evento. `camera-lab` no informa el fin de un evento. `hss-edge` envía el hallazgo 1 vez, con `status: closed` y `closedAt` igual a `capturedAt`.

### Marco de coordenadas (recomendado, pendiente de confirmar)

El contrato dice "marco local del punto", en metros, sin definir el origen. `camera-lab` usa polígonos normalizados sobre la imagen.

- Origen: el suelo, bajo el mástil del carro.
- Eje Y: hacia donde mira la panorámica principal. Eje X: a su derecha. Unidad: metros.
- Las zonas son de la nube, en metros. `hss-edge` las proyecta a la imagen y las envía al banco.
- Primera calibración: altura e inclinación de la cámara, validadas con 4 a 6 marcas medidas con huincha.

Esta parte no entra en las etapas actuales. Es el mismo marco del módulo `escena_3d` de `camera-lab`, que no está probado con cámaras en vivo.

### Etapas

| Etapa | Contenido | Pull request |
| --- | --- | --- |
| 1 | Este ADR y `docs/borde/` | `docs/adr-0033-borde-real` |
| 2 | `hss-edge` y su canal con la nube: MQTT 5 con mTLS, CloudEvents, outbox, `state`, `inventory`, `health`, `tel`. Pruebas de conformidad con el contrato | `feat/hss-edge-canal` |
| 3 | Fuente `camera-lab` con el doble de `visionkit`: hallazgos, miniatura y `observations` de `P-11` | `feat/hss-edge-camera-lab` |
| 4 | Nube → borde: `cfg/zones`, PTZ, snapshot y video en vivo | Después |
| 5 | `visionkit` real, GPU, ZED Box, banco de oficina y terreno | Después |

## Alternativas descartadas

- `camera-lab` como submódulo de git: ver los motivos arriba.
- Publicar al contrato desde dentro de `camera-lab`: mezcla el canal con la nube y las dependencias de GPU en un proceso, y deja el contrato en un repositorio sin CI de este proyecto.
- Extraer el borde del simulador a un paquete TypeScript: el ADR 0024 y el ADR 0028 ya eligieron Python, y el equipo real ejecuta `camera-lab` en Python.
- Esperar a `visionkit`: bloquea las etapas 2 y 3, que no dependen de la exactitud del modelo.

## Consecuencias

- El repositorio recibe su primer código de producto en Python. Necesita un job de CI propio, reglas de dependencias y escaneo de la imagen.
- El contrato pasa a tener 2 implementaciones. Las pruebas de conformidad comparan TypeScript y Python con los mismos vectores.
- El esquema del contrato no une `data.pointId` con el punto del tema. La ingesta de la nube sí lo hace: rechaza el mensaje como suplantación (`point_mismatch`, `apps/web/layers/tower/server/edge/ingest.ts`).
- El doble valida la conexión entre las partes. No valida la exactitud de la detección ni la anonimización.
- Mientras exista el valor fijo de confianza, un filtro por confianza en la aplicación no tiene sentido para `P-11`.
- `hss-edge` usa el identificador de seguimiento de `camera-lab` solo en memoria, para unir el recuadro con el evento. Ningún mensaje lo lleva: el contrato rechaza `trackId`.
- El campo `anonymized: true` del hallazgo es verdadero solo si el anonimizador real está activo. Con el doble, es válido solo porque el video es simulado.
- Compartir `@gchub/edge-contract` con un tercero necesita una autorización escrita de GC-HUB SpA (ADR 0027). Si `visionkit` o `camera-lab` resultan de un tercero, aplica esa regla.

Riesgos declarados:

- La propiedad y la licencia de `visionkit` no están confirmadas.
- La llave de `visionkit` puede vencer. Un punto con la llave vencida deja de entregar video y hallazgos.
- `camera-lab` no tiene archivo `LICENSE`.
- `camera-lab` declara: "Nada está validado en terreno."
- El borde usa 1 token HTTP compartido para subir evidencia (riesgo aceptado, ADR 0018; pendiente para producción en el ADR 0030).
- `camera-lab` recibe la URL RTSP, con su credencial, en los argumentos del proceso (`--camera-url`). El ADR 0016 pide no usar ese patrón en un borde real. El modo kit de `camera-lab` guarda las credenciales en un archivo aparte.
- El banco de `camera-lab` no tiene autenticación. Escucha solo en `127.0.0.1`. Cualquier proceso del equipo puede cambiar zonas o mover la PTZ.

## Pendiente

- Confirmar los supuestos con quien mantiene `visionkit` (19 preguntas en `docs/borde/`).
- Decidir la confianza y las observaciones sin zona (decisiones abiertas 1 y 2).
- Confirmar el marco de coordenadas.
- Definir la licencia de `camera-lab` y su rama base.
- Proponer a `camera-lab` estos cambios: evento con recuadro, confianza, id de zona y fin del evento; salida RTSP anonimizada para el video en vivo.
- El punto real tiene 2 panorámicas y 2 a 3 PTZ (ADR 0024). `camera-lab` asume 1 panorámica y, como máximo, 1 PTZ.
- La nube trata a `P-11` como un punto del simulador: muestra "tope 10" con 11 puntos y marca su origen como `simulated_edge`. Falta decidir el tope y la etiqueta de origen para un borde real.
- La nube envía el comando `snapshot` a `P-11` cada 30 s. `hss-edge` no responde comandos hasta la etapa 4: cada comando vence (`edge_command_timeout` en el log de `web`).
- La aplicación muestra el mismo motivo, "conexión perdida", para una detención ordenada de `hss-edge` y para una caída. El contrato no tiene un motivo de detención ordenada (`apps/web/layers/tower/server/edge/map.ts`).
- La ingesta en vivo está apagada con `NODE_ENV=production`. El PoV con el carro real necesita su propio ADR (ADR 0030).

# 0033. Borde real: `hss-edge` en Python sobre `camera-lab`, con un doble de `visionkit` en desarrollo

- Estado: Propuesta. Los supuestos sobre `visionkit` esperan confirmación. Etapas 1 a 3 hechas en desarrollo, la etapa 3 con el doble de `visionkit` (2026-12-11). El doble toma sus datos del mundo simulado desde el 2026-12-12.
- Fecha: 2026-12-11
- Relacionado: [0016](0016-simulador-en-el-monorepositorio.md) (simulador), [0018](0018-protocolo-borde-nube.md) (protocolo borde–nube), [0019](0019-video-en-vivo-por-webrtc-y-rele.md) (video en vivo), [0020](0020-fuente-unica-de-datos-y-almacen.md) (mundo simulado), [0024](0024-camaras-por-rol.md) (cámaras por rol), [0027](0027-valkey-y-licencias-del-nucleo.md) (licencias), [0028](0028-actualizacion-del-borde.md) (actualización del borde), [0030](0030-nombres-de-bases-de-datos-y-aks.md) (ingesta de producción), [0034](0034-episodios-recorrido-y-ocupacion-anonima.md) (episodios, recorrido y ocupación anónimos)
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
4. El doble de `visionkit` vive en `apps/edge/dev/visionkit_standin/`. El contenedor de desarrollo de `camera-lab` lo monta en modo lectura. No entra en ninguna imagen.
5. El doble no ejecuta modelos y no mira la imagen. Toma del mundo simulado las personas, su recuadro, casco, chaleco, celular y la posición de su cabeza (decisión 11 de la etapa 3). Oculta cada cabeza con un parche plano. Sin el código de cuadro o sin la verdad del simulador, entrega un cuadro negro y ninguna persona (falla cerrada). Exige la variable `VISIONKIT_STANDIN_SIMULATED_ONLY=1` y estampa un aviso al pie de cada cuadro. Sin la variable no hay video (falla cerrada).
   - ADVERTENCIA: el doble no es un anonimizador. Oculta solo las cabezas que el simulador informa. Úsalo solo con datos simulados.
6. El punto de prueba es `P-11`. Su cámara es la cámara virtual `p01-pan1` del simulador, por RTSP: el flujo codificado `lab-p01-pan1` (decisión 11 de la etapa 3).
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
| 3 | Fuente `camera-lab` con el doble de `visionkit`: hallazgos, miniatura y `observations` de `P-11`. Hecha en desarrollo (sección siguiente) | `feat/hss-edge-camera-lab` |
| 4 | Nube → borde: `cfg/zones`, PTZ, snapshot y video en vivo. Hechos: snapshot, video en vivo, evidencia bajo demanda y PTZ (decisión 13). Falta `cfg/zones` | Después |
| 5 | `visionkit` real, GPU, ZED Box, banco de oficina y terreno | Después |

### Etapa 3 en desarrollo (2026-12-11)

La cadena completa funciona en desarrollo, solo con video simulado: cámara virtual `p01-pan1` → `camera-lab` con el doble → `hss-edge` (fuente `camera-lab`) → MQTT y HTTPS → aplicación. `make edge-e2e` lo comprueba. Detalle: [`docs/borde/05_integracion-camera-lab-con-doble.md`](../borde/05_integracion-camera-lab-con-doble.md).

Decisiones de la etapa:

1. `make edge CAMERA_LAB_DIR=<ruta>` construye `gchub-camera-lab:dev` desde un clon local con `scripts/camera-lab-image.sh` (`infra/camera-lab/Dockerfile.dev`, constructor clásico de Docker). El script resuelve la ruta a una carpeta absoluta y rechaza otro valor. `make edge` sin la variable sigue con la fuente `fake`.
2. `camera-lab` no tiene lockfile. El repositorio guarda uno para la imagen de desarrollo: `infra/camera-lab/requirements.txt`, con versión exacta y SHA-256 de cada archivo, generado con uv 0.13.12 desde `infra/camera-lab/requirements.in`. Cada versión tenía más de 7 días al generarlo (cuarentena de `AGENTS.md` sección 7). pip instala con `--require-hashes --only-binary=:all: --no-deps`. `setuptools` y `wheel` entran en la misma lista, en versiones sin avisos conocidos, y se desinstalan después de construir. El job OSV de `.github/workflows/dependencies.yml` escanea el archivo. El CI no construye ni escanea la imagen.
3. El doble y el entrypoint no entran en la imagen: el contenedor los monta en modo lectura. `VISIONKIT_STANDIN_SIMULATED_ONLY=1` solo existe en `infra/compose.camera-lab.yaml`.
4. `camera-lab` corre dentro del espacio de red de `hss-edge`: el banco escucha solo en `127.0.0.1`. Los 2 contenedores no comparten archivos.
5. Punto TLS de desarrollo: `hss-edge` mantiene `https://` con verificación del certificado. El stack agrega `edge-upload`, un reenviador TLS de la librería estándar de Python (`apps/edge/dev/upload_tls_proxy.py`) con una CA propia. La llave de la CA se borra al crearla. `hss-edge` recibe solo el certificado de la CA, en modo lectura. La subida cruza el contenedor `link`, como la del borde simulado. No hay imagen nueva de terceros.
6. La credencial RTSP va en un archivo del modo kit de `camera-lab`, en un tmpfs (modo 0600). No va en los argumentos del proceso ni en el entorno del banco.
7. Las zonas y la selección de fuentes entran como valores iniciales del modo kit (`inicial` de `kit.json`). `hss-edge` no escribe en el banco. Al iniciar, el entrypoint pide al simulador las zonas del suelo de la cámara, ya proyectadas a la imagen (`GET /truth/p01-pan1/zones`):
   - `exclusion` → zona `Z-P11-EXC` del banco, solo con la marca `people` (evento `zona`, `restricted_zone_entry`).
   - `no_phone` → zona `Z-P11-CEL`, solo con la marca `phone` (evento `celular`, `phone_in_prohibited_zone`).
   - `Z-P11-MON` cubre el cuadro completo con todas las marcas apagadas: no crea eventos. `hss-edge` la usa para las observaciones de EPP.
   - El `inventory` de `P-11` declara las 3 zonas, con los polígonos en metros del escenario `p01-frente-carguio` (`zonesVersion` 2). La cámara `P-11-PAN-1` copia la pose de `p01-pan1`: 9 m de altura, inclinación de 10° hacia abajo y 180° de campo.
8. `HSS_EDGE_SOURCE=fake` exige `HSS_EDGE_ALLOW_FAKE_SOURCE=1`: el doble de fuente no se activa por error.
9. `make edge-e2e` corre solo en el equipo. El CI no tiene `camera-lab`.
10. Los dibujos del banco (recuadros, estado de EPP y número de seguimiento, por ejemplo `#4 C- V-`) van en el video y en la foto del evento. `camera-lab` los enciende en cada inicio y no tiene un valor de `kit.json` para ellos. El entrypoint de desarrollo los apaga con `POST /api/overlays` cuando el banco responde. `hss-edge` sube una foto solo si `/api/status` informa `overlays` en `false`, sin cortes, desde antes del evento: es la segunda condición de falla cerrada de la foto, junto a la anonimización. Con los dibujos apagados, la foto del banco es el cuadro anonimizado sin dibujos (`camera_lab_core/video.py`, `623d02c`).

11. Datos del doble (2026-12-12). Con un guion fijo, los recuadros no coincidían con las personas del video y la foto no ocultaba nada. El doble toma ahora los datos del mundo simulado, sin IA:
    - El simulador entrega un flujo nuevo por cámara, `lab-<cámara>`: los mismos cuadros con un código de cuadro en la franja del OSD. El código es el tick del mundo en que el simulador dibujó el cuadro (`apps/simulator/src/video/frame-code.ts`; copia normativa en `apps/edge/dev/visionkit_standin/tests/frame_code_vectors.json`). Los flujos existentes no cambian.
    - El doble lee el código del cuadro y pide la verdad de ese tick: `GET /truth/<cámara>?tick=<n>` en el puerto 8710 del simulador, con el token `SIM_TRUTH_TOKEN`. La verdad trae cada persona visible: recuadro, recuadro de la cabeza, casco, chaleco y celular, con un número de seguimiento propio (nunca el id del actor). El simulador guarda la verdad 5 min. Desde el 2026-12-15 la verdad trae también la posición en el suelo (`ground`) y existe la ruta `GET /truth/<cámara>/latest` (ADR 0036); el doble no las usa.
    - El anonimizador del doble cubre la cabeza de cada persona con un parche plano de su color medio, con el margen `padding`, ampliado a la cuadrícula de 8 px de los bloques de luminancia del JPEG. Un parche plano permite una comprobación automática: `make edge-e2e` mide la variación de la luminancia dentro de cada cabeza en la miniatura.
    - Falla cerrada: sin código legible, sin respuesta del simulador o sin la verdad del tick, el anonimizador entrega un cuadro negro y los detectores no entregan personas. Una cámara real no tiene código: ninguna imagen suya sale del doble.
    - El token de la verdad es un secreto distinto del token del video crudo (`SIM_RAW_TOKEN`). El contenedor `camera-lab` recibe solo el primero. El entrypoint lo escribe en `/run/camera-lab/truth-token` (tmpfs, modo 0600) y lo quita del entorno del banco.
    - `make edge-e2e` compara cada hallazgo nuevo con la verdad: el recuadro del hallazgo coincide con una persona, esa persona tiene la falta del tipo del hallazgo y su cabeza está oculta en la miniatura (grupo v).

12. Segunda cámara: la PTZ (2026-12-15). El punto real `P-11` tiene la panorámica y una PTZ. `hss-edge` informa las 2 cámaras: estado, hallazgos con foto y episodios, snapshots, video en vivo, observaciones y grilla de ocupación.
    - El banco monta la API de la PTZ en `/ptz/api/...` (la panorámica sigue en `/api/...`). La anonimización y la salud son globales: `/api/anonimizacion` y `/api/health` (`camaras.panorama` y `camaras.ptz`). `/ptz/api/anonimizacion` no existe.
    - Cada regla de falla cerrada se aplica **por cámara**: la anonimización de su rol en `/api/health` y sus dibujos en su propio `/api/status` (cada cámara tiene su interruptor). Una foto de un evento de la PTZ nunca se apoya en la prueba de la panorámica, ni al revés.
    - Una cámara cuyo `/ptz/api/status` no responde queda fuera de línea sola. Un banco que no responde deja las 2 fuera de línea.
    - Cada cámara tiene su propio observador, sus episodios (`episodes.json` y `episodes-ptz.json`), sus recuadros y su tamaño de cuadro (la PTZ es de 2592 × 1944 y no está rotada). Los números de seguimiento de las 2 cámaras son espacios distintos y nada se une entre ellas: no hay identidad entre cámaras (regla de privacidad del ADR 0034). Una zona que incluye las 2 cámaras la observa solo la primera, para no enviar 2 mensajes del mismo período.
    - Las personas de la PTZ vienen de la IA de la propia cámara (`camara-epp`). La telemetría de carga (CPU, GPU, cuadros) sigue siendo la de la panorámica.
    - El `inventory` declara `P-11-PTZ-1` (rol `ptz`, con su bloque `ptz`) y 1 zona `monitoring` propia con `no_helmet` y `no_vest` (`Z-P11-PTZ`, `zonesVersion` 3). Los valores de pose son los de la PTZ del simulador: no son coordenadas reales.

13. Control manual de la PTZ (2026-12-15). El comando `ptz` del contrato (`move`, `zoom`, `preset`, `home`) ya no responde `unsupported`: `hss-edge` lo verifica como los otros comandos y lo ejecuta en la PTZ del banco.
    - `camera-lab` agrega `GET /api/ptz/position` y `POST /api/ptz/control`, en la API de la panorámica. Cada acción se convierte en 1 solo `AbsoluteMove` ONVIF, limitado al rango de la cámara, y el banco responde la posición que lee de ella, en grados (inclinación positiva hacia arriba) y con el zoom como aumento. El POST tiene la misma protección que `POST /api/overlays`: solo se acepta con un `Origin` igual a su `Host`.
    - El `inventory` manda: un preset sale solo si el `inventory` lo declara (`P-11-PTZ-1` no declara ninguno: `rejected` / `unsupported`), y `home` va a `homePreset` si existe. Sin `homePreset`, `home` va a la posición de inicio del banco: pan 0°, inclinación 0°, zoom 1×, o la que indique `ptz-control.json` del banco.
    - Los grados salen de una conversión lineal del rango normalizado ONVIF de la cámara a los rangos del `inventory` (pan −170° a 170°, inclinación −70° a 10°, zoom 1× a 25×). Esa conversión no está medida en la PTZ real. Hasta medirla, la posición que informa la cámara puede diferir de la física. Ver el riesgo siguiente.
    - Prioridad: cada orden manual detiene 60 s a `cola_ptz` y a `seguir_objetivo`. El control manual no cambia el estado de esos módulos: pasados los 60 s sin órdenes, siguen solos.
    - Plazo de 10 s por petición al banco. Un banco colgado retrasa el ciclo del agente 10 s por comando como máximo. Cada orden queda en el log con `cameraId`, `action` y resultado, sin la razón del operador.

## Alternativas descartadas

- `camera-lab` como submódulo de git: ver los motivos arriba.
- Publicar al contrato desde dentro de `camera-lab`: mezcla el canal con la nube y las dependencias de GPU en un proceso, y deja el contrato en un repositorio sin CI de este proyecto.
- Extraer el borde del simulador a un paquete TypeScript: el ADR 0024 y el ADR 0028 ya eligieron Python, y el equipo real ejecuta `camera-lab` en Python.
- Esperar a `visionkit`: bloquea las etapas 2 y 3, que no dependen de la exactitud del modelo.

## Consecuencias

- El repositorio recibe su primer código de producto en Python. Necesita un job de CI propio, reglas de dependencias y escaneo de la imagen.
- El contrato pasa a tener 2 implementaciones. Las pruebas de conformidad comparan TypeScript y Python con los mismos vectores.
- El esquema del contrato no une `data.pointId` con el punto del tema. La ingesta de la nube sí lo hace: rechaza el mensaje como suplantación (`point_mismatch`, `apps/web/layers/tower/server/edge/ingest.ts`).
- El doble valida la conexión entre las partes y la concordancia de las etiquetas con la imagen simulada. No valida la exactitud de un modelo ni un anonimizador real: sus datos vienen del simulador, no de la imagen.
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
- `camera-lab` recibe la URL RTSP, con su credencial, en los argumentos del proceso (`--camera-url`). El ADR 0016 pide no usar ese patrón en un borde real. El stack de desarrollo usa el modo kit: la credencial va en un archivo aparte (etapa 3). El borde real debe usar el mismo modo.
- El banco de `camera-lab` no tiene autenticación. Escucha solo en `127.0.0.1`. Cualquier proceso del equipo puede cambiar zonas o mover la PTZ.
- La conversión de grados de la PTZ (decisión 13) es una suposición lineal con los rangos del `inventory`. Si el rango normalizado de la cámara no cubre esos grados, un paso de 10° puede mover otro ángulo. Pendiente de medir en la PTZ real: mover `panDelta` 10 y medir el giro, y llevar la cámara a cada tope.
- Los presets ONVIF (`GotoPreset`) no están probados en la PTZ real. El token del preset es el número del `presetId`.
- Desarrollo: la construcción de la imagen ejecuta el backend de construcción (`setuptools`) sobre el código del clon, que no es de confianza. Las dependencias de terceros tienen hashes (decisión 2 de la etapa 3). Un aviso nuevo de una versión fija aparece en el job OSV semanal: alguien debe generar `requirements.txt` otra vez.
- Desarrollo: el contenedor `camera-lab` guarda el token de la verdad del simulador y alcanza el puerto 8710 del simulador. Ese puerto también entrega el video crudo de todas las cámaras, con otro token (`SIM_RAW_TOKEN`) que `camera-lab` no recibe. Con el token de la verdad, código externo puede leer las posiciones y el EPP de las personas simuladas de `p01-pan1` y las zonas de esa cámara. Solo desarrollo y datos simulados.
- Desarrollo: el contenedor `camera-lab` comparte el espacio de red de `hss-edge` en la red `site`. Alcanza MediaMTX, `link`, `edge-upload`, la consola del simulador y la salida a internet de Docker. MediaMTX pide la credencial de lectura y `edge-upload` y `link` llevan a la aplicación, que pide token o sesión. La consola del simulador (`simulator:8700`) no pide token con el valor por defecto `SIM_CONTROL_AUTH=off` (`infra/compose.sim.yaml`): su revisión de la cabecera `Host` no detiene a un cliente que envía `Host: 127.0.0.1:8700`. Desde `camera-lab`, código externo puede mover el mundo simulado y sus fallas. Solo desarrollo y datos simulados. Propuesta: `SIM_CONTROL_AUTH=token` y una red sin salida a internet cuando se usa el perfil `camera-lab`.
- Producción (etapa 5): la API del banco no tiene autenticación. Si el banco está caído, otro proceso del equipo puede escuchar en `127.0.0.1:<puerto>` y entregar eventos y fotos falsos a `hss-edge`, con la anonimización y los dibujos informados como correctos. El equipo real necesita un control propio: un usuario del sistema por proceso y una regla de firewall local, o una autenticación del banco.
- La prueba de la foto (anonimización activa y dibujos apagados) es un muestreo: `hss-edge` lee el banco cada 1 a 10 s. Un cambio que se deshace entre 2 lecturas no se ve, y una foto de ese intervalo puede salir con dibujos o sin anonimización. Riesgo aceptado mientras `camera-lab` no ofrezca un contador de cambios de los dibujos y del filtro en `/api/status`, o el estado de los dibujos en cada evento. Es una propuesta para quien mantiene `camera-lab`.
- Desarrollo: la imagen `gchub-camera-lab:dev` trae `ffmpeg` con avisos altos y críticos (Grype 0.122.1, 2026-12-11: 37 coincidencias). Las librerías vienen dentro de 2 paquetes de PyPI: `av` 17.1.0 (`ffmpeg` 8.1.1) y `opencv-contrib-python-headless` 5.1.0.95 (`ffmpeg` 9.0.2). No hay corrección disponible: `camera-lab` limita `av` a menos de 18, y 5.1.0.95 es la última versión de OpenCV. Riesgo aceptado solo en desarrollo: el banco decodifica solo el video de la cámara virtual, y el contenedor corre sin privilegios y con el sistema de archivos en modo lectura. El CI no construye ni escanea esta imagen. Un borde real necesita versiones corregidas antes de leer una cámara real.
- La fuente `fake` sigue en el paquete y en la imagen de producción de `hss-edge`. Se activa con 2 variables de entorno (`HSS_EDGE_SOURCE=fake` y `HSS_EDGE_ALLOW_FAKE_SOURCE=1`). Propuesta: sacarla del paquete, o enviar una marca que la nube muestre.

## Pendiente

Pendiente de la etapa 3 (2026-12-11):

- El doble informa la anonimización como activa. Con una cámara real entrega solo cuadros negros (no hay código de cuadro), y la variable de guarda lo detiene. El doble sigue sin ser un anonimizador: oculta las cabezas que informa el simulador, no las que ve. `hss-edge` no puede distinguir el doble del paquete real. Una defensa más necesita una marca del banco que diga qué anonimizador corre (por ejemplo, el nombre y la versión del paquete en `/api/health`). Es una propuesta para quien mantiene `camera-lab`.
- Las observaciones de `hss-edge` usan el cuadro completo como zona (`Z-P11-MON`). Las zonas del banco ya vienen proyectadas desde el simulador, pero `hss-edge` no proyecta zonas en metros a la imagen (brecha 9 del documento 2).
- La confianza del hallazgo sigue fija en 0.5 (decisión abierta 1).
- Los hallazgos dependen de lo que pasa en el mundo simulado: si nadie comete una falta frente a `p01-pan1`, no hay hallazgos. El director del simulador crea situaciones con faltas, pero el tiempo entre ellas varía.
- La verdad del simulador dura 5 min y se borra al reiniciar el mundo. Una foto más antigua no se puede comparar. `make edge-e2e` compara cada hallazgo apenas llega.
- Si `hss-edge` se reinicia, `camera-lab` queda sin red hasta el próximo `make edge CAMERA_LAB_DIR=<ruta>`.
- El observador de `make edge-e2e` usa la identidad `cloud` de la PKI de desarrollo, que también puede publicar comandos y configuración. Su contenedor puede leer las llaves de firma de comandos y de versiones. El script solo se suscribe. Propuesta: el servicio `pki` emite una identidad `observer` con solo lectura en la ACL.
- Los dibujos del banco: el banco los enciende en cada inicio. En desarrollo, el entrypoint los apaga y los eventos de los primeros segundos de cada inicio salen sin foto. En un punto real, alguien debe apagarlos: `hss-edge` solo lee el banco. Propuesta para quien mantiene `camera-lab`: un valor de `kit.json` para los dibujos, o una foto del evento siempre sin dibujos.
- Al cambiar los dibujos, el banco descarta el cuadro actual, pero un cuadro que se procesa en ese instante (unos 70 ms a 15 FPS) puede salir con los dibujos anteriores: `_process` no compara el valor de los dibujos (`camera_lab_core/video.py`). La prueba de `hss-edge` empieza en la primera lectura con los dibujos apagados, después de ese instante. Es una propuesta para quien mantiene `camera-lab`.
- La trazabilidad de un hallazgo de `P-11` en la aplicación dice "source: borde simulado". Los eventos de casco y chaleco del banco no traen zona (`zone: null`): la nube usa la zona por defecto del punto. Falta la etiqueta de origen de un borde real (ya listado abajo) y la zona de esos eventos (brecha 4 del documento 2).

- Confirmar los supuestos con quien mantiene `visionkit` (19 preguntas en `docs/borde/`).
- Decidir la confianza y las observaciones sin zona (decisiones abiertas 1 y 2).
- Confirmar el marco de coordenadas.
- Definir la licencia de `camera-lab` y su rama base.
- Proponer a `camera-lab` estos cambios: evento con recuadro, confianza, id de zona y fin del evento; salida RTSP anonimizada para el video en vivo.
- El punto real tiene 2 panorámicas y 2 a 3 PTZ (ADR 0024). `camera-lab` asume 1 panorámica y, como máximo, 1 PTZ. `hss-edge` mapea estas 2 (decisión 12).
- La nube trata a `P-11` como un punto del simulador: muestra "tope 10" con 11 puntos y marca su origen como `simulated_edge`. Falta decidir el tope y la etiqueta de origen para un borde real.
- La nube envía el comando `snapshot` a `P-11` cada 30 s. `hss-edge` no responde comandos hasta la etapa 4: cada comando vence (`edge_command_timeout` en el log de `web`).
- La aplicación muestra el mismo motivo, "conexión perdida", para una detención ordenada de `hss-edge` y para una caída. El contrato no tiene un motivo de detención ordenada (`apps/web/layers/tower/server/edge/map.ts`).
- La ingesta en vivo está apagada con `NODE_ENV=production`. El PoV con el carro real necesita su propio ADR (ADR 0030).

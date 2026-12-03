# 05. Guía de uso del simulador

> Confidencial. Uso interno bajo el NDA con GC-HUB SpA.

Estado: **en uso**. Las 10 fases (0 a 9) están hechas (2026-11-13). El diseño del mundo está en `04_mundo_3d.md`. Las decisiones están en los ADR [0016](../adr/0016-simulador-en-el-monorepositorio.md), [0018](../adr/0018-protocolo-borde-nube.md) y [0019](../adr/0019-video-en-vivo-por-webrtc-y-rele.md).

ADVERTENCIA: el simulador no es evidencia de aceptación del servicio. No mide la precisión de la IA ni la red real de la faena. Toda presentación con el simulador muestra la marca "Datos simulados".

## 1. Requisitos

- Docker con Docker Compose 2.23 o superior y GNU Make.
- No necesitas Node en el equipo para `make dev`, `make up` ni `make sim`.
- Acceso a internet en la primera ejecución, para descargar las imágenes base.
- Puertos 8700, 8554, 8889, 8189/udp y 8883 libres en `127.0.0.1`. Con `make dev` o `make up`, también 3100, 8090, 56379 y 8190/udp.
- VLC o ffplay, si quieres ver una cámara fuera de la consola.

## 2. Cómo iniciar

Ejecuta los comandos desde la raíz del repositorio.

| Comando | Acción |
| --- | --- |
| `make dev` | Levanta la aplicación y el mundo simulado (puerto 3100), con `--watch`. Ctrl+C lo detiene. |
| `make up` | Lo mismo, en segundo plano y esperando que todo esté sano. |
| `make down` | Detiene los contenedores. Conserva los volúmenes. |
| `make reset` | Detiene todo y borra los volúmenes (`sim-data`, `sim-pki`, `mqtt-data`, `sim-seed` y los de Valkey). |
| `make logs` | Muestra los logs de todos los servicios. |
| `make ps` | Muestra el estado de los servicios. |
| `make sim` | Levanta solo el simulador, sin la aplicación, con `--watch`. Sirve para trabajar en el simulador. |
| `make smoke` | Smoke test de seguridad y de datos de la aplicación (sección 9.6). Necesita `make up`. |
| `make sim-e2e` | Prueba de extremo a extremo: fallas, recuadros y origen del dato (sección 9.5). Necesita `make up OBSERVATION_PERIOD=60 HEARTBEAT=15`. Dura unos 7 min. |

La variable `OBSERVATION_PERIOD=<segundos>` fija el período de observación EPP del simulador (`SIM_OBSERVATION_PERIOD_SEC`: 60 o más, por defecto 300). Funciona con `make dev`, `make up` y `make sim`. Ejemplo: `make up OBSERVATION_PERIOD=60`.

`make dev` y `make up` hacen estos pasos:

1. Crean `.env` si no existe, o agregan solo las variables `SIM_*` que faltan. No imprimen valores.
2. Construyen las imágenes del simulador y de la aplicación (`--build`).
3. Levantan los servicios de `infra/compose.yaml` (`valkey`, `idp`), de `infra/compose.sim.yaml` (`pki`, `mqtt`, `link`, `simulator` y `mediamtx`) y de `infra/compose.dev.yaml` (`web` y `media-relay`).

`make sim` hace los pasos 1 y 2 y levanta solo los servicios de `compose.sim.yaml`. No levanta Nuxt, Valkey ni el IdP. La aplicación no tiene otra fuente de datos: sin el simulador, no muestra datos.

Al arrancar, el simulador hace estos pasos (Fase 10):

1. Lee la faena de `apps/simulator/faena/faena.json`: 10 puntos.
2. Escribe la semilla de desarrollo (30 días de historial) en el volumen `sim-seed` (`/seed`). Tarda menos de 1 s.
3. Levanta un mundo y un borde por cada punto operando (`P-01` a `P-04`) y un borde liviano por cada punto sin activar (`P-05` a `P-10`).
4. Conecta los 10 bordes al broker, cada uno con su certificado.

Medidas en Docker (2026-11-13, 4 mundos, 6 bordes livianos, snapshots de las 16 cámaras cada 30 s, nadie mirando):

| Medida | Valor |
| --- | --- |
| Arranque hasta los 10 bordes conectados y la semilla escrita | 0,9 s |
| CPU del simulador con `SIM_ACTIVITY=1` (promedio de 2 min) | 0,06 núcleos, 183 MiB |
| CPU con `SIM_ACTIVITY=10` (promedio de 3 min, con hallazgos y clips) | 0,11 núcleos, 437 MiB como máximo |
| CPU con 1 cámara en vivo por RTSP (promedio de 1 min) | 0,30 núcleos |

## 3. Puertos locales (solo 127.0.0.1)

| Servicio | Puerto | Uso |
| --- | --- | --- |
| API de control y consola | 8700 | Consola web y API. Sin token en uso local (`SIM_CONTROL_AUTH=off`, valor por defecto de Compose) |
| RTSP (MediaMTX) | 8554 | Video por TCP, con usuario y contraseña |
| WebRTC (MediaMTX) | 8889 | Señalización de WebRTC |
| WebRTC (MediaMTX) | 8189/udp | Medios de WebRTC |
| Broker MQTT | 8883 | MQTT 5 con TLS 1.3. Exige certificado de cliente |
| Relé de medios (`make dev`, `make up`) | 8190/udp | Medios WebRTC del video en vivo de la aplicación (ADR 0019) |

Los puertos 8710 (video sin comprimir) y 8720 (ONVIF) son internos. El puerto 8720 no se publica. `infra/compose.sim-onvif-debug.yaml` lo publica para una revisión manual.

## 4. Cómo abrir la consola

1. Abre <http://127.0.0.1:8700>.
2. La consola abre sin pedir token. Es el modo de uso local (`SIM_CONTROL_AUTH=off`).
3. Para exigir el token, por ejemplo en un equipo compartido, define `SIM_CONTROL_AUTH=token` en `.env` y reinicia. El token es el valor de `SIM_CONTROL_TOKEN` en `.env`.

PRECAUCIÓN: sin token, otro usuario o proceso del mismo equipo puede manejar el simulador. Los puertos siguen solo en `127.0.0.1`, y la consola rechaza las peticiones de otros sitios web.

ADVERTENCIA: no copies el token a un chat, a un commit ni a un log. No lo muestres en una presentación.

Selector de punto: el encabezado tiene la lista "Punto" con los 10 puntos. Elige un punto operando (`P-01` a `P-04`). Los puntos sin activar aparecen en la lista con la marca "(sin activar)" y no se pueden elegir: no tienen mundo, solo publican su inventario. Todas las pestañas actúan sobre el punto elegido. La consola recuerda el último punto en el navegador.

Pestañas de la consola:

| Pestaña | Función |
| --- | --- |
| Mapa del frente | Vista desde arriba. Muestra actores, vehículos, zonas y cámaras con su cono de visión. Permite arrastrar una cámara o un actor. |
| Cámaras | Muestra el video de las 4 cámaras del punto. |
| Vista libre 3D | Muestra el frente de trabajo en 3D. |
| Hallazgos | Lista los hallazgos del detector simulado, con su evidencia. |
| Fallas | Inicia y detiene fallas de cámara, borde, enlace e identidad. Muestra el estado del enlace y del borde (sección 9). |
| Guiones | Ejecuta un guion de fallas para una presentación (sección 9.3). |
| Conciliación | Compara lo que generó el simulador con lo que la nube confirmó (sección 9.4). |

Controles de la consola (`04_mundo_3d.md`, sección 8):

| Control | Función |
| --- | --- |
| PTZ | Paneo, inclinación, zoom y presets de la cámara elegida. |
| Acciones | "Quitar casco", "Entrar a zona", "Usar celular" y "Acercar vehículo". |
| Ambiente | Día, atardecer, noche y polvo. El director del punto respeta el ambiente que eliges durante 10 min. |
| Escenarios | Cargar, iniciar, pausar y reiniciar un escenario guiado. |

## 4.1 La faena y la "vida" de los mundos

Cada punto operando tiene su propio mundo, con su escenario de `faena.json`. Un director con semilla ("vida") hace que pasen cosas sin que nadie toque la consola:

- Quita el casco o el chaleco a una persona de una zona de monitoreo EPP y se lo devuelve después.
- Da el celular a una persona, también dentro de una zona de celular prohibido.
- Lleva a una persona a una zona de exclusión o restringida.
- Lleva a un peatón cerca de un vehículo en movimiento.

Reglas del director:

- Las tasas son las del perfil del punto, las mismas del historial de 1 mes (`docs/simulador/08_faena_e_historial.md`). Con `SIM_ACTIVITY=1`, un punto tiene de 2 a 4 situaciones por hora de turno de día.
- `SIM_ACTIVITY` multiplica las tasas: `0` deja el mundo en calma y `5` a `20` sirven para una demostración.
- El ambiente sigue la hora real del sitio (`America/Santiago`): día, atardecer desde las 18 h y noche de 20 h a 07 h. En la tarde hay episodios de polvo según el factor de polvo del punto. La noche del director tiene torres de luz: las cámaras no informan "imagen oscura". El polvo del director es liviano: no informa "imagen borrosa".
- Un guion en curso pausa el director de su punto. Una persona que mueves desde la consola queda fuera del director por 2 min.

Cada borde de un punto operando publica también:

- `inventory` (retenido) al conectar y cuando cambian las cámaras o las zonas aplicadas.
- `observations` cada 5 min por zona de monitoreo EPP: observaciones, con EPP, sin casco, sin chaleco y vacío de datos. Solo conteos.
- `health` de energía (batería bajo 25 %), enlace (ida y vuelta MQTT sobre 1,5 s), borde (reinicio, desfase de reloj y temperatura) y cámaras.
- Hallazgos con posición local, tamaño del grupo y versiones del modelo y de las reglas.

`cfg/zones` reemplaza las zonas del mundo del punto y `cfg/rules` cambia las reglas de su detector. Una configuración que el mundo no admite (por ejemplo, un polígono fuera del terreno) responde `rejected` y la anterior queda.

API de control de la faena (mismo token y mismas reglas que el resto):

| Ruta | Respuesta |
| --- | --- |
| `GET /api/points` | Los 10 puntos, su activación y si tienen mundo en este proceso. |
| Toda ruta de un mundo con `?point=P-02` | Actúa sobre el mundo de ese punto. Sin `point`, sobre el primer punto operando. Un punto sin mundo responde 404. |
| `GET /api/truth/evidence/<findingId>` | Verdad-terreno de la miniatura de un hallazgo (en vivo o del historial): tamaño del cuadro, caja del sujeto desde el búfer de identificadores, píxeles visibles y SHA-256 del archivo. Sirve para comprobar que la aplicación muestra esa imagen y que su recuadro cubre al sujeto. Un id desconocido responde 404. |

## 4.2 Los 4 mundos, el selector de punto, el historial y la evidencia bajo demanda

Los 4 mundos operando:

| Punto | Frente | Escenario |
| --- | --- | --- |
| P-01 | Plataforma 1 | Carguío con excavadora |
| P-02 | Camino de acarreo | Camino con bermas y cruce peatonal |
| P-03 | Acopio Sur | Acopios, cargador frontal y botadero |
| P-04 | Plataforma 3 | Movimiento de tierra con bulldozer y motoniveladora |

P-05 a P-10 no están activados: solo publican `inventory` y `state`.

Selector de punto de la consola:

1. Abre <http://127.0.0.1:8700>.
2. Elige un punto en el selector del encabezado. Los puntos sin mundo aparecen desactivados.
3. El mapa, las cámaras, las fallas, los guiones y la conciliación actúan sobre el punto elegido. La API usa `?point=P-NN`.

Historial y evidencia:

1. Al arrancar, el simulador escribe 30 días de historial en el volumen `sim-seed` (con la hora actual como "ahora") y Nuxt los carga. El historial es el mismo en cada arranque: misma semilla, fechas relativas a "ahora".
2. Un hallazgo del historial no tiene foto. Cuando una persona lo abre, la aplicación envía el comando `evidence.fetch`. El borde dibuja el episodio del hallazgo, sube la foto o el clip y la aplicación lo guarda en caché.
3. La aplicación muestra "Evidencia en camino" mientras espera (la foto tarda décimas de segundo; el clip, 1 a 2 s).
4. Los recuadros salen del mismo dibujo que la foto. `make sim-e2e` lo comprueba (grupo h).
5. `SIM_ACTIVITY` cambia la "vida" de los 4 mundos: `1` (por defecto, tasas del historial), `0` (calma) y hasta `20` (demostración). Ejemplo: `SIM_ACTIVITY=10 make dev`.

## 5. Cómo ver una cámara por RTSP

1. Busca el valor de `SIM_RTSP_READ_PASS` en `.env`. El usuario es `viewer`, salvo que `SIM_RTSP_READ_USER` diga otro.
2. Abre la URL con el transporte TCP. El mundo dibuja una cámara solo si alguien la mira.

```text
rtsp://viewer:<SIM_RTSP_READ_PASS>@127.0.0.1:8554/p01-ptz1
```

Ejemplo con ffplay:

```bash
ffplay -rtsp_transport tcp "rtsp://viewer:<SIM_RTSP_READ_PASS>@127.0.0.1:8554/p01-ptz1"
```

En VLC, abre la URL como flujo de red. Fuerza RTSP sobre TCP en las preferencias de entrada y códecs.

ADVERTENCIA: no escribas la contraseña en un script que entre al repositorio.

El formato del video es H.264 Constrained Baseline, 1280 × 720 a 15 fps. La ruta de otra cámara cambia el último tramo, por ejemplo `p01-ptz2` o `p01-top`. Los 4 puntos operando tienen sus 4 cámaras: `p02-ptz1` a `p04-top`. Desde el [ADR 0024](../adr/0024-camaras-por-rol.md) el layout objetivo es 5 cámaras por punto: `p01-pan1`, `p01-pan2` (180°) y `p01-ptz1` a `p01-ptz3`. La ruta `top` desaparece.

Los snapshots del borde no abren el flujo RTSP: el borde dibuja un cuadro de 640 × 360 de la cámara y una sola llamada corta a ffmpeg lo codifica. Un flujo RTSP solo existe mientras alguien lo mira.

## 5.1 Cómo ver el video en vivo en la aplicación

Requisito: el stack completo con `make dev` o `make up` (simulador, relé de medios y aplicación).

1. Ejecuta `make dev`. Si falta `SIM_RELAY_HOOK_SECRET` en `.env`, `make sim-env` lo agrega.
2. Abre `http://localhost:3100` e inicia sesión con un usuario de prueba, por ejemplo "Ana Admin".
3. Abre P5 de un punto operando (`P-01` a `P-04`): menú "P5 · Punto y cámaras" o `http://localhost:3100/app/tower/points/P-01`.
4. Espera unos 30 s. Las 4 cámaras muestran snapshots reales del mundo simulado.
5. Haz clic en "En vivo" en una cámara. El video aparece en 2 s a 4 s. El texto de la esquina muestra el estado y el tiempo que queda.
6. Para mover una cámara PTZ (hoy la `TOP`; desde el ADR 0024, la PTZ que elijas), haz clic en "Tomar control" y usa las flechas y el zoom. La imagen en vivo se mueve. La posición que muestra P5 es la que leyó el borde.
7. Haz clic en "Volver a snapshot" para cerrar la sesión. "Liberar control" lleva la cámara a la posición de vigilancia.

- Una sesión dura 300 s. Para una prueba más corta, define `SIM_LIVE_SESSION_SECONDS=30` (mínimo 20) antes de `make dev`.
- El período de los snapshots es `SIM_SNAPSHOT_SECONDS` (por defecto 30 s).
- El navegador necesita UDP hacia `127.0.0.1:8190`. Un navegador en otro equipo no recibe video: el relé anuncia solo `127.0.0.1`.
- Si el punto no tiene enlace o la cámara no tiene video, la aplicación muestra el motivo y no abre la sesión.
- Los presets de P5 no existen en las cámaras simuladas. Un preset muestra "El borde no tiene esta acción disponible".

- Los 4 puntos operando (`P-01` a `P-04`) alimentan P1 a P9 con sus hallazgos, su salud y su latencia.

PRECAUCIÓN: `make dev` y `make up` usan el puerto 3100. No los ejecutes a la vez.

## 6. Escenarios

Los escenarios están en `apps/simulator/scenarios/`.

| Escenario | Título | Contenido |
| --- | --- | --- |
| `p01-turno-normal` | P-01 turno normal | Turno sin incidentes. No genera hallazgos. |
| `p01-demo-guiado` | Demostración guiada | Demostración con 3 hallazgos. |
| `p01-e2e-rapido` | Prueba e2e rápida | Las 3 situaciones de la demostración en los primeros 15 s. La usa `make sim-e2e`. |
| `p01-frente-carguio` | Frente de carguío | Frente con equipos y ciclo de carguío. La cámara `p01-top` hace 3 movimientos PTZ. |
| `p01-noche-polvo` | Frente de carguío de noche con polvo | Mismo frente. A los 90 s pasa a noche con 80 m de visibilidad. |

Línea de tiempo de `p01-demo-guiado`:

| Segundo | Evento |
| --- | --- |
| 20 | Un trabajador se quita el casco. |
| 45 | Un trabajador entra a una zona. |
| 75 | Un trabajador usa el celular. |
| 110 | Aparece el polvo. |

## 7. Cómo ejecutar los tests

Los tests necesitan Node en el equipo y `pnpm install --frozen-lockfile`.

| Tarea | Comando |
| --- | --- |
| Tests del simulador | `pnpm --filter simulator test` |
| Lint y type check del simulador | `pnpm --filter simulator lint` y `pnpm --filter simulator typecheck` |
| Tests del contrato | `pnpm --filter @gchub/edge-contract test` |

El CI ejecuta lint, typecheck y tests de los dos paquetes.

## 8. Problemas comunes

| Síntoma | Causa y solución |
| --- | --- |
| `make sim` falla con "port is already allocated" | Otro proceso usa el puerto 8700, 8554, 8889 u 8189/udp. Detén ese proceso o ejecuta `make down`. |
| El simulador no refleja un cambio de código | `make dev` y `make sim` reconstruyen y reinician el simulador solos cuando cambia `apps/simulator` o `packages/edge-contract`. Espera cerca de 30 s. Con `make up`, ejecuta el comando otra vez. |
| Después de un reinicio del simulador, la consola pide el token otra vez | Solo ocurre con `SIM_CONTROL_AUTH=token`: las sesiones de la consola están en memoria. Ingresa el token de nuevo. |
| La consola rechaza el token | Solo ocurre con `SIM_CONTROL_AUTH=token`. Usa el valor actual de `SIM_CONTROL_TOKEN` en `.env`. |
| El lector RTSP pide credenciales | Usa el usuario `viewer` y el valor de `SIM_RTSP_READ_PASS` de `.env`. |
| Un volumen `sim-pki` antiguo (anterior a la Fase 7) no tiene los certificados de prueba | Ejecuta `make reset` y levanta el stack otra vez. |
| El ledger y los clips desaparecen | Se guardan en el volumen `sim-data` de Docker. `make down` conserva el volumen. |

## 9. Fallas, guiones y conciliación (Fase 7)

El simulador inyecta fallas reproducibles. Sirven para mostrar y para probar cómo reacciona la aplicación. Cada falla tiene un texto "Qué debe mostrar la aplicación" tomado de la sección 3.3 de `03_plan_desarrollo.md`.

### 9.1 Topología de red: el enlace es una frontera real

`infra/compose.sim.yaml` define 2 redes. El borde simulado llega a la nube solo a través del contenedor `link` (Toxiproxy 2.13.0).

```text
 red "site" (10.231.77.0/24)                       red "cloud"
 ┌────────────────────────────────┐        ┌──────────────────────────────────────┐
 │ simulator  (borde, ONVIF)      │        │ mqtt         (broker, alias cloud-mqtt)│
 │ mediamtx   (video del sitio)   │        │ web          (app, alias cloud-web)    │
 │                                │        │ media-relay  (relé, alias cloud-relay) │
 │            link  10.231.77.2 ──┼────────┼──▶ link                                │
 └────────────────────────────────┘        └──────────────────────────────────────┘
   mqtt:8883, web:3100, media-relay:8554 en "site" son nombres (alias) del contenedor link
```

Reglas de la topología:

- El simulador no tiene ruta al broker, a la aplicación ni al relé. Un intento de conexión directa a la IP de un servicio de `cloud` vence por tiempo.
- En `site`, `link` responde a los nombres `mqtt`, `web` y `media-relay`. La configuración del borde y los certificados no cambian.
- `link` tiene un proxy TCP por destino: `mqtt` (8883, el TLS pasa sin cambios), `web` (3100, evidencia y snapshots) y `relay` (8554, video en vivo). Están declarados en `infra/sim/toxiproxy.json`.
- La API de Toxiproxy escucha solo en `10.231.77.2:8474`, dentro de `site`. Exige el token `SIM_LINK_TOKEN` (`Authorization: Bearer`). Solo el simulador la usa. Nada de `link` se publica en el equipo.
- Con `make sim` (sin la aplicación) solo se usa el proxy `mqtt`. Los otros 2 proxies existen, pero nadie los usa.
- La subred `10.231.77.0/24` es fija: la llevan las direcciones de `infra/sim/toxiproxy.json`. Si choca con otra red, cambia la subred en los 2 archivos.

PRECAUCIÓN: Toxiproxy solo maneja TCP. Las fallas de enlace no degradan el video WebRTC (UDP).

### 9.2 Pestaña "Fallas"

La pestaña agrupa las fallas en Cámara, Borde, Enlace e Identidad. Cada tarjeta tiene sus parámetros, una duración y los botones "Iniciar" y "Detener". Arriba se ven las fallas activas con su tiempo restante, los proxies del enlace, la latencia MQTT del borde, el desfase de reloj y el número de reinicios.

| Grupo | Falla | Qué hace |
| --- | --- | --- |
| Cámara | `camera_down` | La cámara deja de entregar cuadros: su flujo RTSP termina y su dispositivo ONVIF no responde. |
| Cámara | `video_freeze` | El flujo sigue, con el mismo cuadro repetido. El monitor de flujo del borde informa "pocos FPS". |
| Cámara | `low_fps` | Un cuadro nuevo cada N cuadros. El monitor de flujo informa "pocos FPS". |
| Cámara | `camera_tamper`, `image_dark`, `image_blurry` | El dispositivo ONVIF emite el evento de manipulación, de imagen oscura o de imagen borrosa. |
| Borde | `edge_restart` | El agente se detiene (caída o limpia) y arranca otra vez con otro identificador de arranque. La cola en disco se conserva. |
| Borde | `clock_skew` | Desfase en segundos del reloj del borde. |
| Borde | `duplicate_events`, `out_of_order_events`, `delayed_events` | El borde envía cada evento 2 veces, en desorden o N segundos tarde. |
| Borde | `malformed_message` | Publica un mensaje inválido y otro de más de 64 KiB en el tema de hallazgos. |
| Borde | `evidence_tamper` | Cambia 1 byte de la próxima miniatura o clip, después de calcular su huella. |
| Borde | `battery_low`, `no_sun` | Telemetría con batería baja o sin energía solar. |
| Borde | `update_health_fails` | La comprobación de salud de la próxima actualización del borde falla. El borde vuelve a la versión anterior (sección 9.7). |
| Enlace | `link_down` | Corta todos los proxies. |
| Enlace | `mqtt_only_down` | Corta solo el proxy del broker. La evidencia sigue subiendo. |
| Enlace | `link_latency`, `link_bandwidth`, `link_reset`, `link_slow_close` | Tóxicos de Toxiproxy en los dos sentidos. La latencia se da por sentido: el viaje de ida y vuelta suma el doble. |
| Identidad | `cert_expired`, `cert_wrong_point`, `cert_unknown_ca` | El borde reconecta con un certificado de prueba. Al detener la falla vuelve a su identidad. |

Reglas de las fallas:

- Las fallas de cámara, de borde y de identidad actúan sobre el punto elegido en la consola. Una cámara de otro punto no existe en ese mundo.
- Las fallas de enlace son de la faena: hay un solo enlace para los 4 puntos. Una falla de enlace iniciada desde cualquier punto aparece en todos y corta a todos. "Detener todas" también la detiene.
- Una falla de cámara se aplica por cámara. Se pueden activar varias cámaras a la vez.
- `link_down` y `mqtt_only_down` no pueden estar activas juntas. Las 3 fallas de identidad y `edge_restart` tampoco.
- Cada falla termina sola al cumplirse su duración. `evidence_tamper` termina al usar sus créditos.
- Los certificados de prueba están en `/pki/test` del volumen `sim-pki`: vencido (P-01), válido de otro punto (P-02) y de una CA desconocida. Solo el servicio `pki` los crea y solo el simulador los lee. Son material de desarrollo.
- ADVERTENCIA: si el volumen `sim-pki` es anterior a la Fase 7, el servicio `pki` genera la PKI otra vez para crear los certificados de prueba. Ejecuta `make sim-reset` y levanta el stack otra vez.
- La API es `GET /api/faults`, `POST /api/faults/<id>/start` (con los parámetros), `POST /api/faults/<id>/stop` y `POST /api/faults/stop-all`. Usa el mismo token y las mismas reglas que el resto de la API de control.

Fallas que no están hechas:

- Pérdida y jitter de UDP con `netem`. No está hecha: necesita un contenedor con `NET_ADMIN`, solo corre en Linux y su efecto solo se comprueba con una sesión WebRTC real en un navegador. Queda como mejora futura (`03_plan_desarrollo.md`, sección 8.2).

### 9.3 Pestaña "Guiones"

Un guion es un archivo JSON de `apps/simulator/guiones/`. Nombra un escenario y lista pasos con el segundo de la simulación en que ocurren. Un paso inicia una falla o hace una acción del mundo. El formato no cambia el esquema de los escenarios.

```json
{
  "id": "corte-enlace",
  "title": "Título del guion",
  "description": "Qué muestra.",
  "scenario": "p01-demo-guiado",
  "endAtSec": 200,
  "steps": [
    { "at": 15, "fault": "link_down", "params": { "durationSec": 150 } },
    { "at": 60, "action": "look", "params": { "name": "dust" } }
  ],
  "expect": ["Nota en español para el presentador."]
}
```

- Acciones: `look`, `person_flag`, `person_goto`, `person_enter_zone`, `stop_fault` y `stop_all_faults`.
- Al iniciar un guion, el simulador detiene las fallas activas, carga el escenario y empieza desde el segundo 0. Si pausas la simulación, el guion se pausa.
- Un paso con error queda en el registro del guion y el guion sigue.
- Un guion corre solo en el punto de su escenario. Los 5 guiones son de `P-01`: la pestaña de otro punto no los lista. Un escenario solo se carga en su propio punto.

| Guion | Contenido |
| --- | --- |
| `turno-normal` | Turno sin fallas. |
| `ingreso-zona-exclusion` | Un trabajador entra al radio de giro de la excavadora. |
| `corte-enlace` | Corte de 150 s, no de 10 min: alcanza para que un hallazgo llegue tarde (más de 120 s). |
| `camara-caida` | Una cámara cae 60 s y otra sufre manipulación. |
| `ataque-identidad` | Certificado de otro punto, mensaje malformado y evidencia alterada. |

### 9.4 Pestaña "Conciliación"

La pestaña compara lo que el simulador generó con lo que la nube confirmó. La API es `GET /api/reconciliation`.

- Por cada hallazgo de la ejecución actual: hora de generación, hora de envío, hora de confirmación del broker (PUBACK), demora en segundos, si fue tardío (más de 120 s) y el estado de la miniatura y del clip (subido, rechazado, pendiente).
- Totales: generados, entregados, pendientes, tardíos, descartados por la política de la cola, duplicados enviados a propósito y desordenados enviados a propósito.
- Una ejecución nueva (cargar un escenario o iniciar un guion) empieza la conciliación otra vez.
- Las horas son del reloj del equipo, no del reloj del borde con desfase.

### 9.5 Prueba de extremo a extremo

`make sim-e2e` ejecuta `scripts/sim-e2e.sh`. Necesita `make up OBSERVATION_PERIOD=60 HEARTBEAT=15`. Dura unos 7 min porque las fallas corren en tiempo real.

- `HEARTBEAT=15` baja el latido de la ingesta de 30 a 15 s. El corte del broker del grupo b dura 60 s en lugar de 120 s. Sin el mensaje de última voluntad (Will), el punto pasa a offline después de 30 s sin señal, en lugar de 60 s.
- Sin `HEARTBEAT`, la prueba también pasa: usa el latido de 30 s y dura unos 8 min. El script lee el latido del contenedor `web`.

1. Lee `SIM_CONTROL_TOKEN` del archivo `.env` y no lo imprime. También acepta la variable de entorno.
2. Inicia sesión en la aplicación como el usuario de prueba `admin` del IdP de desarrollo.
3. Carga el escenario `p01-e2e-rapido` (las 3 situaciones de la demo guiada en los primeros 15 s), inyecta fallas y comprueba la reacción con la API de la aplicación (grupos a a g, solo sobre P-01).
4. Compara las imágenes y los recuadros con la verdad-terreno del simulador (grupo h).
5. Quita el casco a un trabajador de P-02 y comprueba qué datos cambian (grupo i).

| Caso | Falla | Qué comprueba |
| --- | --- | --- |
| a | `duplicate_events` | La app tiene exactamente los ids de la conciliación, sin duplicados. |
| b | `mqtt_only_down` 120 s | P-01 pasa a `offline` y vuelve a `operating`. La latencia y `publishedOnTime` coinciden con la demora medida. |
| c | `camera_down` | La cámara aparece fuera de línea en el detalle del punto y vuelve. |
| d | `evidence_tamper` | La nube no guarda el clip alterado. El simulador registra el rechazo. Si una persona pide el clip, la aplicación lo pide de nuevo al borde y lo sirve solo si pasa la verificación. |
| e | `cert_wrong_point` | La app no acepta datos de P-01 mientras la falla está activa. |
| f | `malformed_message` | La app sigue en marcha y no aparece ningún hallazgo nuevo. |
| g | `clock_skew` 300 s | El hallazgo queda sin latencia ni puntualidad. |
| h | Recuadros | Para 12 hallazgos (8 del historial en los 4 puntos y todos los tipos, 4 en vivo de la misma ejecución): la suma SHA-256 de la imagen que sirve la app es la de la miniatura del simulador (`GET /api/truth/evidence/<id>`), el primer recuadro de persona coincide con el recuadro del sujeto (±1 px) y los tipos de recuadro coinciden. |
| i | Origen del dato | Un trabajador de P-02 se quita el casco (`POST /api/persons/<id>/flag?point=P-02`). Aparece un hallazgo `no_helmet` de P-02, primero en P2. Suben los críticos de P1, el hallazgo está en P3 dentro de su zona y primero en P5, y P6 suma el hallazgo. Tras el siguiente período de observación, P6 suma observaciones e incumplimientos de P-02. Ningún valor de P-01 cambia. |

La espera del siguiente período de observación es `OBS_WAIT_SEC` (por defecto 150 s). Con el período por defecto de 300 s, define `OBS_WAIT_SEC=330`.

PRECAUCIÓN: la prueba cambia el escenario y las fallas del simulador. No la ejecutes durante una presentación.

Al terminar, la prueba deja P-01 con el escenario de la faena (`p01-frente-carguio`). Sus zonas pueden diferir de las del historial: para repetir el smoke test sobre una pila limpia, ejecuta `make down` y `make up OBSERVATION_PERIOD=60`.

### 9.6 Smoke test de la aplicación

`make smoke` ejecuta `scripts/smoke-test.sh` contra `http://localhost:3100`. Necesita `make up`. Dura cerca de 2 min.

- Busca los ids en la API (primer hallazgo pendiente de un punto, primera zona, primer reporte). No depende de ids fijos del mundo.
- Comprueba las cabeceras, el acceso anónimo, los roles, el alcance por punto (IDOR), CSRF, la revocación de sesión y el rate limit.
- Comprueba que existen 10 puntos y que 4 están activados.
- Pide la imagen de un hallazgo del historial, espera el estado `ready` y comprueba que llega con recuadros. La evidencia de un punto fuera de alcance responde 404.
- Se puede repetir: restaura el alcance que cambia y varía la zona que publica.

PRECAUCIÓN: el último paso activa el rate limit. El login queda bloqueado cerca de 1 min.

### 9.7 Actualización del borde

El simulador hace el papel del proveedor del software del borde (ADR 0028).

1. Al iniciar, antes de conectar los bordes, el simulador escribe el catálogo en el volumen `sim-releases` (`/releases`). El catálogo tiene `catalog.json` y 4 artefactos: software `sim-edge/0.1.0` y `sim-edge/0.2.0` (2 MiB cada uno), modelos `epp-v1.3` y `epp-v1.4` (1 MiB cada uno). Si el catálogo ya está completo, no lo escribe otra vez.
2. La aplicación lee el catálogo (solo lectura), publica un `cfg/release` retenido y firmado con la clave de versiones (`/pki/cloud/release-signing.key`). Esta clave no es la clave de los comandos.
3. El borde del punto comprueba el esquema, el punto, la firma (`release-signing.pub`) y la secuencia. Una secuencia menor responde `rejected`. La misma secuencia no hace nada: el mensaje retenido vuelve en cada reconexión.
4. El borde espera si la batería está bajo el mínimo o si la hora es anterior a `notBefore`. Después descarga los artefactos de la aplicación (`GET /api/edge/v1/releases/<id>/artifacts/<nombre>`, con reanudación), comprueba el SHA-256 e instala en la ranura inactiva (A o B).
5. El borde se reinicia con la versión nueva y hace la comprobación de salud (máximo 120 s): enlace MQTT, 1 cámara en línea o más, modelo íntegro y la falla `update_health_fails` apagada. Si pasa: `applied`. Si falla: vuelve a la ranura anterior, se reinicia otra vez y envía `rolled_back`.
6. Cada fase sale en `evt/update`. La línea "Borde" de la pestaña "Fallas" muestra el software, el modelo, la ranura y la fase.

Dónde queda el estado, por punto (`/data/points/<punto>/edge/release/`):

- `state.json`: ranura activa, versión anterior, última secuencia aceptada y versión en curso. Un reinicio sigue desde aquí (también una descarga a medias).
- `slots/a/` y `slots/b/`: artefactos y `manifest.json` de cada ranura.
- `download/<id>/`: descargas en curso (`.part`).
- La auditoría está en `edge/audit/commands.jsonl` (`command: cfg.release`).

Los puntos sin activar (P-05 a P-10) no reciben versiones. Sus versiones son las de `faena.json`.

PRECAUCIÓN: un volumen `sim-pki` anterior a esta función no tiene la clave de versiones. El servicio `pki` genera la PKI otra vez. Reinicia el broker, la aplicación y el simulador después.

## 10. Variables de entorno

`make dev`, `make up` y `make sim` agregan al archivo `.env` las variables `SIM_*` que faltan, con valores aleatorios. No imprime valores. Usa `.env.example` como referencia.

| Variable | Uso |
| --- | --- |
| `SIM_CONTROL_TOKEN` | Token de la consola y de la API de control. |
| `SIM_RAW_TOKEN` | Token del video sin comprimir entre `simulator` y `mediamtx`. |
| `SIM_RTSP_READ_USER`, `SIM_RTSP_READ_PASS` | Credencial de lectura RTSP. El usuario por defecto es `viewer`. |
| `SIM_EDGE_UPLOAD_TOKEN` | Token de la subida de evidencia. La aplicación lee el mismo valor. |
| `SIM_EDGE_CLOUD_URL` | URL base de la nube para la subida de evidencia. Vacía: el borde no sube. |
| `SIM_ONVIF_USER`, `SIM_ONVIF_PASS` | Credencial HTTP Digest de las cámaras ONVIF simuladas. |
| `SIM_RELAY_HOOK_SECRET` | Credencial del relé de medios para el hook de la aplicación. Mínimo 32 caracteres. |
| `SIM_LINK_TOKEN` | Token de la API de Toxiproxy del contenedor `link`. |
| `SIM_LIVE_SESSION_SECONDS` | Duración de una sesión de video en vivo. Opcional (por defecto 300 s). |
| `SIM_SNAPSHOT_SECONDS` | Período de los snapshots. Opcional (por defecto 30 s). |
| `SIM_ACTIVITY` | Multiplicador de la "vida" de los mundos. Opcional: `1` (tasas del historial), `0` (calma), hasta `20`. |
| `SIM_SEED_MAX_AGE_MIN` | Reusa una semilla completa con menos de estos minutos. Opcional (por defecto `0`: escribe una semilla nueva en cada arranque). |
| `SIM_OBSERVATION_PERIOD_SEC` | Duración de un período de `observations`. Opcional (por defecto 300 s, mínimo 60 s). Solo para pruebas. |

Variables del proceso que Compose ya define: `SIM_FAENA` (manifiesto, por defecto `faena/faena.json`), `SIM_SEED_DIR` (`/seed`), `SIM_RELEASE_DIR` (`/releases`, catálogo de versiones del borde, sección 9.7), `SIM_EDGE_TLS_DIR` (`/pki/edge`, una carpeta por punto) y `SIM_POINTS` (filtro opcional, por ejemplo `P-01,P-05`). `SIM_SCENARIO` (opcional) reemplaza el mundo de su propio punto. `SIM_EDGE_POINT` ya no existe.

ADVERTENCIA: son secretos de desarrollo. No los copies a un chat, a un commit ni a un log.

## 11. Guion sugerido para una presentación

Duración: los 5 guiones suman 880 s (unos 15 min), más el tiempo de las explicaciones. Prepara el stack antes, con `make up`.

1. Prepara 2 ventanas: la consola en `http://127.0.0.1:8700` y la aplicación en `http://localhost:3100/app/tower`.
2. Muestra la tabla de la sección 12. Di que los datos son simulados y que la marca "Datos simulados" está visible.
3. Muestra en la consola el mapa del frente y la pestaña "Cámaras". Di que el video sale del mundo 3D.
4. En "Guiones", inicia `turno-normal`. En la aplicación, abre P1 y P2. Muestra el punto en línea y los hallazgos con miniatura y clip.
5. Inicia `ingreso-zona-exclusion`. Espera el hallazgo crítico en P2. Un analista lo confirma o lo descarta.
6. Abre P5 de `P-01`. Haz clic en "En vivo" en una cámara, toma el control y mueve la cámara superior. Muestra que la imagen se mueve.
7. Inicia `camara-caida`. Muestra la cámara fuera de línea en P5 y el evento de manipulación. Muestra que el punto pasa a "atención".
8. Inicia `corte-enlace`. Muestra el punto "sin enlace" y la cola en el borde. Al volver el enlace, muestra los hallazgos tardíos (más de 120 s).
9. Abre la pestaña "Conciliación". Muestra que lo generado coincide con lo confirmado por la nube.
10. Inicia `ataque-identidad`. Muestra que el broker y la nube rechazan el certificado de otro punto, el mensaje malformado y el clip alterado.
11. Cierra con la sección 12: qué valida y qué no valida el simulador.

- `corte-enlace` dura 200 s y `ataque-identidad` 170 s. Cuenta con esos tiempos.
- Para responder una pregunta, usa las pestañas "Mapa del frente" y "Fallas".
- Como respaldo, graba antes un escenario en video. No tiene el mismo valor que la demostración en vivo.
- PRECAUCIÓN: no ejecutes `make sim-e2e` durante la presentación.

## 12. Qué valida y qué no valida el simulador

Fuente: `03_plan_desarrollo.md`, sección 1.

| El simulador valida | El simulador no valida |
| --- | --- |
| El protocolo entre el borde y la nube y su seguridad | La precisión de la IA (KPI-12, KPI-13) |
| La integración RTSP y ONVIF (video, PTZ y eventos de cámara) | La óptica, el zoom y la visión nocturna reales |
| La factibilidad del video en "tiempo real" y su latencia | El ancho de banda real de la faena |
| La reacción de la aplicación ante fallas | El consumo de energía y la capacidad del borde real (TBD-11) |
| Los flujos de las pantallas P1 a P9 con datos que cambian | La aceptación del servicio (ACE-04) |

ADVERTENCIA: el simulador no es evidencia de aceptación. No presentes una cifra del simulador como desempeño de la IA ni como dato de la faena.

Límites conocidos: no hay pérdida ni jitter de UDP (`netem`), ni WS-Discovery. Las fallas de enlace solo afectan TCP. Los demás límites están en `03_plan_desarrollo.md`, sección 8.2.

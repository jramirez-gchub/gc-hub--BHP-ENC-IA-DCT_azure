# 05. Guía de uso del simulador

> Confidencial. Uso interno bajo el NDA con GC-HUB SpA.

Estado: **en uso**. La Fase 1 (mundo 3D, video RTSP, consola, hallazgos), la Fase 2 (contrato) y la Fase 7 (fallas, guiones y conciliación) están hechas. El diseño está en `04_mundo_3d.md`. La decisión está en el [ADR 0016](../adr/0016-simulador-en-el-monorepositorio.md).

ADVERTENCIA: el simulador no es evidencia de aceptación del servicio. No mide la precisión de la IA ni la red real de la faena. Toda presentación con el simulador muestra la marca "Datos simulados".

## 1. Requisitos

- Docker con Docker Compose 2.23 o superior y GNU Make.
- No necesitas Node en el equipo para `make sim`.
- Acceso a internet en la primera ejecución, para descargar las imágenes base.
- Puertos 8700, 8554, 8889 y 8189/udp libres en `127.0.0.1`.
- VLC o ffplay, si quieres ver una cámara fuera de la consola.

## 2. Cómo iniciar

Ejecuta los comandos desde la raíz del repositorio.

| Comando | Acción |
| --- | --- |
| `make sim` | Levanta el simulador con logs en la terminal. Ctrl+C lo detiene. |
| `make sim-up` | Levanta el simulador en segundo plano y espera que esté sano. |
| `make sim-down` | Detiene los contenedores del simulador. |
| `make sim-logs` | Muestra los logs del simulador. |
| `make sim-app` | Levanta el simulador y la aplicación en modo `sim` (puerto 3100). |
| `make sim-app-up` | Lo mismo, en segundo plano y esperando que todo esté sano. |
| `make sim-e2e` | Prueba de fallas de extremo a extremo. Necesita `make sim-app-up`. Dura unos 12 min. |

`make sim` y `make sim-up` hacen estos pasos:

1. Crean `.env` si no existe, o agregan solo las variables `SIM_*` que faltan. No imprimen valores.
2. Construyen la imagen del simulador (`--build`).
3. Levantan `simulator` y `mediamtx` con `infra/compose.sim.yaml`.

`make sim` no levanta Nuxt, Valkey ni el IdP. El simulador y `make dev` son stacks separados.

## 3. Puertos locales (solo 127.0.0.1)

| Servicio | Puerto | Uso |
| --- | --- | --- |
| API de control y consola | 8700 | Consola web y API, con token |
| RTSP (MediaMTX) | 8554 | Video por TCP, con usuario y contraseña |
| WebRTC (MediaMTX) | 8889 | Señalización de WebRTC |
| WebRTC (MediaMTX) | 8189/udp | Medios de WebRTC |
| Relé de medios (`make sim-app`) | 8190/udp | Medios WebRTC del video en vivo de la aplicación (ADR 0019) |

El puerto 8710 (video sin comprimir) es interno. Solo el contenedor `mediamtx` lo alcanza.

## 4. Cómo abrir la consola

1. Abre <http://127.0.0.1:8700>.
2. Escribe el token de la consola. Es el valor de `SIM_CONTROL_TOKEN` en `.env`.

ADVERTENCIA: no copies el token a un chat, a un commit ni a un log. No lo muestres en una presentación.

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
| Ambiente | Día, atardecer, noche y polvo. |
| Escenarios | Cargar, iniciar, pausar y reiniciar un escenario guiado. |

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

El formato del video es H.264 Constrained Baseline, 1280 × 720 a 15 fps. La ruta de otra cámara cambia el último tramo, por ejemplo `p01-ptz2` o `p01-top`.

## 5.1 Cómo ver el video en vivo en la aplicación

Requisito: el stack completo con `make sim-app` (simulador, relé de medios y aplicación en modo `sim`).

1. Ejecuta `make sim-app`. Si falta `SIM_RELAY_HOOK_SECRET` en `.env`, `make sim-env` lo agrega.
2. Abre `http://localhost:3100` e inicia sesión con un usuario de prueba, por ejemplo "Ana Admin".
3. Abre P5 de `P-01`: menú "P5 · Punto y cámaras" o `http://localhost:3100/app/ola1/points/P-01`.
4. Espera unos 30 s. Las 4 cámaras muestran snapshots reales del mundo simulado.
5. Haz clic en "En vivo" en una cámara. El video aparece en 2 s a 4 s. El texto de la esquina muestra el estado y el tiempo que queda.
6. Para mover la cámara superior, haz clic en "Tomar control" y usa las flechas y el zoom. La imagen en vivo se mueve. La posición que muestra P5 es la que leyó el borde.
7. Haz clic en "Volver a snapshot" para cerrar la sesión. "Liberar control" lleva la cámara a la posición de vigilancia.

- Una sesión dura 300 s. Para una prueba más corta, define `SIM_LIVE_SESSION_SECONDS=30` (mínimo 20) antes de `make sim-app`.
- El período de los snapshots es `SIM_SNAPSHOT_SECONDS` (por defecto 30 s).
- El navegador necesita UDP hacia `127.0.0.1:8190`. Un navegador en otro equipo no recibe video: el relé anuncia solo `127.0.0.1`.
- Si el punto no tiene enlace o la cámara no tiene video, la aplicación muestra el motivo y no abre la sesión.
- Los presets de P5 no existen en las cámaras simuladas. Un preset muestra "El borde no tiene esta acción disponible".

PRECAUCIÓN: no ejecutes `make sim-app` junto con `make dev`. Los 2 usan el puerto 3100.

## 6. Escenarios

Los escenarios están en `apps/simulator/scenarios/`.

| Escenario | Contenido |
| --- | --- |
| `p01-turno-normal` | Turno sin incidentes. No genera hallazgos. |
| `p01-demo-guiado` | Demostración guiada con 3 hallazgos. |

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
| `make sim` falla con "port is already allocated" | Otro proceso usa el puerto 8700, 8554, 8889 u 8189/udp. Detén ese proceso o ejecuta `make sim-down`. |
| El simulador no refleja un cambio de código | La imagen se construye con `--build` en cada `make sim` y `make sim-up`. Ejecuta el comando otra vez. |
| La consola rechaza el token | Usa el valor actual de `SIM_CONTROL_TOKEN` en `.env`. |
| El lector RTSP pide credenciales | Usa el usuario `viewer` y el valor de `SIM_RTSP_READ_PASS` de `.env`. |
| El ledger y los clips desaparecen | Se guardan en el volumen `sim-data` de Docker. `make sim-down` conserva el volumen. |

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
| Enlace | `link_down` | Corta todos los proxies. |
| Enlace | `mqtt_only_down` | Corta solo el proxy del broker. La evidencia sigue subiendo. |
| Enlace | `link_latency`, `link_bandwidth`, `link_reset`, `link_slow_close` | Tóxicos de Toxiproxy en los dos sentidos. La latencia se da por sentido: el viaje de ida y vuelta suma el doble. |
| Identidad | `cert_expired`, `cert_wrong_point`, `cert_unknown_ca` | El borde reconecta con un certificado de prueba. Al detener la falla vuelve a su identidad. |

Reglas de las fallas:

- Una falla de cámara se aplica por cámara. Se pueden activar varias cámaras a la vez.
- `link_down` y `mqtt_only_down` no pueden estar activas juntas. Las 3 fallas de identidad y `edge_restart` tampoco.
- Cada falla termina sola al cumplirse su duración. `evidence_tamper` termina al usar sus créditos.
- Los certificados de prueba están en `/pki/test` del volumen `sim-pki`: vencido (P-01), válido de otro punto (P-02) y de una CA desconocida. Solo el servicio `pki` los crea y solo el simulador los lee. Son material de desarrollo.
- ADVERTENCIA: si el volumen `sim-pki` es anterior a la Fase 7, el servicio `pki` genera la PKI otra vez para crear los certificados de prueba. Ejecuta `make sim-reset` y levanta el stack otra vez.
- La API es `GET /api/faults`, `POST /api/faults/<id>/start` (con los parámetros), `POST /api/faults/<id>/stop` y `POST /api/faults/stop-all`. Usa el mismo token y las mismas reglas que el resto de la API de control.

Fallas que no están hechas:

- Pérdida y jitter de UDP con `netem`. No está hecha: necesita un contenedor con `NET_ADMIN`, solo corre en Linux y su efecto solo se comprueba con una sesión WebRTC real en un navegador. Queda como mejora de la Fase 8.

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

`make sim-e2e` ejecuta `scripts/sim-e2e.sh`. Necesita `make sim-app-up`. Dura unos 12 min porque las fallas corren en tiempo real.

1. Lee `SIM_CONTROL_TOKEN` del archivo `.env` y no lo imprime. También acepta la variable de entorno.
2. Inicia sesión en la aplicación como el usuario de prueba `admin` del IdP de desarrollo.
3. Carga la demo guiada, inyecta fallas y comprueba la reacción con la API de la aplicación.

| Caso | Falla | Qué comprueba |
| --- | --- | --- |
| a | `duplicate_events` | La app tiene exactamente los ids de la conciliación, sin duplicados. |
| b | `mqtt_only_down` 75 s | P-01 pasa a `offline` y vuelve a `operating`. La latencia y `publishedOnTime` coinciden con la demora medida. |
| c | `camera_down` | La cámara aparece fuera de línea en el detalle del punto y vuelve. |
| d | `evidence_tamper` | El hallazgo queda sin clip. El simulador registra el rechazo. |
| e | `cert_wrong_point` | La app no acepta datos de P-01 mientras la falla está activa. |
| f | `malformed_message` | La app sigue en marcha y no aparece ningún hallazgo nuevo. |
| g | `clock_skew` 300 s | El hallazgo queda sin latencia ni puntualidad. |

PRECAUCIÓN: la prueba cambia el escenario y las fallas del simulador. No la ejecutes durante una presentación.

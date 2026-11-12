# 05. Guía de uso del simulador

> Confidencial. Uso interno bajo el NDA con GC-HUB SpA.

Estado: **en uso**. La Fase 1 (mundo 3D, video RTSP, consola, hallazgos) y la Fase 2 (contrato) están hechas. El diseño está en `04_mundo_3d.md`. La decisión está en el [ADR 0016](../adr/0016-simulador-en-el-monorepositorio.md).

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

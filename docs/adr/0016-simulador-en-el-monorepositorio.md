# 0016. Simulador de cámaras y borde en el monorepositorio

- Estado: Aceptada
- Fecha: 2026-11-12

## Contexto

El proyecto aún no tiene cámaras, red local de punto ni borde. La aplicación necesita probar la integración con RTSP y con el protocolo entre el borde y la nube.

Objetivos del simulador:

- Reemplazar el hardware mientras no existe.
- Validar la integración RTSP y el protocolo entre el borde y la nube.
- Mostrar al cliente, en la etapa inicial, cómo quedaría el sistema.

Decisiones del usuario del 2026-11-12 (`docs/simulador/04_mundo_3d.md`, sección 1):

- SIM-U1: el mundo 3D va primero.
- SIM-U2: el lenguaje del mundo 3D es TypeScript.
- SIM-U3: el renderizador es un rasterizador propio por software, sin dependencias.
- SIM-U4: el paquete compartido `packages/edge-contract` queda aprobado.
- SIM-U6: la consola se muestra al cliente en la etapa inicial.
- SIM-U7: la Fase 0 empieza y las imágenes públicas se descargan.

## Decisión

1. El simulador vive en el monorepositorio como `apps/simulator`. Es un paquete del workspace de pnpm.
2. El contrato de mensajes vive en `packages/edge-contract` (`@gchub/edge-contract`). El simulador lo usa como borde simulado.
3. El simulador es solo para desarrollo y demostración. Nunca entra en una imagen de producción. El `Dockerfile` de `apps/web` no lo copia.
4. El simulador tiene su propio archivo de Compose: `infra/compose.sim.yaml`. Se levanta con `make sim`. No forma parte de `make dev`.
5. El simulador tiene un `Dockerfile` propio (`apps/simulator/Dockerfile`). Ese `Dockerfile` solo sirve a `compose.sim.yaml`.
6. El CI ejecuta lint, typecheck y tests de los dos paquetes nuevos. El CI no construye ni escanea la imagen del simulador. Esa imagen es solo de desarrollo.
7. El renderizador es código propio (ADR 0017).
8. El ámbito de commit `sim` agrupa los cambios del simulador.

## Seguridad

- Todos los puertos del simulador se publican solo en `127.0.0.1`: 8700, 8554, 8889 y 8189/udp.
- La API de control y la consola (puerto 8700) exigen un token (`SIM_CONTROL_TOKEN`).
- El puerto de video sin comprimir (8710) es interno. Solo el contenedor `mediamtx` lo alcanza, con otro token (`SIM_RAW_TOKEN`).
- Las rutas RTSP exigen usuario y contraseña. El usuario de lectura solo lee. El usuario que publica solo entra desde `127.0.0.1` del contenedor.
- Los secretos salen de `.env`. `make sim` agrega solo las variables `SIM_*` que faltan y no imprime valores.
- Los contenedores corren con `read_only`, `cap_drop: [ALL]` y `no-new-privileges`.
- Las imágenes tienen tag y digest fijos (ADR 0004): `node:24-alpine` y `bluenviron/mediamtx:1.21.3-ffmpeg`.
- El simulador no usa video ni imágenes reales de la faena. El mundo genera todas las imágenes.
- Las personas son cajas sin rasgos. No tienen nombre ni identificador estable entre escenarios.

## Alternativas descartadas

Las herramientas siguientes se evaluaron en `docs/simulador/01_bap.md` (sección 7):

- **CARLA, Isaac Sim, Unity, Unreal y Colosseum.** Exigen GPU o están descontinuados.
- **Gazebo y Webots.** Son pesados y no tienen RTSP.
- **Godot y Luanti.** Agregan un tercer lenguaje, Xvfb y un proceso por cámara.
- **Chromium sin pantalla para el render.** Usa una ruta de software en retiro y una imagen de más de 1 GB.
- **Mineflayer, MineRL, Malmo y ClassiCube.** Dependen de recursos o del EULA de Mojang.

## Consecuencias

- El workspace tiene 2 paquetes nuevos. `pnpm install` y el lockfile los incluyen.
- El CI tiene un job nuevo para los dos paquetes. El job `web` no cambia.
- La imagen del simulador no está en la matriz de escaneo de `containers.yml`. El filtro de rutas de ese workflow incluye `packages/**` porque la imagen `web` depende de ese directorio.
- El simulador no es evidencia de aceptación del servicio. No mide la precisión de la IA ni la red real de la faena.
- `packages/edge-contract` es un borrador v0. El ADR 0018 define el protocolo.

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
4. El simulador tiene su propio archivo de Compose: `infra/compose.sim.yaml`. Se levanta con `make sim` (solo el simulador). Desde el ADR 0020, `make dev` también lo levanta junto con la aplicación.
5. El simulador tiene un `Dockerfile` propio (`apps/simulator/Dockerfile`). Ese `Dockerfile` solo sirve a `compose.sim.yaml`.
6. El CI ejecuta lint, typecheck y tests de los dos paquetes nuevos. El CI no construye ni escanea la imagen del simulador. Esa imagen es solo de desarrollo.
7. El renderizador es código propio (ADR 0017).
8. El ámbito de commit `sim` agrupa los cambios del simulador.

## Seguridad

- Todos los puertos del simulador se publican solo en `127.0.0.1`: 8700, 8554, 8889 y 8189/udp.
- La API de control y la consola (puerto 8700) tienen 2 modos (`SIM_CONTROL_AUTH`). Con `token`, exigen `SIM_CONTROL_TOKEN`; es el valor por defecto del código. Con `off`, no piden token; es el valor por defecto de los archivos Compose.
- Decisión del usuario del 2026-11-13: el uso local no pide token, para no frenar las demostraciones. Riesgo aceptado: otro usuario o proceso del mismo equipo puede manejar el simulador.
- En los 2 modos siguen activos: el puerto solo en `127.0.0.1`, la lista de `Host` permitidos (contra DNS rebinding), el rechazo de peticiones de otros sitios (`Origin` y `Sec-Fetch-Site`) y la exigencia de JSON en las escrituras.
- El puerto de video sin comprimir (8710) es interno. Solo el contenedor `mediamtx` lo alcanza, con otro token (`SIM_RAW_TOKEN`).
- Las rutas RTSP exigen usuario y contraseña. El usuario de lectura solo lee. El usuario que publica solo entra desde `127.0.0.1` del contenedor.
- Los secretos salen de `.env`. `make sim` agrega solo las variables `SIM_*` que faltan y no imprime valores.
- Los contenedores corren con `read_only`, `cap_drop: [ALL]` y `no-new-privileges`.
- Los contenedores `mediamtx` y `media-relay` corren con el usuario `65534:65534`. La imagen del simulador corre como `node` y su etapa `runtime` no tiene `corepack`, `pnpm`, `npm` ni `yarn` (`AGENTS.md` raíz, sección 7). Solo el servicio `pki` corre como root, sin red, para asignar los dueños de las llaves.
- Cada servicio de `compose.sim.yaml` y `compose.dev.yaml` (antes `compose.sim-web.yaml`) tiene `mem_limit` y `pids_limit`. Los valores son generosos para 4 cámaras en vivo. No se probaron bajo carga. Sube un valor si Docker mata un servicio por memoria.
- La cookie de sesión de la consola es un identificador aleatorio de 256 bits. El servidor lo guarda en memoria (máximo 64, 12 h de vida) y lo borra en el logout.
- Los previews de la consola usan un conjunto fijo de anchos (160, 320, 480, 640, 960). El servidor sube el ancho pedido al siguiente valor del conjunto.
- Los clientes HTTP del borde (evidencia y snapshots) usan `redirect: 'error'`: el token no sigue una redirección.

### Riesgo residual: secretos en los argumentos de `ffmpeg`

- El publicador de `mediamtx` publica en `127.0.0.1` sin contraseña. La regla `ips` del usuario `any` limita ese permiso al contenedor.
- Siguen visibles en `argv` de `ffmpeg`, dentro de su contenedor: el token de video sin comprimir (`SIM_RAW_TOKEN`, cabecera `-headers`), la contraseña de lectura RTSP y el token de publicación al relé (URL de `ffmpeg` en `live.ts` y `snapshots.ts`). `ffmpeg` no lee estas credenciales de otro origen en esas entradas y salidas.
- La exposición es baja: solo procesos del mismo contenedor leen `/proc/<pid>/cmdline`, y la pila escucha solo en `127.0.0.1`. No uses este patrón en un borde real.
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

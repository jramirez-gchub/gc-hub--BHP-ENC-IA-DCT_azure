# AGENTS.md — apps/simulator

Estas reglas agregan detalle a `../../AGENTS.md`. Las reglas de la raíz también aplican.

## 1. Alcance

- Este paquete es solo para desarrollo y demostración. Simula el frente de trabajo, las cámaras PTZ y el borde.
- El paquete nunca entra en una imagen de producción. No lo agregues al `Dockerfile` de `apps/web`.
- El diseño está en `docs/simulador/04_mundo_3d.md`. La guía de uso está en `docs/simulador/05_guia_de_uso.md`.

## 2. Estructura

| Carpeta | Contenido |
| --- | --- |
| `src/world/` | Modelo del mundo: actores, zonas, cámaras, PTZ, línea de tiempo y reloj simulado. |
| `src/render/` | Rasterizador por software, búfer de identificadores, OSD y codificador PNG. |
| `src/scenario/` | Esquema Zod del escenario y carga del archivo. |
| `src/detector/` | Detector simulado: lee la verdad-terreno y crea los hallazgos. |
| `src/ledger/` | Libro de verdad-terreno (NDJSON). |
| `src/evidence/` | Miniatura y clip de cada hallazgo (`spawner.ts` lanza ffmpeg). |
| `src/media-pack/` | Medios de ejemplo de la Ola 1: clip, miniatura y anotaciones de cada escena de `media-pack/` (`make media`). |
| `src/runtime/` | Simulación en tiempo real y publicadores de video (`CameraFeeds`). |
| `src/control/` | API de control, consola estática y vistas previas. Con token (`SIM_CONTROL_AUTH=token`) o sin token en uso local (`off`). No quites la lista de `Host` ni el rechazo de otros sitios. |
| `src/edge/` | Borde simulado: MQTT con TLS mutuo, outbox, comandos firmados, subida de evidencia, video en vivo al relé (`live.ts`), snapshots (`snapshots.ts`) y zonas (`desired-config.ts`). Procesos con `spawn` y un arreglo de argumentos (`process.ts`). |
| `src/edge/onvif/` | Cliente ONVIF del borde: un `CameraLink` por cámara, registro estático, PTZ y salud de cámara. |
| `src/onvif/` | Dispositivos ONVIF simulados (subconjunto del Perfil T): un dispositivo por cámara del mundo. |
| `src/faults/` | Fallas (Fase 7): catálogo, controlador, cliente de Toxiproxy, guiones y conciliación. |
| `src/testing/` | Utilidades de los tests. Solo los archivos `*.spec.ts` las importan. |
| `src/main.ts` | Punto de entrada del servicio (`pnpm --filter simulator start`). |
| `src/cli.ts` | Comandos de desarrollo (sección 6). |
| `src/index.ts` | API pública. Los otros pasos (video, consola, detector) importan solo desde aquí. |
| `console/` | Consola web: Mapa del frente, Cámaras, Vista libre 3D, Hallazgos, Fallas, Guiones y Conciliación. |
| `media-pack/` | Escenas JSON de los medios de ejemplo, una por archivo `V01_...` a `V10_...` (escenario, cámara, semilla y duración). |
| `scenarios/` | Escenarios JSON: `p01-turno-normal`, `p01-demo-guiado`, `p01-frente-carguio` y `p01-noche-polvo`. |
| `guiones/` | Guiones de fallas en JSON para las presentaciones (5 archivos). |

## 3. Reglas

1. No escribas secretos en el código, en los escenarios ni en los tests.
2. No agregues videos ni imágenes reales. El mundo genera todas las imágenes.
3. Una persona es un conjunto de cajas sin rasgos. No tiene nombre ni identificador estable.
4. El identificador de un actor es un número válido solo dentro de una ejecución de un escenario.
5. Valida cada escenario con el esquema de `src/scenario/schema.ts`. Usa `z.strictObject` y límites de tamaño.
6. No uses `eval`, `new Function` ni `any`. ESLint los rechaza.
7. No agregues dependencias de render, de GPU ni nativas sin un ADR. Hoy las dependencias son `zod`, `mqtt`, `onvif` y `@gchub/edge-contract`.

## 3.1 ONVIF

1. El borde habla con las cámaras solo por ONVIF (`SIM_EDGE_CAMERA_MODE=onvif`). El modo `world` es solo para tests unitarios.
2. Solo `src/edge/onvif/client.ts` importa el paquete `onvif`. Valida cada respuesta con Zod. Los specs de conformidad también lo usan.
3. El lado del dispositivo no usa librerías XML. Usa el lector de `src/onvif/xml.ts`: rechaza DOCTYPE, entidades e instrucciones de proceso.
4. La autenticación por defecto es HTTP Digest SHA-256. MD5 (`SIM_ONVIF_DIGEST_MD5`) y WS-UsernameToken (`SIM_ONVIF_ALLOW_WSSE`) están apagados por defecto.
5. No publiques el puerto 8720 en el equipo. Para una revisión manual, usa `infra/compose.sim-onvif-debug.yaml`.
6. No hay WS-Discovery: el multicast no cruza la red bridge de Docker. El borde usa el registro estático `SIM_EDGE_CAMERAS`.
7. La API de estado de dispositivo es `ctx.onvif` (`setCameraCondition`, `setDeviceOptions`). La inyección de fallas la usa.

8. La biblioteca `onvif@0.8.3` guarda la respuesta de la cámara sin límite y la procesa con una expresión regular cuadrática. 1 MB de atributos `xmlns` bloqueó el event loop 37 s. Además, la cámara elige el algoritmo del Digest.
9. `OnvifClient` reduce el riesgo sin cambiar `node_modules`: un agente HTTP destruye la conexión sobre 64 KiB (`MAX_RESPONSE_BYTES`) o sobre 90 s (`MAX_RESPONSE_MS`). El cliente rechaza un desafío Digest que no sea SHA-256, salvo `allowMd5`. `client.spec.ts` prueba cada caso con cámaras hostiles en el mismo proceso.
10. Riesgo residual: una respuesta de menos de 64 KiB aún puede ocupar el event loop unos 0,15 s. ADVERTENCIA: reemplaza o aísla la biblioteca (por ejemplo, en un proceso aparte con límite de memoria) antes de que un borde real la use.

## 3.2 Fallas

1. Cada falla está en `src/faults/catalog.ts`, con un esquema de parámetros estricto y límites. El controlador (`controller.ts`) valida antes de iniciar.
2. Las fallas de cámara actúan en el lado del mundo: `CameraFeeds.setMode` y el estado del dispositivo ONVIF. Son deterministas.
3. Las fallas de enlace usan solo la API de Toxiproxy (`toxiproxy.ts`). La URL sale de `SIM_LINK_URL`, nunca de una petición. El token `SIM_LINK_TOKEN` no entra en logs ni en respuestas.
4. Las fallas del borde actúan sobre `EdgeChaos` (`src/edge/chaos.ts`). `EdgeSupervisor` es el dueño del agente: detiene, arranca y cambia su identidad.
5. Un guion es un JSON estricto (`src/faults/scripts.ts`). No cambia el esquema de los escenarios. El cliente envía el id del guion, nunca una ruta.
6. La conciliación (`src/faults/reconciliation.ts`) no lleva identificadores de personas.
7. La falla `clock_skew` mueve el reloj del borde: el desfase afecta las horas de los eventos y la comprobación de vigencia de un comando. La memoria de `jti` usa `UnskewedReplayGuard` (`src/edge/replay.ts`) con el reloj del equipo: el desfase no borra un `jti` vigente.
8. El borde llega a la nube solo por el contenedor `link`. No agregues una ruta directa entre las redes `site` y `cloud`.

## 4. Determinismo

- El mundo avanza en pasos fijos de 1/15 s con `World.step()`.
- El escenario y la semilla se inyectan. La hora del OSD sale de `startTime` más el tiempo del mundo.
- No uses `Math.random()`, `Date.now()`, `new Date()` ni `performance.now()` en `src/world` ni en `src/render`. Usa `createRng(seed)`.
- La misma semilla, el mismo escenario y los mismos comandos en los mismos pasos dan el mismo estado y el mismo cuadro.
- `src/structure.spec.ts` y el test de determinismo comprueban esta regla.

## 5. Código

- Node 24 ejecuta los archivos `.ts` sin build (type stripping). Importa con la extensión `.ts`.
- No uses `enum`, `namespace` ni propiedades en los parámetros del constructor. `erasableSyntaxOnly` los rechaza.
- En los bucles del rasterizador, no crees objetos ni arreglos por cara. Usa los arreglos tipados de `FaceList`.

## 6. Comandos

Ejecuta los comandos desde la raíz del repositorio.

| Tarea | Comando |
| --- | --- |
| Lint, type check y tests | `pnpm --filter simulator lint`, `typecheck`, `test` |
| Escribir un cuadro PNG | `pnpm --filter simulator frame -- --camera p01-ptz1 --t 9 --out /tmp/cuadro.png` |
| Medir el tiempo por cuadro | `pnpm --filter simulator bench` |
| Generar los medios de ejemplo de la Ola 1 | `make media` (en Docker). Sin Docker: `pnpm --filter simulator exec node src/cli.ts media-pack --out <carpeta>` |
| Iniciar el servicio | `pnpm --filter simulator start` (en Docker: `make sim`) |

Los comandos `bench-all`, `realtime` y `faces` no tienen script en `package.json`. Ejecútalos desde `apps/simulator` con `node src/cli.ts <comando>`:

- `bench-all`: mide cada escenario y cada ambiente.
- `realtime --seconds 60 --ffmpeg`: simula en tiempo real 4 cámaras y cuenta los ticks perdidos y la CPU.
- `faces`: cuenta las caras de cada modelo.
- `media-pack --out <carpeta>`: genera `<base>.mp4`, `<base>_miniatura.jpg` y `<base>.json` de cada escena de `media-pack/`. Opciones: `--only V02,V05` (por prefijo), `--force` (reemplaza) y `--scenes <carpeta>`. Omite una escena con los 3 archivos. Las anotaciones usan el formato de `apps/web/layers/ola1/server/utils/ola1-synthetic-evidence.ts`: cambia el formato solo junto con esa aplicación.

Opciones de `frame` (también `--x`, `--y` y `--z` para una pose libre): `--scenario`, `--camera`, `--t`, `--seed`, `--width`, `--height`, `--look`, `--visibility`, `--pan`, `--tilt`, `--hfov`, `--no-osd` y `--out`.

- Sin `--out`, el comando escribe en el directorio temporal del sistema. No escribas cuadros dentro del repositorio.
- Para un valor negativo, usa `=`. Ejemplo: `--pan=-20`.
- Presupuesto: 9 ms por cuadro a 1280 × 720 (paso del mundo, dibujo y verdad-terreno). La mediana medida es de 5,4 a 8,6 ms (`docs/simulador/04_mundo_3d.md`, sección 4.1).

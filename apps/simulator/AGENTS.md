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
| `src/detector/` | Detector simulado: lee la verdad-terreno y crea los hallazgos. Reglas por punto (`cfg/rules`). Observador EPP (`observer.ts`): conteos anónimos por zona y período. |
| `src/ledger/` | Libro de verdad-terreno (NDJSON). |
| `src/evidence/` | Miniatura y clip de cada hallazgo (`spawner.ts` lanza ffmpeg). |
| `src/runtime/` | Simulación en tiempo real y publicadores de video (`CameraFeeds`). |
| `src/control/` | API de control, consola estática y vistas previas. Con token (`SIM_CONTROL_AUTH=token`) o sin token en uso local (`off`). No quites la lista de `Host` ni el rechazo de otros sitios. |
| `src/edge/` | Borde simulado: MQTT con TLS mutuo, outbox, comandos firmados, subida de evidencia, video en vivo al relé (`live.ts`), snapshots dibujados (`snapshots.ts`), configuración deseada aplicada al mundo (`desired-config.ts`), evidencia bajo demanda (`evidence-fetch.ts`) y actualización del borde con ranuras A/B (`updater.ts`, `release-downloader.ts`, catálogo de versiones en `release-catalog.ts`, ADR 0028). Procesos con `spawn` y un arreglo de argumentos (`process.ts`). |
| `src/edge/onvif/` | Cliente ONVIF del borde: un `CameraLink` por cámara, registro estático, PTZ y salud de cámara. |
| `src/onvif/` | Dispositivos ONVIF simulados (subconjunto del Perfil T): un dispositivo por cámara del mundo. |
| `src/faults/` | Fallas (Fase 7): catálogo, controlador, cliente de Toxiproxy, guiones y conciliación. |
| `src/testing/` | Utilidades de los tests. Solo los archivos `*.spec.ts` las importan. |
| `src/site/` | La faena simulada (Fase 10): un `OperatingPoint` por punto operando (`point.ts`: mundo, cámaras, detector, observador, director, borde, fallas y guiones), un `LightEdge` por punto sin activar (`light-edge.ts`), la composición (`site.ts`), la "vida" (`director.ts`), zonas y reglas aplicadas e `inventory` en vivo (`zones.ts`) y la semilla al arrancar (`seed.ts`). |
| `src/main.ts` | Punto de entrada del servicio (`pnpm --filter simulator start`). Compone la faena y los servicios compartidos. |
| `src/cli.ts` | Comandos de desarrollo (sección 6). |
| `src/faena/` | Manifiesto de la faena (Fase 10): esquema, carga (`loadFaena`), hora local con cambio de horario (`time.ts`) e `inventory` del contrato de cada punto (`buildInventory`). |
| `src/history/` | Generador del historial de 1 mes (`generateHistory`), escritura de la semilla de desarrollo (`writeSeedBundle`) y recetas de evidencia (`writeRecipes`). Estadístico: no avanza el mundo. |
| `src/episodes/` | Evidencia bajo demanda de los hallazgos del historial (Fase 10.3): puesta en escena de la receta (`stage.ts`), dibujo de la miniatura y del clip (`render.ts`), codificadores de ffmpeg (`encode.ts`) y caché en disco (`cache.ts`). |
| `src/index.ts` | API pública. Los otros pasos (video, consola, detector) importan solo desde aquí. |
| `console/` | Consola web: Mapa del frente, Cámaras, Vista libre 3D, Hallazgos, Fallas, Guiones y Conciliación. |
| `scenarios/` | Escenarios JSON: `p01-turno-normal`, `p01-demo-guiado`, `p01-frente-carguio`, `p01-noche-polvo`, `p02-camino-acarreo`, `p03-acopio-sur` y `p04-plataforma-3`. |
| `faena/` | `faena.json`: los 10 puntos de la faena simulada (4 operando y 6 sin activar), el escenario de cada punto operando y su perfil estadístico. Detalle en `docs/simulador/08_faena_e_historial.md`. |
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

## 3.3 Faena, zonas e historial

1. Cada zona de un escenario tiene un `contractId` propio. Dos zonas de un escenario no comparten el id. El esquema lo rechaza.
2. Una zona tiene 2 tipos: `kind` (lo que usa el detector: `exclusion`, `transit`, `no_phone`, `monitoring`) y `contract.kind` (lo que publica el `inventory`: `monitoring`, `restricted`, `exclusion`, `operational_limit`).
3. Un escenario de un punto de `faena.json` tiene las 5 cámaras `pNN-pan1` y `pNN-pan2` (rol `panoramic`, proyección `panorama`, 180°, espalda con espalda) y `pNN-ptz1`, `pNN-ptz2`, `pNN-ptz3` (rol `ptz`), y los datos `contract` en todas sus zonas. `loadFaena` lo comprueba.
4. El perfil de un punto (`profile.zones`) lista exactamente las zonas de su escenario.
5. Los revisores y actores del historial son los usuarios de prueba del IdP de desarrollo (`src/history/users.ts`). Nunca un trabajador.
6. La semilla no tiene recuadros (`boxes: []`): los recuadros reales salen del episodio de evidencia. Las recetas (`recipes.ndjson`) quedan fuera de la carpeta de la semilla y no van a la nube.
7. Si cambias el generador, `faena.json` o un escenario de la faena, genera otra vez `fixtures/seed` (`fixtures/seed/README.md`). `src/history/frozen.spec.ts` compara byte a byte.

## 3.4 Episodios de evidencia

1. Un episodio es el escenario del punto de la receta, copiado en memoria y editado. No cambia `src/world`, `src/render` ni los archivos de `scenarios/`.
2. La API es `renderEvidence(recipe, 'thumbnail' | 'clip', deps)` y `episodeTruth(recipe, deps)`. La imagen, el clip y los recuadros salen del mismo dibujo: la verdad-terreno es el búfer de identificadores.
3. El sujeto es una persona del escenario. Camina despacio dentro de la condición del hallazgo durante los 6 s. Las demás personas cumplen las reglas: la puesta en escena retira a quien las incumple.
4. La miniatura es el cuadro del segundo 2. El clip dura 6 s a 15 cuadros por segundo. Los recuadros del clip son los de la miniatura.
5. El sujeto debe verse bien en la miniatura (mínimo 900 px visibles y 36 px de alto a 1280 × 720). Si no, las correcciones se aplican en este orden: (a) la cámara apunta y hace zoom, (b) el sujeto se acerca a la cámara dentro de la zona, (c) otra cámara de la zona, (d) la PTZ más cercana al sujeto con zoom (una panorámica no apunta ni hace zoom). Un cambio extra (e) mueve el sujeto a otro lugar de la zona. El contador `getStageStats()` cuenta cada una.
6. En una condición de noche, la puesta en escena agrega una torre de luz junto al sujeto si no hay otra cerca.
7. La caché (`<cacheDir>/<punto>/<uuid>.<jpg|mp4>` y un `.json` con el resultado) tiene un límite de 1 GiB con expulsión del menos usado. Los nombres salen solo de un `P-NN` y un UUID validados. Una llamada repetida no dibuja otra vez. Dos llamadas a la vez dibujan una sola vez.
8. Una persona no tiene identificador fuera del proceso: los recuadros no llevan ids.
9. `src/episodes/` no usa `Math.random`, hora del equipo ni `performance.now` (lo comprueba `stage.spec.ts`).
10. ffmpeg se lanza con `spawn` y un arreglo de argumentos, con el mismo `Spawner` del grabador. Los tests usan un ffmpeg falso. Un test con ffmpeg real se omite si ffmpeg no está instalado.

## 3.5 Faena en vivo (Fase 10)

1. Un proceso aloja los 10 puntos de `faena/faena.json`. Cada punto operando tiene su mundo, su borde, su certificado (`<SIM_EDGE_TLS_DIR>/<punto>`) y su carpeta (`<SIM_DATA_DIR>/points/<punto>/`). Un punto sin activar solo publica `state` e `inventory`.
2. Los servicios compartidos (video crudo, ONVIF) eligen el mundo por id de cámara: el id de cámara es único en la faena. La API de control elige el mundo con `?point=P-NN`. Sin `point`, usa el primer punto operando.
3. Las fallas de cámara, de borde y de identidad son del punto. Las fallas de enlace son de la faena: un solo controlador, un solo enlace.
4. Un guion solo corre en el punto de su escenario. Un escenario solo se carga en su punto.
5. El director ("vida") vive fuera de `src/world`. Lee un reloj inyectado y usa su propio generador con semilla. Emite los mismos comandos del mundo que la consola. Un guion en curso lo pausa. Una persona o un ambiente que la consola cambió quedan fuera del director por un tiempo.
6. Las tasas del director salen de `src/history/rates.ts`, las mismas del historial. No copies constantes del modelo en otro archivo.
7. El observador cuenta solo números. El mapa de marcas por persona vive en memoria y se borra al cerrar cada período. Ningún mensaje lleva un id de persona.
8. `cfg/zones` reemplaza las zonas del mundo y `cfg/rules` cambia las reglas del detector. Una configuración que el mundo no admite responde `rejected` y la anterior queda.
9. Los snapshots se dibujan directo desde el mundo (un cuadro de 640 × 360) y una sola llamada corta a ffmpeg codifica el JPEG desde stdin. No abren el flujo RTSP.
10. `evidence.fetch` usa el dibujo de `src/episodes/` para los hallazgos del historial. Máximo 2 dibujos a la vez y 8 en espera; más responde `busy`.

## 3.6 Verdad-terreno para el doble de prueba del borde real

1. La función es solo para desarrollo. Se activa con `SIM_TRUTH_TOKEN`. Sin esa variable, `/truth/*` y `?code=1` responden 404 y el servidor no calcula nada.
2. `GET /raw/<cámara>?code=1` (token de video crudo) entrega los mismos cuadros con un código de cuadro. El código va solo en la copia que se envía, nunca en el búfer compartido. `/raw/<cámara>` sin `?code=1` no cambia.
3. El código de cuadro (`src/video/frame-code.ts`) tiene 28 celdas: `1010`, 16 bits de `tick mod 65536` y un CRC-8 (polinomio 0x07, inicio 0x00). Indica el tick del dibujo: en `freeze` y `slow` el cuadro repetido conserva su tick.
4. La geometría compartida con Python está en `apps/edge/dev/visionkit_standin/tests/frame_code_vectors.json`. `frame-code.spec.ts` compara el codificador con ese archivo. Si cambias la geometría, cambia los 2 lados.
5. `GET /truth/<cámara>?tick=<0..65535>`, `GET /truth/<cámara>/zones` y `GET /truth/<cámara>/latest` usan `Authorization: Bearer <SIM_TRUTH_TOKEN>`. El token de video crudo no abre `/truth/*` y el token de verdad no abre `/raw`.
6. El historial de verdad (`src/video/truth.ts`) guarda como máximo 4500 cuadros (5 min) por cámara. Un reinicio de la simulación lo borra. Se borra también 30 s después de cerrar el último flujo con código.
7. Privacidad: el id del actor nunca sale de `truth.ts`. La respuesta usa `track`, un número pequeño que se asigna al ver a la persona por primera vez. Un reinicio de la simulación borra los `track`.
8. MediaMTX publica el flujo con código en la ruta `lab-<cámara>` (`infra/sim/mediamtx.yml`, grupo `$G1`).
9. `GET /truth/<cámara>/latest` (sin query) responde el cuadro más nuevo (200) o 204 si aún no hay cuadro. Cada llamada renueva un arriendo de 10 s que mantiene grabada la cámara, sin flujo con código. Cada persona trae `ground`: posición `[x, y]` en metros, redondeada a 0,1 m.

## 4. Determinismo

- El mundo avanza en pasos fijos de 1/15 s con `World.step()`.
- El escenario y la semilla se inyectan. La hora del OSD sale de `startTime` más el tiempo del mundo.
- No uses `Math.random()`, `Date.now()`, `new Date()` ni `performance.now()` en `src/world`, `src/render`, `src/faena` ni `src/history`. Usa `createRng(seed)`. "Ahora" es un parámetro: solo `src/cli.ts` y `src/main.ts` leen la hora del equipo.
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
| Prueba de extremo a extremo (fallas, recuadros contra la verdad-terreno, origen del dato) | `make up OBSERVATION_PERIOD=60` y después `make sim-e2e` (unos 15 min) |
| Iniciar el servicio | `pnpm --filter simulator start` (en Docker, solo el simulador: `make sim`; con la aplicación: `make dev`) |
| Dibujar la evidencia de hallazgos del historial (revisión visual) | `node apps/simulator/src/cli.ts episode --sample 24 --seed 1 --out <carpeta>` o `episode --recipes <archivo> --finding <id> [--kind thumbnail\|clip] --out <carpeta>` |
| Generar 1 mes de historial (semilla de desarrollo) | `node apps/simulator/src/cli.ts history --out <carpeta> [--now <ISO>] [--days 30] [--seed 1] [--recipes <archivo>]` |

Los comandos `bench-all`, `realtime` y `faces` no tienen script en `package.json`. Ejecútalos desde `apps/simulator` con `node src/cli.ts <comando>`:

- `bench-all`: mide cada escenario y cada ambiente.
- `realtime --seconds 60 --ffmpeg`: simula en tiempo real 4 cámaras y cuenta los ticks perdidos y la CPU.
- `faces`: cuenta las caras de cada modelo.

Opciones de `history`: `--now` (por defecto, la hora actual), `--days` (1 a 60), `--seed`, `--faena <archivo>` y `--recipes <archivo>`. El archivo de recetas debe quedar fuera de `--out`. El comando escribe `manifest.json` al final, con `complete: true`.

Opciones de `frame` (también `--x`, `--y` y `--z` para una pose libre): `--scenario`, `--camera`, `--t`, `--seed`, `--width`, `--height`, `--look`, `--visibility`, `--pan`, `--tilt`, `--hfov`, `--no-osd` y `--out`.

- Sin `--out`, el comando escribe en el directorio temporal del sistema. No escribas cuadros dentro del repositorio.
- Para un valor negativo, usa `=`. Ejemplo: `--pan=-20`.
- Presupuesto: 9 ms por cuadro a 1280 × 720 (paso del mundo, dibujo y verdad-terreno). La mediana medida es de 5,4 a 8,6 ms (`docs/simulador/04_mundo_3d.md`, sección 4.1).

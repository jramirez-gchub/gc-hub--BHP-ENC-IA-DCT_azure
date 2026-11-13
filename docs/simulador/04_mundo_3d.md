# 04. Mundo 3D del simulador

> Confidencial. Uso interno bajo el NDA con GC-HUB SpA.

Estado: **construido** (Fases 1 y 9). El código está en `apps/simulator/src/world` y `apps/simulator/src/render`. Las secciones 2 y 10 conservan la medición del prototipo y el plan original.

Este archivo responde 3 preguntas: en qué lenguaje se hace el mundo 3D, con qué herramientas y cómo se desarrolla. También dice qué pasa con los videos pregrabados.

## 1. Decisiones del usuario (2026-11-12)

| ID | Decisión | Respuesta |
| --- | --- | --- |
| SIM-U1 | Orden de las fases | **El mundo 3D va primero.** Cambia el orden que proponía el plan. |
| SIM-U2 | Lenguaje del mundo 3D | TypeScript. El usuario pidió la opción más óptima. La medición de la sección 2 la define. |
| SIM-U3 | Renderizador | Rasterizador propio por software, sin dependencias. Lo define la misma medición. |
| SIM-U4 | Paquete compartido `packages/edge-contract` | Aprobado. |
| SIM-U6 | Consola del simulador | **Se muestra al cliente en la etapa inicial**, para que vea cómo quedaría el sistema. |
| SIM-U7 | Empezar la Fase 0 y descargar las imágenes públicas | Aprobado. |

Abierta: SIM-U8 (cerrar el pull request de los videos pregrabados, sección 9; el simulador ya genera los medios de ejemplo). SIM-U5 (broker local) usa Mosquitto 2.1.2 y espera la confirmación del usuario.

## 2. Lenguaje y herramientas: medición

Prueba del 2026-11-12 en el equipo de desarrollo (20 núcleos, sin GPU dedicada, Node 22.20.0, ffmpeg 6.1.1). Escena de prueba: 4.830 caras, 12 personas, 3 vehículos, a 1280 × 720.

| Opción | Tiempo por cuadro | 4 cámaras a 15 fps en tiempo real |
| --- | --- | --- |
| **Rasterizador propio en TypeScript (prototipo, sin dependencias)** | 5,2 ms: 4,1 ms de dibujo, 0,7 ms de verdad-terreno y 0,5 ms de escena | **Sí.** Node usa 41 % de 1 núcleo. Cada ffmpeg (x264 `ultrafast`) usa cerca de 13 %. Total: cerca de 0,95 núcleos. |
| El mismo prototipo a 640 × 360 | — | Sí. Total: cerca de 0,32 núcleos. |
| Motor Python actual (`generador/engine.py`, numpy + PIL) | 160 ms con cámara fija; 167 ms con PTZ | **No.** Un proceso entrega 6 cuadros por segundo como máximo. 15 fps exigen cerca de 2,4 núcleos por cámara. |

Respuestas:

1. **Lenguaje: TypeScript.** El prototipo es unas 30 veces más rápido que el motor Python. Además usa el lenguaje, los tipos y las pruebas (Vitest) del resto del repositorio. No agrega Python a la imagen (ADR 0013).
2. **Herramientas: ninguna librería de render.** El renderizador es código propio, de unas 400 líneas. Las únicas piezas externas son `ffmpeg` (codifica H.264) y MediaMTX (publica RTSP).
3. **Lo más liviano: esta opción.** No usa GPU, OpenGL, Xvfb, Mesa ni un navegador. Una cámara ocupa cerca de 9 MB de memoria en sus 3 búferes.

Límites de la medición:

- El motor Python dibuja más detalle: texturas, sombras y grano. La comparación no es entre imágenes iguales.
- No medí Three.js con headless-gl, Skia ni raylib. La opción sin dependencias cumple el criterio (menos de 2 núcleos) con margen, y las otras agregan binarios nativos.
- El contenedor usará Node 24. La medición es de Node 22.20.0, fuera de Docker.
- En la prueba, x264 `ultrafast` generó entre 0,9 y 2,1 Mbit/s por cámara. El control de tasa queda por ajustar.
- 1 de 150 ciclos empezó tarde en la prueba de 4 cámaras.

Mundo actual después de la Fase 9 (imágenes generadas por el código, sin retoque):

![Frente de carguío de día, cámara PTZ-3](img/mundo_dia.png)

![Cámara superior con zoom: la excavadora carga un camión](img/mundo_carguio_zoom.png)

## 3. Modelo del mundo

El mundo es datos y reglas. No depende del render.

| Elemento | Contenido |
| --- | --- |
| Coordenadas | Metros. X al este, Y al norte, Z arriba. Igual que el generador actual. |
| Terreno | Plataforma en Z = 0, caminos con huellas, bermas, bancos, rampas, pilas y horizonte (sección 4.1). |
| Altura del suelo | `World.heightAt(x, y)`: rampa, nivel de banco, pila o plataforma. Personas y vehículos se apoyan en ella. |
| Zonas | Polígonos en el suelo: exclusión, tránsito, zona sin celular y monitoreo EPP. Cada zona tiene un id del contrato propio (`contractId`) y sus datos del `inventory` (`contract`: tipo, nombre, cámaras y tipos de evento). Detalle en `08_faena_e_historial.md`. |
| Personas | Casco, chaleco y celular como estados. Rol de dibujo: `worker`, `flagger` (paleta), `surveyor` (trípode) y `rodman` (jalón). |
| Vehículos | 11 tipos (sección 4.1). Estado de brazo, tolva, carga y fase del ciclo de carguío. |
| Ciclo de carguío | Una excavadora carga una flota de camiones: espera, posición, retroceso, carga, salida, descarga y regreso. |
| Objetos | Conos, delineadores, barreras, calzos, señales, torres de iluminación, contenedores, baños, generadores y rocas. |
| Cámaras | Posición, altura, paneo, inclinación, campo visual y límites de movimiento. |
| Ambiente | Día, atardecer, noche y polvo (visibilidad en metros). Camino mojado detrás del aljibe. |

Reglas del modelo:

- El mundo avanza en pasos fijos de 1/15 s. El reloj y la semilla se inyectan.
- La misma semilla y el mismo escenario producen los mismos cuadros y los mismos eventos. Un test lo comprueba con la suma de un cuadro.
- Las personas son cajas sin rasgos. No tienen nombre ni identificador estable entre escenarios (PR-1, PR-6).
- Un actor sigue una ruta de puntos, o recibe una acción: "quita el casco", "entra a la zona" o "usa el celular".
- Un vehículo fuera de un ciclo espera si otro vehículo que va en su sentido está a menos de 20 m adelante, en su carril.
- Una orden "acercar vehículo" saca a un camión de su ciclo de carguío. La excavadora de un ciclo no acepta la orden.
- La baliza parpadea según el tick del mundo (1,5 Hz). El render no lee el reloj del equipo.

### 3.1 Ciclo de carguío

El escenario declara el ciclo en `loading` (esquema estricto, máximo 4 ciclos y 8 camiones por ciclo).

| Fase del camión | Qué hace |
| --- | --- |
| `approach` | Sigue su ruta del escenario hasta el punto de espera. |
| `queued` | Espera hasta que la posición de carga queda libre. Sale el primero que llegó. |
| `positioning` | Avanza al punto de giro, 20 m delante de la posición de carga. |
| `reversing` | Retrocede a la posición de carga. El rumbo es opuesto al avance. |
| `loading` | La excavadora hace `passes` pasadas: cava en el frente, gira, descarga el balde y vuelve. Cada pasada suma 1/`passes` de carga. |
| `leaving` | Sigue la ruta de salida. |
| `backing` | Retrocede el último tramo de la salida hasta el borde del botadero (si `dumpAtExitEnd`). |
| `dumping` | Levanta la tolva hasta 50°, la carga baja a 0 y la tolva vuelve. |
| `returning` | Sigue el circuito de regreso al punto de espera. |

La posición queda ocupada hasta que el camión que sale está a más de 38 m. Así el siguiente camión no cruza al que sale.

## 4. Renderizador

Técnica: rasterizador por software con búfer de profundidad (z-buffer). Código: `apps/simulator/src/render/`.

1. Cada objeto es un conjunto de polígonos convexos planos de 3 o 4 vértices: cajas, cajas con pendiente, prismas de 5 a 16 lados (ruedas, estanques, baldes, bermas) y troncos de cono (conos, pilas, volcán).
2. Las caras se agrupan. Cada grupo tiene una esfera envolvente: el renderizador descarta el grupo que la cámara no ve y dibuja los grupos de cerca a lejos.
3. El renderizador descarta las caras que no miran a la cámara y recorta las que cruzan el plano cercano.
4. Cada polígono se rellena por filas, con una fila por línea de pantalla. La profundidad se interpola como 1/z.
5. Escribe 3 búferes por cámara: color, profundidad e **identificador del actor en cada píxel**.
6. Después de lo opaco, aplica las calcomanías (sombras, camino mojado y charcos de luz), los volúmenes translúcidos (polvo y agua) y los halos de las lámparas. Ninguno escribe profundidad ni identificador.

| Dibuja | No dibuja |
| --- | --- |
| Polígonos con color plano por cara | Imágenes o texturas de archivo |
| Grano del suelo anclado al mundo (procedural, sin archivos) | Suavizado de bordes |
| Luz del sol con color, luz del cielo, torres de iluminación y faros | Sombras sobre otros objetos (solo sobre el suelo) |
| Sombras proyectadas sobre el suelo (sol de día; torres de noche) | Reflejos y transparencia real |
| Cielo en degradé, sol con halo y contraluz al atardecer | Rasgos de personas |
| Niebla por distancia (polvo) y montañas con aire claro | Nubes |
| Texto de cámara, hora y "SIMULADO" sobre la imagen | |

El búfer de identificadores es la razón principal para un renderizador propio. Entrega, sin costo extra, el recuadro exacto de cada actor y cuántos píxeles suyos ve la cámara.

### 4.1 Fase 9: realismo del mundo

Fuente de medidas y colores: `06_investigacion_faena.md`. Comandos: `pnpm --filter simulator bench`, `bench-all`, `realtime` y `faces` (`src/cli.ts`).

**Paisaje.**

| Elemento | Modelo | Valor |
| --- | --- | --- |
| Plataforma | Baldosas de 8 m con color de ruido suave (ocre, gris y rojizo). 4 m a menos de 50 m de una cámara. 2 m a menos de 30 m de una torre. | Sin vegetación |
| Camino de acarreo | Franja sin solapes, con 2 huellas oscuras por carril | 28 m de ancho en `p01-frente-carguio` (más de 3 veces el camión de 8,6 m) |
| Berma | Sección trapecio con talud de 37°, altura variable a lo largo | 2,4 m: 2/3 de la rueda de 3,6 m (DS 132) |
| Bancos | Cara inclinada en 2 estratos, berma y plataforma superior. Pie y cresta con desvío de 1 m | 2 bancos de 10 m, berma de 8 m, cara de 65° |
| Rampa | Superficie inclinada con huellas, taludes de 37° y bermas | 6 m en 52 m (11,5 %, máximo 15 %) |
| Pilas y botaderos | Polígono de 12 lados (o estirado), talud de 37°, cima plana, rocas al pie | Material estéril, mineral o tronado |
| Horizonte | Anillos de suelo hasta 2,5 km, 30 cordones de cerros a 1,1 a 2,4 km y volcán con cima clara a 3,2 km | La niebla de lo lejano usa 42 % de la distancia de día |

**Grano del suelo (textura sin archivos).** Opciones medidas (cámara PTZ-3, 1280 × 720):

| Opción | Costo | Resultado |
| --- | --- | --- |
| Hash por píxel (2 octavas, `Math.imul`) | +3,4 ms por cuadro | Rechazada: demasiado lenta |
| Tabla de 256 × 256 niveles (fina + gruesa) indexada por la celda del mundo | +1,1 ms por cuadro | **Elegida** |
| Tabla con índice de punto fijo entero | 3,3 ns por píxel contra 2,5 ns (prueba de 1 millón de píxeles) | Rechazada: más lenta en V8 |
| Baldosas de 4 m en todo el suelo, sin grano | 4 veces más caras y sin detalle a menos de 20 m | Rechazada. Baldosas finas solo cerca de torres y cámaras |

El punto del suelo bajo cada píxel avanza en línea recta a lo largo de una fila (la cámara no tiene giro lateral). El costo es 2 sumas y 1 consulta por píxel. La celda se elige por la distancia de la cámara a la cara: no cambia con el paneo ni con la inclinación, así que un punto del suelo conserva su color (test `models.spec.ts`). De noche el grano se apaga: el suelo oscuro no lo muestra.

**Luz.** Luz del cielo mayor en caras horizontales, sol con color por ambiente, torres con caída cuadrática y límite suave (charco de luz), faros con charco de luz de noche, halo de lámparas, contraluz al atardecer (más niebla del color del sol al mirar hacia él) y niebla parda en el ambiente de polvo. La niebla usa la distancia a la cara, no la profundidad: tampoco cambia con el paneo.

**Sombras.** Cada modelo declara de 1 a 8 cajas que proyectan sombra. El renderizador proyecta las 8 esquinas sobre el suelo en la dirección del sol, calcula la envolvente convexa y la dibuja como calcomanía. Un píxel en dos sombras se oscurece una sola vez. De noche, las torres proyectan las sombras de personas y vehículos bajos (hasta 3,2 m), con largo máximo de 1,8 veces la distancia a la torre.

**Vehículos y objetos** (medidas de la investigación, colores genéricos sin marcas):

| Modelo | Largo × ancho × alto (m) | Caras |
| --- | --- | --- |
| Camión de extracción (clase 230 t): visera, 6 ruedas de 3,6 m, tolva que se levanta, carga visible | 13,6 × 8,6 × 6,6 | 194 |
| Camión articulado (36 a 41 t), 3 ejes | 10,9 × 3,4 × 3,75 | 192 |
| Excavadora (clase 200 t): orugas, contrapeso, cabina elevada, pluma de 2 tramos, brazo y balde articulados, giro | 17 × 7,2 × 7 | 135 |
| Cargador frontal: chasis articulado, brazos y balde de 5,7 m | 15,5 × 5,7 × 7,1 | 170 |
| Tractor de orugas: rueda motriz elevada, hoja SU, desgarrador | 9,2 × 4,8 × 4,1 | 117 |
| Motoniveladora: hoja de 4,9 m girada 32°, ejes en tándem | 11 × 4,9 × 3,7 | 195 |
| Camión aljibe: estanque, barra de riego, abanicos de agua y camino mojado que seca en 150 s | 11,5 × 6,4 × 5,4 | 172 |
| Rodillo compactador: tambor, ROPS | 6,2 × 2,4 × 3,1 | 132 |
| Camioneta: franja reflectante, pértiga de 3,2 m con bandera, baliza que parpadea | 5,3 × 1,9 × 4,6 (con pértiga) | 150 |
| Bus de personal | 12 × 2,5 × 3,3 | 122 |
| Camión de combustible y lubricantes | 9 × 2,5 × 3,5 | 176 |
| Persona (casco, chaleco con 2 bandas, piernas y brazos que oscilan al caminar) | 1,85 de alto | 78 (98 a 108 con paleta, trípode o jalón) |
| Torre de iluminación (remolque, mástil, 4 lámparas) | 2,4 × 3,6 × 9 | 122 |
| Contenedor oficina, baño, generador, barrera New Jersey, cono, delineador, calzo, señal, señal de velocidad, roca | Ver `PROP_DIMENSIONS` en `props.ts` | 5 a 39 |

Un camión rápido en un camino seco levanta polvo (3 volúmenes translúcidos detrás). Sobre camino mojado no levanta polvo.

**Rendimiento** (equipo de desarrollo de 20 núcleos con otros procesos activos, Node 24.22.3, 1280 × 720; total = paso del mundo + dibujo + verdad-terreno):

Antes (renderizador de cajas, `bench`, promedio por cuadro): `p01-turno-normal` de 4,9 a 6,2 ms en los 4 ambientes; `p01-demo-guiado` de día de 5,2 a 6,0 ms.

Después (`bench-all`, 120 cuadros por cámara; mediana y percentil 95):

| Escenario | Ambiente | PTZ-1 | PTZ-2 | PTZ-3 | TOP |
| --- | --- | --- | --- | --- | --- |
| `p01-turno-normal` | día | 6,3 (8,3) | 6,7 (8,2) | 7,8 (9,4) | 7,4 (9,0) |
| `p01-turno-normal` | atardecer | 6,5 (9,2) | 6,9 (9,0) | 7,7 (8,4) | 7,6 (8,3) |
| `p01-turno-normal` | noche | 5,4 (6,0) | 5,7 (6,1) | 6,6 (7,1) | 6,3 (7,1) |
| `p01-turno-normal` | polvo | 6,1 (7,2) | 6,5 (7,7) | 7,4 (8,4) | 7,3 (10,2) |
| `p01-demo-guiado` | día | 6,4 (7,0) | 6,3 (6,6) | 7,5 (8,9) | 7,4 (8,1) |
| `p01-frente-carguio` | día | 6,3 (8,4) | 6,6 (7,7) | 8,0 (11,5) | 6,8 (8,0) |
| `p01-frente-carguio` | atardecer | 6,6 (7,7) | 7,2 (9,6) | 8,6 (10,6) | 7,2 (10,6) |
| `p01-frente-carguio` | noche | 6,0 (7,6) | 6,1 (6,3) | 7,0 (7,2) | 6,2 (6,8) |
| `p01-frente-carguio` | polvo | 6,2 (6,6) | 6,5 (6,9) | 7,6 (7,9) | 6,6 (7,0) |
| `p01-noche-polvo` | noche | 5,6 (6,1) | 6,0 (6,2) | 7,0 (8,3) | 6,6 (8,9) |
| `p02-camino-acarreo` | día | 6,1 (6,7) | 7,1 (7,6) | 6,1 (6,6) | 5,7 (6,1) |
| `p03-acopio-sur` | día | 5,7 (6,3) | 6,0 (6,4) | 5,7 (6,0) | 6,0 (6,7) |
| `p04-plataforma-3` | día | 5,7 (6,4) | 5,9 (6,2) | 6,5 (7,9) | 6,0 (6,9) |

Las filas de `p02-camino-acarreo`, `p03-acopio-sur` y `p04-plataforma-3` se midieron el 2026-11-13 con Node 22.20.0 (Fase 10).

Todas las medianas quedan en 8,6 ms o menos (presupuesto: 9 ms). Los percentiles 95 sobre 9 ms cambian de una corrida a otra: el equipo tenía otros procesos con 2 a 3 núcleos ocupados durante la medición.

| Medida | Antes | Después |
| --- | --- | --- |
| Pasada del detector (480 × 270, sin OSD), mediana por cámara | 0,8 a 1,2 ms | 0,8 a 1,5 ms (`p01-turno-normal`); 1,4 a 1,9 ms (`p01-frente-carguio`) |
| Caras de la escena `p01-turno-normal` (estática + actores) | cerca de 4.800 | 5.720 + 1.259 |
| Caras de la escena `p01-frente-carguio` | — | 7.431 + 3.192 |
| 60 s en tiempo real, 4 cámaras a 15 fps, con x264 `ultrafast` (`realtime --ffmpeg`) | — | 0 ticks perdidos de 899. Trabajo por tick: 31 ms promedio, 48 ms máximo (el período es 66,7 ms). Node 0,56 núcleos; cada ffmpeg 0,13 núcleos |
| 60 s de noche (`p01-noche-polvo`, sin ffmpeg) | — | 0 ticks perdidos de 899. 26 ms promedio, 43 ms máximo. Node 0,40 núcleos |

Medidas que hicieron posible el presupuesto: relleno por polígono (una fila por línea, no 2 triángulos), grupos con esfera envolvente y orden de cerca a lejos, baldosas de 8 m, sin baldosas bajo los caminos, filas cubiertas que el paisaje lejano salta, prueba de calcomanía sin división por píxel y verdad-terreno solo dentro del recuadro de identificadores, por tramos.

Memoria por cámara: los 3 búferes y 20 bytes del recuadro de identificadores. El búfer de sellos de las calcomanías (1 byte por píxel) es uno solo para todas las cámaras.

## 5. Cámaras virtuales y PTZ

- Cada punto tiene 4 cámaras: `PTZ-1`, `PTZ-2`, `PTZ-3` y `TOP`. La consola permite agregar, mover y quitar cámaras.
- El PTZ es real: cambia el paneo, la inclinación y el campo visual. La imagen se dibuja otra vez desde la pose nueva. No es un recorte digital.
- El movimiento tiene velocidad y límites. Un movimiento continuo tarda lo que tardaría una cámara. Así se prueba la semántica de ONVIF.
- El zoom reproduce la geometría: una persona a 100 m ocupa pocos píxeles con el campo visual ancho (TBD-06).

PRECAUCIÓN: el mundo reproduce la geometría, no la óptica. No uses sus imágenes para decidir la cámara, el lente ni la distancia de detección.

## 6. Verdad-terreno y hallazgos

El mundo conoce el estado de cada actor. El detector simulado crea los hallazgos con 2 pasos:

1. **Regla:** persona sin casco, persona sin chaleco, persona dentro de una zona, persona a menos de 12 m de un vehículo en movimiento y uso de celular.
2. **Visibilidad:** la cámara ve al actor si su cantidad de píxeles en el búfer de identificadores supera un umbral. Un actor tapado por un vehículo no genera un hallazgo en esa cámara.

Cada hallazgo lleva tipo, cámara, zona, hora de captura y recuadros. El libro de verdad-terreno (NDJSON) registra todo lo que el mundo generó.

## 7. Salida de video y evidencia

```text
Mundo ─▶ Renderizador ─▶ cuadros RGBA ─▶ ffmpeg (H.264) ─▶ MediaMTX ─▶ RTSP por cámara
```

- H.264 Constrained Baseline, sin cuadros B, GOP de 1 s, 1280 × 720 a 15 fps. El prototipo ya genera este formato.
- **Bajo demanda:** una cámara sin espectadores no dibuja ni codifica imagen. El detector usa una pasada de baja resolución, solo de identificadores.
- **Evidencia:** el simulador guarda los últimos segundos de cada cámara. Al crear un hallazgo, corta el clip y la miniatura de ese búfer.
- **Latencia:** la hora sobre la imagen permite medir el atraso real hasta el navegador.

## 8. Consola del simulador

La consola se muestra al cliente en la etapa inicial. Por eso tiene textos en español, la marca "Datos simulados" y el mismo cuidado visual que la Torre de Control.

| Zona de la consola | Función |
| --- | --- |
| Mapa del frente (vista desde arriba) | Muestra actores, vehículos, zonas y cámaras con su cono de visión. Permite arrastrar una cámara o un actor. |
| Vista de cámaras | Muestra el video de las 4 cámaras del punto. |
| Control PTZ | Paneo, inclinación, zoom y presets de la cámara elegida. |
| Acciones | "Quitar casco", "Entrar a zona", "Usar celular" y "Acercar vehículo". |
| Ambiente | Día, atardecer, noche y polvo. |
| Escenarios | Cargar, iniciar, pausar y reiniciar un escenario guiado. |
| Fallas, Guiones y Conciliación | Pestañas de la Fase 7 (`05_guia_de_uso.md`, sección 9). |

Una vista 3D libre dentro de la consola es posible con el mismo renderizador en el navegador. No está probada. Se evalúa después del primer hito.

## 9. Videos pregrabados (`infra/ola1-media`)

Respuesta corta: **el simulador genera los medios de ejemplo de la Ola 1.** Ya no hace falta el pack de videos de la otra rama.

El modo `mock` de la aplicación lee de `infra/ola1-media` 3 archivos por escena: `<base>.mp4`, `<base>_miniatura.jpg` y `<base>.json` (anotaciones por cuadro). Hay 10 escenas, de `V01_` a `V10_`. Antes los hacía un generador Python que vivía en la rama `feat/ola1-videos-sinteticos`.

El comando `media-pack` del simulador reemplaza ese generador. Cada escena es un escenario del mundo 3D con una cámara fija o una PTZ.

| Paso | Detalle |
| --- | --- |
| Escenas | `apps/simulator/media-pack/*.json`: un archivo por escena, con el escenario, la cámara, la semilla y la duración (24 s). |
| Cuadros | 1280 × 720 a 15 cuadros por segundo. El mundo avanza con pasos fijos y es determinista. |
| Video | ffmpeg codifica H.264 High, `yuv420p`, un cuadro clave por segundo y `+faststart`. Un `<video>` puede buscar un instante. |
| Miniatura | Cuadro central del video (`frames_data[floor(n / 2)]`), como espera la aplicación. |
| Anotaciones | Cajas por cuadro en píxeles y eventos con los nombres de tipo de la aplicación (`sin_casco`, `sin_chaleco`, `ingreso_zona_restringida`, `interaccion_persona_vehiculo`, `uso_celular_zona_prohibida`, `uso_celular`). Los eventos salen de `src/detector/rules.ts`. |

Las 10 escenas: `V01_dia_cumplimiento_total` (muestra negativa, sin eventos), `V02_dia_retiro_casco_y_jockey`, `V03_dia_sin_chaleco`, `V04_ingreso_zona_exclusion_excavadora`, `V05_cruce_peaton_camino_acarreo`, `V06_atardecer_contraluz`, `V07_noche_torres_iluminacion`, `V08_polvo_en_suspension`, `V09_ptz_zoom_larga_distancia` y `V10_celular_zona_y_oclusion`.

Cómo se genera:

1. Ejecuta `make media`. Usa la imagen del simulador, sin Node en el equipo y sin levantar servicios.
2. `make dev`, `make up`, `make sim-app` y `make sim-app-up` lo ejecutan solos si falta la última escena (`V10_...json`). No regeneran en cada inicio.
3. La carpeta no entra en git (ADR 0011). El pack completo pesa cerca de 28 MB y tarda cerca de 40 s.

Decisión SIM-U8: la aplicación ya no necesita los videos de la rama `feat/ola1-videos-sinteticos`. **Cerrar ese pull request sigue siendo decisión del usuario.** Hecho verificado: `main` nunca recibió los 78 MB.

## 10. Pasos de desarrollo del mundo (Fase 1)

| Paso | Entrega | Verificación |
| --- | --- | --- |
| M1. Mundo y renderizador | Paquete `apps/simulator` con el modelo, el renderizador y un comando que escribe un cuadro o un MP4 | Tests de proyección, de recorte, de determinismo y de recuadros. Lint y typecheck. |
| M2. Cámaras en vivo | 4 cámaras del punto P-01 por RTSP, con MediaMTX, en el perfil `sim` de Compose | `ffprobe` lee cada ruta. Medición de CPU dentro de Docker. |
| M3. Consola | Mapa, vista de cámaras, PTZ, acciones, ambiente y escenarios | Revisión en Chrome. La marca "Datos simulados" está visible. |
| M4. Hallazgos y evidencia | Detector simulado, libro de verdad-terreno, clip y miniatura | Test: un actor tapado no genera hallazgo. El evento sale en el segundo esperado. |

**Hito 1:** el presentador pone una cámara en el mapa, quita el casco a un trabajador y ve el hallazgo con su evidencia en la consola. El video llega por RTSP.

Después del Hito 1, el plan sigue con el contrato, el borde simulado y la ingesta en la Torre de Control (`03_plan_desarrollo.md`).

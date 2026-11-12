# 04. Mundo 3D del simulador

> Confidencial. Uso interno bajo el NDA con GC-HUB SpA.

Estado: **diseño**. Hay un prototipo medido, fuera del repositorio. El código del mundo no empezó.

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

Abiertas: SIM-U5 (broker local) y SIM-U8 (destino de los videos pregrabados, sección 9).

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

Prototipo (imágenes generadas por el código, sin retoque):

![Prototipo: vista de día](img/prototipo_dia.png)

![Prototipo: cámara superior con zoom y polvo](img/prototipo_polvo_zoom.png)

## 3. Modelo del mundo

El mundo es datos y reglas. No depende del render.

| Elemento | Contenido |
| --- | --- |
| Coordenadas | Metros. X al este, Y al norte, Z arriba. Igual que el generador actual. |
| Terreno | Cuadrícula de baldosas de 4 m, caminos, bermas y acopios. |
| Zonas | Polígonos en el suelo: exclusión, tránsito y zona sin celular. |
| Actores | Personas (casco, chaleco y celular como estados) y vehículos (camión, excavadora y camioneta). |
| Objetos | Conos, contenedores, torres de iluminación y letreros. |
| Cámaras | Posición, altura, paneo, inclinación, campo visual y límites de movimiento. |
| Ambiente | Día, atardecer, noche y polvo (visibilidad en metros). |

Reglas del modelo:

- El mundo avanza en pasos fijos de 1/15 s. El reloj y la semilla se inyectan.
- La misma semilla y el mismo escenario producen los mismos cuadros y los mismos eventos. Un test lo comprueba con la suma de un cuadro.
- Las personas son cajas sin rasgos. No tienen nombre ni identificador estable entre escenarios (PR-1, PR-6).
- Un actor sigue una ruta de puntos, o recibe una acción: "quita el casco", "entra a la zona" o "usa el celular".

## 4. Renderizador

Técnica: rasterizador por software con búfer de profundidad (z-buffer).

1. Cada objeto es un conjunto de cajas. Cada caja tiene 6 caras planas.
2. El renderizador descarta las caras que no miran a la cámara y recorta las que cruzan el plano cercano.
3. Proyecta cada cara con la posición, el paneo, la inclinación y el campo visual de la cámara.
4. Pinta cada cara con un color plano: color base, luz del sol y niebla según la distancia.
5. Escribe 3 búferes por cámara: color, profundidad e **identificador del actor en cada píxel**.

| Dibuja | No dibuja |
| --- | --- |
| Cajas y planos con color plano | Texturas |
| Luz direccional y luz ambiente | Sombras proyectadas (solo una mancha bajo cada actor) |
| Niebla por distancia (polvo) y tinte de noche | Suavizado de bordes |
| Texto de cámara, hora y "SIMULADO" sobre la imagen | Rasgos de personas |

El búfer de identificadores es la razón principal para un renderizador propio. Entrega, sin costo extra, el recuadro exacto de cada actor y cuántos píxeles suyos ve la cámara.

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
| Fallas (fases posteriores) | Cámara caída, corte de enlace y otras. |

Una vista 3D libre dentro de la consola es posible con el mismo renderizador en el navegador. No está probada. Se evalúa después del primer hito.

## 9. Videos pregrabados (`infra/ola1-media`)

Respuesta corta: **el simulador no los necesita.** El video en vivo, las miniaturas y los clips salen del mundo 3D.

Hoy todavía los usa el modo `mock` de la aplicación: evidencia de P2, snapshot y video de P5, `media.spec.ts` y el smoke test.

Dato: el pull request de la rama `feat/ola1-videos-sinteticos` no está fusionado. `main` no tiene los 78 MB de videos.

| Opción | Efecto |
| --- | --- |
| A. No fusionar el pull request de los videos. Cuando el mundo genere evidencia, el modo `mock` usa clips generados por el mundo. | `main` nunca recibe los 78 MB. Hasta ese momento, `main` muestra imágenes de reemplazo y la rama conserva los videos. |
| B. Fusionar ahora y borrar los videos después. | Los 78 MB quedan en el historial de `main` para siempre. |
| C. Conservar los videos de forma permanente. | Sirven como material de presentación con más detalle visual. El repositorio pesa más. |

Recomendación: opción A. Decide el usuario (SIM-U8).

## 10. Pasos de desarrollo del mundo (Fase 1)

| Paso | Entrega | Verificación |
| --- | --- | --- |
| M1. Mundo y renderizador | Paquete `apps/simulator` con el modelo, el renderizador y un comando que escribe un cuadro o un MP4 | Tests de proyección, de recorte, de determinismo y de recuadros. Lint y typecheck. |
| M2. Cámaras en vivo | 4 cámaras del punto P-01 por RTSP, con MediaMTX, en el perfil `sim` de Compose | `ffprobe` lee cada ruta. Medición de CPU dentro de Docker. |
| M3. Consola | Mapa, vista de cámaras, PTZ, acciones, ambiente y escenarios | Revisión en Chrome. La marca "Datos simulados" está visible. |
| M4. Hallazgos y evidencia | Detector simulado, libro de verdad-terreno, clip y miniatura | Test: un actor tapado no genera hallazgo. El evento sale en el segundo esperado. |

**Hito 1:** el presentador pone una cámara en el mapa, quita el casco a un trabajador y ve el hallazgo con su evidencia en la consola. El video llega por RTSP.

Después del Hito 1, el plan sigue con el contrato, el borde simulado y la ingesta en la Torre de Control (`03_plan_desarrollo.md`).

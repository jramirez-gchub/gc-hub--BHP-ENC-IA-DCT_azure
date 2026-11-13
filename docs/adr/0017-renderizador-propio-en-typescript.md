# 0017. Renderizador propio en TypeScript

- Estado: Aceptada
- Fecha: 2026-11-12

## Contexto

El simulador (ADR 0016) dibuja el frente de trabajo y entrega video de 4 cámaras por punto. El criterio de la prueba S3 es: 4 cámaras a 1280 × 720 y 15 fps en tiempo real, con menos de 2 núcleos.

El usuario pidió la opción más óptima (SIM-U2) y un rasterizador por software sin dependencias (SIM-U3). La medición decide el lenguaje y la técnica.

## Medición

Prueba del 2026-11-12 en el equipo de desarrollo: 20 núcleos, sin GPU dedicada, Node 22.20.0, ffmpeg 6.1.1. Escena: 4.830 caras, 12 personas, 3 vehículos, a 1280 × 720.

| Opción | Tiempo por cuadro | 4 cámaras a 15 fps en tiempo real |
| --- | --- | --- |
| Rasterizador propio en TypeScript (prototipo, sin dependencias) | 5,2 ms: 4,1 ms de dibujo, 0,7 ms de verdad-terreno y 0,5 ms de escena | Sí. Node usa 41 % de 1 núcleo. Cada ffmpeg (x264 `ultrafast`) usa cerca de 13 %. Total: cerca de 0,95 núcleos. |
| El mismo prototipo a 640 × 360 | — | Sí. Total: cerca de 0,32 núcleos. |
| Motor Python (`generador/engine.py`, numpy + PIL) | 160 ms con cámara fija; 167 ms con PTZ | No. Un proceso entrega 6 cuadros por segundo como máximo. 15 fps exigen cerca de 2,4 núcleos por cámara. |

Límites de la medición:

- El motor Python dibuja más detalle: texturas, sombras y grano. La comparación no es entre imágenes iguales.
- No se midieron Three.js con headless-gl, Skia ni raylib.
- El contenedor usará Node 24. La medición es de Node 22.20.0, fuera de Docker.
- En la prueba, x264 `ultrafast` generó entre 0,9 y 2,1 Mbit/s por cámara. El control de tasa queda por ajustar.
- 1 de 150 ciclos empezó tarde en la prueba de 4 cámaras.

## Decisión

1. El renderizador es un rasterizador por software con búfer de profundidad (z-buffer). Está escrito en TypeScript y no tiene dependencias de render.
2. Las únicas piezas externas son `ffmpeg` (codifica H.264) y MediaMTX (publica RTSP).
3. Cada cámara escribe 3 búferes: color, profundidad e identificador del actor en cada píxel.
4. El renderizador no usa GPU, OpenGL, Xvfb, Mesa ni un navegador.
5. La regla de `apps/simulator/AGENTS.md` fija el límite: no se agregan dependencias de render, de GPU ni nativas sin un ADR.

## Por qué importa el búfer de identificadores

- Entrega, sin costo extra, el recuadro exacto de cada actor.
- Entrega cuántos píxeles de cada actor ve la cámara.
- El detector simulado usa ese conteo para la visibilidad. Un actor tapado por un vehículo no genera un hallazgo en esa cámara.

## Alternativas no medidas

- **Three.js con headless-gl.** Agrega binarios nativos.
- **Skia.** Agrega binarios nativos.
- **raylib.** Agrega binarios nativos.

La opción sin dependencias cumple el criterio (menos de 2 núcleos) con margen. Por eso no se midieron las otras.

## Consecuencias

- El proyecto mantiene código propio de unas 400 líneas.
- El renderizador reproduce la geometría, no la óptica. No dibuja texturas, sombras proyectadas (solo una mancha bajo cada actor), suavizado de bordes ni rasgos de personas.
- PRECAUCIÓN: no uses las imágenes del simulador para decidir la cámara, el lente ni la distancia de detección.
- Un test comprueba el determinismo: la misma semilla y el mismo escenario dan el mismo cuadro.
- Cambiar de técnica de render exige un ADR nuevo.

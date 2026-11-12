# AGENTS.md — apps/simulator

Estas reglas agregan detalle a `../../AGENTS.md`. Las reglas de la raíz también aplican.

## 1. Alcance

- Este paquete es solo para desarrollo y demostración. Simula el frente de trabajo, las cámaras PTZ y el borde.
- El paquete nunca entra en una imagen de producción. No lo agregues al `Dockerfile` de `apps/web`.
- El diseño está en `docs/simulador/04_mundo_3d.md`.

## 2. Estructura

| Carpeta | Contenido |
| --- | --- |
| `src/world/` | Modelo del mundo: actores, zonas, cámaras, PTZ, línea de tiempo y reloj simulado. |
| `src/render/` | Rasterizador por software, búfer de identificadores, OSD y codificador PNG. |
| `src/scenario/` | Esquema Zod del escenario y carga del archivo. |
| `src/testing/` | Utilidades de los tests. Solo los archivos `*.spec.ts` las importan. |
| `scenarios/` | Escenarios JSON. Ejemplo: `p01-turno-normal.json`. |
| `src/index.ts` | API pública. Los otros pasos (video, consola, detector) importan solo desde aquí. |

## 3. Reglas

1. No escribas secretos en el código, en los escenarios ni en los tests.
2. No agregues videos ni imágenes reales. El mundo genera todas las imágenes.
3. Una persona es un conjunto de cajas sin rasgos. No tiene nombre ni identificador estable.
4. El identificador de un actor es un número válido solo dentro de una ejecución de un escenario.
5. Valida cada escenario con el esquema de `src/scenario/schema.ts`. Usa `z.strictObject` y límites de tamaño.
6. No uses `eval`, `new Function` ni `any`. ESLint los rechaza.
7. No agregues dependencias de render, de GPU ni nativas sin un ADR. Hoy la única dependencia es `zod`.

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

Opciones de `frame`: `--scenario`, `--camera`, `--t`, `--seed`, `--width`, `--height`, `--look`, `--visibility`, `--pan`, `--tilt`, `--hfov`, `--no-osd` y `--out`.

- Sin `--out`, el comando escribe en el directorio temporal del sistema. No escribas cuadros dentro del repositorio.
- Para un valor negativo, usa `=`. Ejemplo: `--pan=-20`.
- Presupuesto: 8 ms o menos por cuadro a 1280 × 720 (paso del mundo, dibujo y verdad-terreno).

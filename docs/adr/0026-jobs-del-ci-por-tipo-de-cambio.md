# 0026. Jobs del CI según el tipo de cambio y escaneo diario de contenedores

- Estado: Aceptada
- Fecha: 2026-11-26

## Contexto

El workflow `ci` ejecutaba sus 3 jobs (`web`, `web-db` y `packages`) en todo pull request. Un pull request de documentación ejecutaba los tests de la aplicación, de la base de datos y del simulador.

El workflow `containers` no tenía ejecución programada. El 26-nov-2026 el escaneo de la imagen falló dentro de un pull request por avisos nuevos de la imagen base (ADR 0004). El código del pull request no era la causa.

La protección de `main` no exige ningún check hoy.

## Decisión

1. El workflow `ci` tiene un job inicial, `changes`. En un pull request, ese job lee la lista de archivos cambiados y decide qué jobs corren.
2. Las reglas están en `.github/scripts/ci-changes.sh`:

   | Archivos cambiados | `web` | `web-db` | `packages` |
   | --- | --- | --- | --- |
   | `packages/**`, `fixtures/**` | sí | sí | sí |
   | `apps/web/**` | sí | sí | no |
   | `apps/simulator/**` | no | no | sí |
   | `infra/**` | no | sí | sí |
   | `Makefile`, `scripts/**` | no | sí | no |
   | `docs/**`, `.claude/**` | no | no | no |
   | Archivos `.md` de la raíz del repositorio | no | no | no |
   | Cualquier otro archivo | sí | sí | sí |

   La primera regla que coincide decide. Un archivo `.md` dentro de una carpeta sigue la regla de esa carpeta: `apps/web/AGENTS.md` activa los jobs de `web`.

3. Un archivo que ninguna regla conoce activa todos los jobs. Agrega una regla nueva solo para una ruta que ningún job lee.
4. Un push a `main` ejecuta todos los jobs, sin leer la lista de archivos.
5. El job `changes` ejecuta primero los tests de las reglas (`.github/scripts/ci-changes.test.sh`). Si `changes` falla, los otros jobs no corren y el workflow queda en rojo.
6. Las rutas de los archivos son datos no confiables. El script las lee de git y solo las compara con patrones fijos. Ninguna ruta entra en una línea de comandos ni en una expresión `${{ }}`.
7. El script no usa una action de terceros. Usa `git diff --no-renames` sobre el commit de merge del pull request. Sin `--no-renames`, git informa solo la ruta nueva de un archivo movido: mover un archivo de `apps/web` a `docs` no activaría los jobs de `web`.
8. Los workflows `secrets`, `sast` y `dependencies` no cambian: corren en todo pull request.
9. El workflow `containers` corre también 1 vez al día sobre `main`. Así un aviso nuevo de la imagen base aparece fuera de los pull requests. Su filtro de rutas incluye ahora su propio archivo.

Motivo de cada regla:

- `packages/edge-contract` es dependencia de `web` y del simulador.
- Los tests de `web` y del simulador leen la semilla congelada de `fixtures/seed`.
- `make test-db` usa los archivos de `infra/`, el `Makefile` y `scripts/generate-dev-env.mjs`.
- Un test del simulador lee `infra/sim/mosquitto.acl`.

## Consecuencias

- Un pull request de solo documentación ejecuta `changes`, `secrets`, `sast` y `dependencies`. No ejecuta tests ni construye imágenes.
- Un job omitido aparece como "skipped". Si la protección de `main` exige un check en el futuro, GitHub cuenta un job omitido como aprobado.
- PRECAUCIÓN: si un job empieza a leer una ruta nueva (por ejemplo un test de `web` que lee `infra/`), actualiza las reglas y sus tests en el mismo cambio. Sin ese cambio, el job no corre cuando la ruta cambia. El push a `main` lo ejecuta de todos modos.
- El job `changes` ejecuta el script y los tests del propio pull request. El autor de un pull request puede cambiar el script para que ningún job corra. El control es la revisión de una persona: el cambio queda a la vista en `.github/`. El riesgo es el mismo que el de cambiar un workflow.
- El escaneo diario consume cerca de 6 min de runner al día.

## Pendiente

- Dividir el job `packages` en 2 jobs (simulador y contrato), si el tiempo del job crece.
- Avisar a una persona cuando el escaneo diario falla. Hoy el fallo solo aparece en la pestaña Actions.

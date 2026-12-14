# Pruebas de navegador (Playwright)

Pruebas de las pantallas de la Torre de Control HSS contra el stack de desarrollo. Decisión: ADR 0031.

## Ejecutar

1. Levanta el stack: `make up E2E=1 OBSERVATION_PERIOD=60 HEARTBEAT=15`.
2. Ejecuta las pruebas:

| Comando | Qué ejecuta |
| --- | --- |
| `make e2e` | Todas las pruebas |
| `make e2e AREAS=p2,p5` | Solo las pruebas con los tags `@p2` y `@p5` |
| `make e2e-changed` | Solo las áreas de los archivos cambiados contra `origin/main` |
| `./scripts/e2e.sh p2 -- --reporter=line` | Igual que `AREAS=p2`, con opciones extra de `playwright test` |

PRECAUCIÓN: las pruebas esperan solo los 10 puntos del mundo simulado. `make edge` crea el punto `P-11` en la base de desarrollo, y 6 pruebas de P3, P4 y P9 fallan por el conteo. Si usaste `make edge` (también con `CAMERA_LAB_DIR`) o `make edge-e2e`, ejecuta `make reset` antes de las pruebas.

## Cuándo ejecutarlas

El CI no ejecuta estas pruebas en un pull request ni en un push a `main` (ADR 0031, actualización del 11-dic-2026).

- Ejecuta `make e2e-changed` antes del commit. El comando elige las áreas con `impact-map.json`.
- Si ningún área cambia, el comando no ejecuta pruebas y no necesita el stack.
- El mapa decide, no el tipo de archivo: un cambio en el middleware, en la matriz de permisos o en `infra/` selecciona todas las áreas.
- Copia el resumen de la ejecución en la evidencia del pull request.
- A pedido en GitHub: Actions > e2e > Run workflow. `alcance = cambios` ejecuta las áreas que cambian contra `main` y `alcance = completo` ejecuta todas. En `main`, las 2 opciones ejecutan todas.
- Cada semana en GitHub: el workflow `e2e` ejecuta la suite completa sobre `main`, los lunes a las 07:37 UTC (04:37 en Chile con horario de verano). Ver ADR 0031, actualización del 14-dic-2026.
- El job `changes` del workflow `e2e` corre en cada pull request, sin el stack: valida este paquete (lint, tipos y checks) y muestra las áreas cambiadas.

Motivo, con medidas del 2026-12-11 en el runner de GitHub (2 CPU, suite completa):

| Ejecución | Duración del workflow | Resultado |
| --- | --- | --- |
| `e2e #8` (pull request #35) | 20 min 52 s | Correcta |
| `e2e #10` (pull request #36) | 33 min 44 s | Correcta |
| `e2e #11` (`main`, el mismo código que `e2e #10`) | 36 min 16 s | 8 fallidas y 15 correctas solo en el reintento, de 145 |

Las 23 fallas de `e2e #11` son esperas agotadas de 10 s en la primera carga de una página, en P1 a P7. La causa no está identificada.

ADVERTENCIA: el CI no levanta el stack en un pull request. Solo la ejecución semanal y la ejecución a pedido prueban el login OIDC y la sesión en un navegador. Ninguna prueba de navegador lee la cabecera CSP: solo `make smoke` la comprueba, y no corre en el CI.

### Si la ejecución semanal falla

PRECAUCIÓN: la suite falla de forma intermitente en el runner de GitHub. Una falla no siempre es una regresión.

1. Abre Actions > e2e y la ejecución fallida.
2. Descarga el artifact `playwright-report`. Queda 7 días.
3. Usa "Re-run failed jobs" 1 sola vez.
4. Si falla otra vez, ejecuta `make e2e` en tu equipo, sobre `main` actualizado.
5. Si la prueba falla también en tu equipo, es una regresión: corrígela en un pull request.

GitHub avisa la falla solo a la última persona que cambió el `cron` del workflow. Las otras personas deben revisar Actions > e2e.

- Duración medida en un equipo de 20 CPU (4 workers, stack en marcha): suite completa (144 pruebas) unos 2 min; `AREAS=p2` (29 pruebas) unos 25 s. `make up` tarda de 1 a 3 min.
- Con `CI=true` (ejecución a pedido o semanal en GitHub) la suite usa 1 worker, reintenta 1 vez cada prueba fallida y se detiene a las 15 pruebas fallidas. Motivo: el runner de GitHub de un repositorio privado tiene 2 CPU para el stack y los navegadores.
- Duración medida con el stack y el navegador limitados a 2 CPU (2026-12-11): 1 worker, unos 11 min y 4 s por prueba; 2 workers, unos 10 min y 8 s por prueba; 4 workers, 25 pruebas fallidas. El límite de cada `expect` es 10 s.
- El inicio de sesión previo a las pruebas (`global-setup.ts`) espera hasta 90 s la primera página: el servidor de desarrollo la compila en la primera visita.
- Falla intermitente conocida (medida el 2026-12-11 con 2 CPU): en cerca de 1 de cada 200 pruebas, el servidor de desarrollo (`nuxt dev`) no responde 1 petición `/api` del navegador. La prueba falla por tiempo de espera (`waitForResponse` o `expect`) y pasa en un reintento. Cualquier prueba puede fallar así: no cambies la prueba. La causa no está identificada; el servidor responde bien las peticiones directas (1487 de 1487). Esa frecuencia es la del equipo: en el runner de GitHub fallaron 23 de 145 pruebas (ver "Cuándo ejecutarlas").
- `E2E_WORKERS=<n>` cambia el número de workers en el equipo y en GitHub.
- Las pruebas corren en la imagen oficial de Playwright. El equipo necesita Docker y git, no Node.
- El reporte HTML queda en `e2e/playwright-report/`. Las trazas de las fallas quedan en `e2e/test-results/`.
- PRECAUCIÓN: las pruebas escriben en la base de desarrollo: decisiones, notas, incidentes, reportes a pedido, versiones de zonas de P-04, tipos de evento en borrador y entradas de auditoría. Esos datos quedan hasta `make reset`.
- La prueba de alcance de P9 inicia sesión 1 vez como `e2e-alcance` en el IdP de desarrollo, y la aplicación registra ese usuario. La prueba no cambia el alcance de las 4 personas.
- PRECAUCIÓN: sin `E2E=1`, el límite de `/api` es 300 peticiones por minuto y las pruebas reciben 429.

## Áreas

| Tag | Área |
| --- | --- |
| `@auth` | Login, logout, menú de usuario, páginas de error |
| `@global` | Barra superior: período, turno, puntos, refresco |
| `@roles` | Menú por rol, página 403, alcance por punto |
| `@live` | Hallazgos en vivo del mundo simulado |
| `@p1` a `@p9` | Una pantalla cada uno |

`impact-map.json` asocia rutas del repositorio con áreas. Si agregas un archivo de interfaz o un handler de la Torre de Control HSS, agrega su regla. Sin la regla, `checks/impact-map.spec.ts` falla.

## Reglas para escribir pruebas

1. Escribe 1 archivo por tema: `tests/<área>-<tema>.e2e.ts`. Ejemplo: `tests/p2-decisions.e2e.ts`.
2. Importa `test`, `expect` y `req` de `fixtures/test.ts`. No importes `test` de `@playwright/test`.
3. Pon el tag del área en el `describe` principal: `test.describe('P2 Alertas', { tag: '@p2' }, () => { … })`.
4. Elige la persona con `test.use({ persona: 'analyst' })`. Valores: `admin` (por defecto), `analyst`, `viewer`, `scoped` (alcance P-01 y P-02) y `null` (sin sesión).
5. Declara los requisitos que cubre la prueba con `{ annotation: req('PUB-08') }`. Usa solo IDs de `docs/requerimientos/ola1/matriz_trazabilidad.csv`.
6. Usa `getByTestId` o `getByRole`. Si un elemento no tiene un nombre estable, agrega un `data-testid` al componente.
7. No uses `page.waitForTimeout`. Espera una condición: `expect(...)`, `expect.poll(...)` o `page.waitForResponse(...)`.
8. Los datos vienen del mundo simulado en vivo. Revisa la estructura y los datos que crea la propia prueba, no los totales.
9. Si una prueba cambia datos, crea sus propios objetos con un texto único (`e2e-${Date.now()}`) y agrega el tag `@mutates`.
10. El feed en vivo (SSE) está bloqueado por defecto. Para probarlo, usa `test.use({ live: true })` en un `describe` con `test.describe.configure({ mode: 'serial' })`.
11. Para generar hallazgos nuevos de P-01, usa `runScenario('p01-e2e-rapido')` de `fixtures/sim.ts`. Los 3 hallazgos llegan en menos de 15 s.
12. No uses datos reales ni imágenes de personas reales en capturas o trazas.

## Selectores de los componentes

- `ToggleGroup` (período, capas): cada opción es un `button` con `aria-pressed`.
- `Select` de shadcn: abre con `getByRole('combobox', { name })` y elige con `getByRole('option', { name })`.
- `DropdownMenu`: las opciones son `menuitem`.
- Los diálogos son `dialog` (o `alertdialog` en una confirmación). Busca dentro del diálogo: `page.getByRole('dialog').getByRole('button', { name: 'Guardar' })`.
- Mientras la aplicación carga, la página muestra "Cargando la aplicación". Antes de leer una lista, espera su primer elemento: `await expect(rows.first()).toBeVisible()`.
- Un recurso fuera del alcance de la persona responde 404 en la API. La pantalla muestra un mensaje dentro de la página, no la página de error.

## Checks del paquete

`pnpm --filter @gchub/e2e test` ejecuta los checks sin el stack:

- `checks/impact-map.spec.ts`: cada archivo de interfaz y cada handler tiene su regla. Cada área tiene al menos 1 prueba de navegador.
- `checks/select-areas.spec.ts`: reglas de selección de áreas.
- `checks/versions.spec.ts`: la imagen de Playwright del `Makefile` y del workflow tiene la versión del paquete.
- `checks/requirements.spec.ts`: cada ID de `req()` existe en la matriz de trazabilidad.

## Cobertura de requisitos

`node e2e/scripts/coverage.ts` (Node 24) imprime una tabla: cada ID de interfaz de `docs/requerimientos/ola1/matriz_trazabilidad.csv` y las pruebas que lo declaran con `req()`.

- Un ID sin prueba muestra `—`.
- Muchos IDs sin prueba no se prueban en un navegador: la detección de la IA, las metas de los modelos, Power BI y el enlace del borde.

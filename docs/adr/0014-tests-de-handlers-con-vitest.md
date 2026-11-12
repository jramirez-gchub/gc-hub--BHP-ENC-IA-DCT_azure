# 0014. Tests de handlers con Vitest y h3

- Estado: Aceptada
- Fecha: 2026-11-11

## Contexto

`AGENTS.md` exige tests de 401, 403, 404 y caso correcto para cada endpoint. Hasta hoy, esos casos existían solo en `scripts/smoke-test.sh`, que necesita el stack completo en marcha (Nuxt, Valkey e IdP).

- Los tests de Vitest cubrían `shared/` y `server/utils/`, pero ningún handler.
- Los handlers usan funciones que Nitro entrega como auto-imports (`defineEventHandler`, `createError`, `getValidatedQuery`, `useRuntimeConfig`). Vitest no tiene esas funciones.
- Nitro convierte en ruta cada archivo de `server/api`. Un archivo `*.spec.ts` no puede estar en esa carpeta.

## Decisión

1. Los tests de handlers se ejecutan con Vitest, dentro del proceso de pruebas. No usan Nuxt, Valkey ni el IdP.
2. `apps/web/server/tests/harness.ts` carga los archivos reales de `server/api` y los monta en una app de `h3`. La ruta y el método salen del nombre del archivo, igual que en Nitro.
3. `apps/web/server/tests/setup.ts` define como globales las funciones de `h3` y un `useRuntimeConfig` de prueba.
4. El arnés entrega la sesión en `event.context.auth`, igual que `server/middleware/01.auth.ts`. Calcula los permisos con la matriz real (`permissionsFor`).
5. Cada layer tiene una tabla de casos con una fila por handler (`layers/ola1/server/tests/handlers.cases.ts`). El spec genera los tests desde la tabla.
6. El spec falla si un handler no tiene fila, o si la fila no coincide con el código del handler: permiso, validación, auditoría y alcance por punto.
7. Los tests están en carpetas `server/tests/`. Nitro no lee esas carpetas.
8. Los tests usan la copia de `h3` de Nitro, con un alias en `vitest.config.ts`. `apps/web` no tiene una dependencia propia de `h3`.
9. El smoke test se mantiene como prueba de extremo a extremo: login OIDC, cookies, cabeceras, revocación de sesión y rate limit.
10. `server/tests/structure.spec.ts` fija la lista de rutas fuera de `/api`, de middlewares y de plugins. Un archivo nuevo en esas carpetas hace fallar el test hasta que alguien lo revisa.
11. ESLint prohíbe importar una carpeta `tests/` desde código que no es de pruebas (`no-restricted-imports`).

## Alternativas descartadas

- **`@nuxt/test-utils` con servidor real.** Levanta Nuxt completo en cada ejecución y necesita una sesión real (Valkey e IdP). Es una dependencia nueva y grande.
- **Solo el smoke test.** No se ejecuta con `pnpm test`, no señala el handler que falla y no detecta un handler nuevo sin pruebas.
- **Tests de las funciones de `server/utils` solamente.** No prueban la primera línea del handler: el permiso, la validación y el alcance.
- **`h3` como `devDependency` fijada.** pnpm prefiere la versión de una dependencia directa. Una versión fija en `apps/web` retendría los parches de `h3` del servidor de producción.

## Consecuencias

- `pnpm test` cubre los 50 handlers de la Ola 1, `/api/me`, `/api/health` y los middlewares de sesión y de origen. Tarda cerca de 1 s.
- Un handler nuevo necesita una fila en la tabla de casos. Sin la fila, `pnpm test` y el CI fallan.
- Si Nitro cambia su versión de `h3`, los tests usan la versión nueva sin otro cambio. `harness.spec.ts` comprueba el alias.
- El arnés es un atajo de sesión. Solo los archivos `*.spec.ts` lo importan, y ningún archivo de `server/api`, `server/middleware`, `server/routes` o `server/utils` lo puede importar.
- Los tests no prueban el login OIDC, las cookies ni el rate limit. El smoke test cubre esos flujos.
- `resetOla1State()` reinicia el estado en memoria entre tests. Está en `layers/ola1/server/tests/state.ts`, no en `server/utils`: Nitro entrega como auto-import todo lo que exporta `server/utils`.
- El CI no ejecuta el smoke test. Un error en el registro de los middlewares en Nitro se detecta solo con `make smoke`.

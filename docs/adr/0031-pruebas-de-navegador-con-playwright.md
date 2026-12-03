# 0031. Pruebas de navegador con Playwright, selección por cambios y límite de la API en desarrollo

- Estado: Aceptada
- Fecha: 2026-12-03

## Contexto

Las pruebas de extremo a extremo eran scripts de bash y curl (`smoke`, `db-e2e` y `sim-e2e`). Esos scripts prueban la API, no las pantallas. Ningún test abría un navegador, y el CI no levantaba el stack completo.

Las 9 pantallas de la Torre de Control HSS tienen unas 160 acciones de interfaz y 4 personas de prueba en el IdP de desarrollo.

El usuario pidió (3-dic-2026):

- Pruebas de navegador de todos los casos de uso.
- La suite completa solo a pedido.
- En el CI, por defecto, solo las pruebas de las áreas cambiadas.

El rate limit de la API es de 300 peticiones por minuto y por IP (`server/middleware/00.rate-limit.ts`). Todos los workers de Playwright usan la IP 127.0.0.1, y cada carga de una pantalla hace unas 8 peticiones. Con 300 por minuto, la suite completa queda limitada por el rate limit y no por las pruebas.

## Decisión

1. Las pruebas de navegador están en el paquete `e2e/` (`@gchub/e2e`) del workspace, con `@playwright/test` en versión exacta.
   - La imagen de `web` no lleva Playwright.
   - Las pruebas corren en la imagen oficial `mcr.microsoft.com/playwright`, fijada por tag y digest, igual en el `Makefile` y en el workflow. Un test (`e2e/checks/versions.spec.ts`) exige la misma versión en el paquete y en la imagen.
   - El equipo no necesita Node ni navegadores: `scripts/e2e.sh` usa Docker, igual que `make dev`.
   - Solo Chromium.
2. Cada prueba declara su área con un tag: `@auth`, `@global`, `@roles`, `@live` y `@p1` a `@p9`.
3. `e2e/impact-map.json` asocia rutas del repositorio con áreas.
   - La primera regla que coincide decide.
   - Una ruta que ninguna regla conoce selecciona todas las áreas.
   - Un archivo de la interfaz o un handler de la Torre de Control HSS sin regla propia hace fallar `e2e/checks/impact-map.spec.ts`.
4. `e2e/scripts/select-areas.ts` lee los archivos cambiados y entrega las áreas y la expresión `--grep` de Playwright. Node 24 ejecuta el archivo sin compilar.
5. El workflow `e2e`:
   - En un pull request y en un push a `main`, ejecuta solo las áreas de los archivos cambiados (diff `HEAD^1..HEAD`). Si ningún área cambia, omite el job de pruebas.
   - Ejecuta la suite completa solo con `workflow_dispatch` y `alcance: completo`.
   - Levanta un stack nuevo con `make up E2E=1 OBSERVATION_PERIOD=60 HEARTBEAT=15` y lo borra al final (`make reset`).
   - Si una prueba falla, sube el reporte y las trazas como artifact por 7 días. Los datos son simulados.
   - Las trazas guardan las cabeceras de las peticiones: la cookie de sesión de las personas y el token de la consola del simulador. Son credenciales efímeras: `make up` crea secretos aleatorios en el runner y `make reset` destruye el stack al final del job.
6. En el equipo: `make e2e` (todo), `make e2e AREAS=p2,p5` y `make e2e-changed` (diff contra `origin/main`).
7. El límite de `/api` es configurable con `runtimeConfig.rateLimit.api` (`NUXT_RATE_LIMIT_API`):
   - Valores aceptados: 300 a 5000. Un valor fuera del rango, o que no es un entero, usa 300. El límite solo puede subir.
   - Los límites de `/auth` (20) y de las rutas del borde (240) no son configurables.
   - Solo `infra/compose.dev.yaml` define la variable. `make up E2E=1` la pone en 3000. Producción no la define y usa 300.
8. Las sesiones de las personas se crean 1 vez por la interfaz y se reutilizan (`storageState` en `e2e/.auth/`, fuera de git). Una ejecución consume unas 12 peticiones de `/auth`, bajo el límite de 20.
9. El workflow `ci` no ejecuta jobs por cambios en `e2e/`. El workflow `e2e` valida el paquete (lint, tipos y checks).

## Consecuencias

- Un pull request que cambia 1 pantalla ejecuta solo las pruebas de esa pantalla. Igual levanta el stack completo, unos 8 a 10 min en un runner sin caché.
- Un pull request de documentación, de scripts o de tests unitarios omite el job de pruebas.
- ADVERTENCIA: con `E2E=1`, una sola IP puede hacer 3000 peticiones por minuto a `/api` en el stack de desarrollo. El stack de desarrollo escucha solo en 127.0.0.1. Producción no cambia.
- PRECAUCIÓN: las pruebas escriben en la base de desarrollo: decisiones, notas, incidentes y borradores de zonas. Esos datos quedan hasta `make reset`, igual que con `make db-e2e`.
- PRECAUCIÓN: un archivo nuevo de la interfaz necesita una regla en `e2e/impact-map.json`. Sin la regla, el check falla.
- El autor de un pull request puede cambiar el mapa o el selector para que no corra ninguna prueba. El control es la revisión de una persona, igual que en el ADR 0026.
- La suite completa no corre sola. Un cambio con efecto en otra pantalla, fuera del mapa, puede pasar sin pruebas hasta la siguiente ejecución completa.

## Pendiente

- Caché de capas de Docker en el CI, para bajar el tiempo de `make up`.
- Pruebas de video y WebRTC en el navegador (riesgo R-10 de `docs/simulador/01_bap.md`). Hoy las pruebas revisan el estado de los botones y la respuesta de la API.

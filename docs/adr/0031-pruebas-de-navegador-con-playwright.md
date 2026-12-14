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

## Actualización (11-dic-2026): el CI ejecuta las pruebas solo a pedido

El usuario pidió (11-dic-2026) desactivar las pruebas de navegador en el CI. Motivo: consumen muchos minutos de Actions, demoran cada fusión y no son confiables en el runner de 2 CPU.

Medidas del 11-dic-2026, con la suite completa:

- `e2e #8` (pull request #35): 20 min 52 s, correcta.
- `e2e #10` (pull request #36): 33 min 44 s, correcta.
- `e2e #11` (`main`, el mismo código): 36 min 16 s, con 8 pruebas fallidas y 15 correctas solo en el reintento, de 145.
- Las 23 fallas son esperas agotadas de 10 s en la primera carga de una página. La causa no está identificada.
- En un equipo con el stack limitado a 2 CPU, 4 ejecuciones completas pasaron en 10 a 12 min, con 0 a 2 pruebas correctas solo en el reintento.

Cambios a la decisión:

1. Reemplaza el punto 5: el job `e2e` del workflow corre solo con `workflow_dispatch`. `alcance: cambios` ejecuta las áreas que cambian contra `main` (diff desde `git merge-base origin/main HEAD`, igual que `make e2e-changed`) y `alcance: completo` ejecuta todas. En `main`, las 2 opciones ejecutan todas.
2. Un pull request y un push a `main` ejecutan solo el job `changes`: lint, tipos y checks del paquete `e2e/`, sin el stack. El punto 9 sigue vigente.
3. Regla nueva (`AGENTS.md` secciones 3 y 10): el autor ejecuta `make e2e-changed` en su equipo antes del commit. `e2e/impact-map.json` decide las áreas; si ningún área cambia, el comando no ejecuta pruebas. El resumen de la ejecución va en la evidencia del pull request.

Consecuencias:

- ADVERTENCIA: ninguna prueba de navegador corre sola. Una regresión de interfaz puede llegar a `main` si el autor no ejecuta las pruebas. El control es la casilla de la plantilla del pull request y la revisión de una persona.
- Las pruebas de navegador de roles y de alcance por punto tampoco corren solas. Los tests de Vitest de cada handler (401, 403 y 404) siguen en el workflow `ci`.
- ADVERTENCIA: el CI ya no levanta el stack. Ningún job prueba el login OIDC contra el IdP, la sesión ni la CSP en un navegador. Los tests de Vitest no ejecutan `server/routes/auth/login.get.ts` ni `callback.get.ts`, y `make smoke` no corre en el CI.
- Una regresión en el callback OIDC, en el mapeo de roles o en la CSP puede llegar a `main` con el CI en verde. `AGENTS.md` sección 3 exige `make smoke` si el cambio toca autenticación o permisos.
- Un pull request consume menos de 1 min de este workflow, en lugar de 21 a 36 min.
- Las 2 primeras consecuencias de la decisión original ya no aplican.

Condición para volver a ejecutarlas en cada pull request: la causa de las fallas en el runner está identificada y corregida, o las pruebas corren contra el build de producción y no contra `nuxt dev`.

Controles compensatorios posibles, sin decidir:

- Un test de Vitest del callback OIDC con un IdP simulado.
- Una ejecución programada de la suite completa sobre `main`. Decidida el 14-dic-2026: ver la actualización siguiente.

## Actualización (14-dic-2026): ejecución semanal en `main`

El equipo acordó (reunión del 14-dic-2026) ejecutar las pruebas de navegador 1 vez por semana. Motivo: tener un control automático sin gastar minutos de Actions en cada pull request.

Cambios a la decisión:

1. El workflow `e2e` tiene un disparador `schedule`: lunes a las 07:37 UTC (04:37 en Chile con horario de verano, 03:37 con horario de invierno).
2. La ejecución semanal corre la suite completa sobre `main`. Usa el mismo job `e2e` de la ejecución a pedido, con `CI=true`: 1 worker y 1 reintento por prueba.
3. La ejecución a pedido (`workflow_dispatch`) no cambia.
4. Un pull request y un push a `main` no cambian: ejecutan solo el job `changes`, sin el stack.
5. La regla de `AGENTS.md` (secciones 3 y 10) no cambia: el autor ejecuta `make e2e-changed` en su equipo antes del commit.

Consecuencias:

- Cada semana, 1 job del CI levanta el stack y prueba en un navegador el login OIDC, la sesión, los roles y el alcance por punto.
- ADVERTENCIA: ninguna prueba de navegador lee la cabecera CSP. El navegador aplica la CSP de desarrollo: la suite falla solo si la CSP bloquea una página. No detecta una CSP relajada, por ejemplo con `unsafe-inline`. Solo `make smoke` comprueba la cabecera, y no corre en el CI.
- El control actúa después de la fusión. Una regresión puede estar en `main` hasta 7 días.
- Costo: 21 a 36 min de runner por ejecución (medidas del 11-dic-2026), con un máximo de 45 min. Son unos 90 a 160 min al mes.
- PRECAUCIÓN: la suite falla de forma intermitente en el runner de 2 CPU. El 12-dic-2026, 2 de 3 ejecuciones limpias en `main` fallaron, en pruebas distintas. La ejecución semanal puede fallar sin una regresión real.
- Si la ejecución semanal falla, sigue los pasos de `e2e/README.md` ("Si la ejecución semanal falla").
- PRECAUCIÓN: GitHub avisa la falla de un workflow programado solo a la última persona que cambió el `cron`. Las otras personas deben revisar Actions > e2e.
- GitHub ejecuta un `schedule` solo con el archivo del workflow de `main`. En horas de carga alta, GitHub puede atrasar el inicio.

Sigue sin decidir:

- Un test de Vitest del callback OIDC con un IdP simulado.
- Una prueba del contenido de la CSP en el CI.
- La causa de las fallas intermitentes en el runner.

# AGENTS.md — apps/web (Nuxt)

Estas reglas agregan detalle a `../../AGENTS.md`. Las reglas de la raíz también aplican.

## 1. Responsabilidades de esta aplicación

- Interfaz de usuario (Torre de Control HSS de la Ola 1).
- BFF: login OIDC, sesión y tokens OAuth en Valkey.
- API de datos de negocio. Hoy en modo mock sobre `fixtures/ola1` (ADR 0011). Sin base de datos (ADR 0013).
- Modo `sim` (opcional, solo desarrollo): el modo mock más los datos en vivo de un borde simulado por MQTT 5 con mTLS (`docs/dashboards/ola1/04_contrato_api.md` §8).

## 2. Estructura

```text
apps/web/
├─ app/                    # Cliente transversal: layouts, middleware de UX, páginas base
│  └─ components/ui/       # Componentes generados por shadcn-nuxt. Cambios solo en PR propio.
├─ layers/<dominio>/       # Un dominio de negocio completo (páginas, componentes, API, esquemas)
│  ├─ app/pages/app/<dominio>/
│  ├─ app/components/
│  ├─ server/api/<dominio>/
│  ├─ server/utils/        # Fuente de datos del dominio (hoy: modo mock)
│  └─ shared/              # Esquemas Zod del dominio
├─ server/                 # Servidor transversal: auth, sesión, middleware, Valkey
└─ shared/                 # Código usado por cliente y servidor (permisos, tipos)
```

Reglas de estructura:

1. Un layer no importa código de otro layer. Mueve el código común a `app/`, `server/` o `shared/`.
2. Las páginas solo componen componentes. La lógica va en composables y en `server/`.
3. Los handlers usan la fuente de datos de su dominio (`server/utils`). No accedas a datos desde el handler.
4. Importa `requirePermission` y las utilidades de datos de forma explícita, aunque Nuxt tenga auto-imports.

## 3. Rutas de servidor

- Toda ruta en `server/api/**` exige sesión. El middleware `server/middleware/01.auth.ts` lo comprueba.
- Las rutas públicas están en la lista `PUBLIC_API_PATHS` de ese middleware. Agregar una ruta a esa lista necesita un ADR.
- Cada handler llama a `requirePermission(event, '<permiso>')` como primera instrucción.
- Excepción: `/api/me` y `/api/health` solo exigen sesión. Todo usuario con sesión los necesita, también un usuario sin permisos (página `/app`). No devuelven datos de negocio.
- Excepciones de máquina: no usan sesión ni verificación de origen. La lista está en `server/utils/machine-routes.ts`. Agregar una ruta ahí necesita un ADR.
  - La excepción existe solo con el modo `sim` activo. Con el modo apagado, la ruta exige sesión como toda ruta de `/api`.
  - La excepción compara el destino crudo de la petición, byte por byte. Usa `machineRequestOf(event)`. No decidas una excepción con `getRequestURL(event).pathname`: el router de Nitro no ve la ruta normalizada.
  - `PUT /api/edge/v1/evidence/:findingId/:kind` y `PUT /api/edge/v1/snapshots/:requestId`: primera instrucción `requireEdgeUploader(event)` (token bearer del borde).
  - `POST /api/edge/v1/relay/auth`: primera instrucción `requireRelayHook(event)` (credencial Basic del relé de medios, ADR 0019).
- Valida la entrada con Zod: `readValidatedBody(event, schema.parse)`, `getValidatedQuery`, `getValidatedRouterParams`.
- El middleware `server/middleware/00.body-limit.ts` es el primero. Responde `411` a un cuerpo con `Transfer-Encoding` y `413` a un `Content-Length` sobre el límite de la ruta (`server/utils/body-limit.ts`). Una ruta con un límite propio necesita una entrada en ese archivo y en `routeRules`.
- Un handler que lee un cuerpo grande o sin el `xssValidator` de nuxt-security cuenta los bytes mientras lee. No uses `readRawBody` sin límite.
- Los métodos que cambian datos (POST, PUT, PATCH, DELETE) pasan por la verificación de origen (`server/middleware/02.origin.ts`). No la saltes.
- Devuelve objetos con campos explícitos. No devuelvas filas completas.
- Usa `createError({ statusCode, statusMessage })` con mensajes genéricos. No incluyas detalles internos.

## 4. Renderizado y datos

- La zona `/app/**` tiene `ssr: false` (ver `routeRules` en `nuxt.config.ts`). No lo cambies sin un ADR.
- No uses componentes `.server.vue` ni `experimental.componentIslands`.
- No agregues `swr`, `isr` ni `cache` en `routeRules` de rutas con datos de usuario.
- Usa `useFetch` o `useAsyncData` para leer datos. Usa `$fetch` para mutaciones.
- No guardes tokens ni datos personales en `useState` ni en Pinia.

## 5. Configuración

- Secretos solo en `runtimeConfig` privado, con variables `NUXT_*`.
- `runtimeConfig.public` solo contiene datos públicos.
- `devtools` y `sourcemap` de servidor quedan desactivados en producción.

## 6. Interfaz de usuario

- Usa los componentes de `app/components/ui` (shadcn-nuxt). Para agregar uno: `pnpm --filter web ui:add <componente>`. El script mueve los archivos a `app/components/ui`.
- Usa Tailwind CSS 4 con los tokens del tema en `app/assets/css/main.css`. No uses colores fijos en los componentes.
- Los textos de la interfaz están en español.
- Oculta en la UI las acciones sin permiso (con `useCan()`). El servidor también lo comprueba.
- No uses `v-html`.

## 7. Base de datos

- Hoy no hay base de datos (ADR 0013). Probablemente será SQL Server. Un ADR nuevo define el motor y el ORM.
- No agregues un driver ni un ORM sin ese ADR.
- Cuando exista, aplica las reglas de la sección 5.4 de `../../AGENTS.md`.

## 8. Tests

- Tests unitarios con Vitest en archivos `*.spec.ts` junto al código.
- Cada handler nuevo tiene tests de 401, 403, 404 y caso correcto (ADR 0014).
- No pongas un archivo `*.spec.ts` en `server/api`, `server/routes` ni `server/middleware`: Nitro lo convierte en ruta. Usa una carpeta `server/tests/`.

### 8.1 Tests de un handler

Los tests montan los handlers reales en una app de `h3`, sin Nuxt, sin Valkey y sin IdP.

| Archivo | Contenido |
| --- | --- |
| `server/tests/harness.ts` | Carga los handlers de una carpeta `server/api`, crea la sesión de prueba y envía peticiones. |
| `server/tests/setup.ts` | Define los auto-imports de Nitro como globales para Vitest. |
| `layers/ola1/server/tests/handlers.cases.ts` | Tabla de casos: una fila por handler del layer `ola1`. |
| `layers/ola1/server/tests/handlers.spec.ts` | Genera los tests desde la tabla. Tiene también los casos especiales. |
| `layers/ola1/server/tests/state.ts` | Reinicia el estado en memoria del modo mock entre tests. |
| `server/tests/api.spec.ts`, `origin.spec.ts` | Tests de `/api/me`, `/api/health` y de los middlewares de sesión y de origen. |
| `server/tests/structure.spec.ts` | Lista fija de rutas fuera de `/api`, middlewares y plugins. |
| `server/tests/machine-routes.spec.ts` | La excepción de máquina es exacta y existe solo en modo `sim`. Envía el destino crudo por un socket real. |
| `server/tests/body-limit.spec.ts` | Límite del cuerpo: `411` y `413` antes de leer el cuerpo, con un socket real. |
| `layers/ola1/server/tests/edge-*.spec.ts` | Modo `sim`: ingesta con un broker simulado, subida de evidencia, video en vivo con un relé simulado, PTZ, snapshots y zonas. |

Para agregar un handler al layer `ola1`:

1. Crea el handler. Su primera instrucción es `requirePermission(event, '<permiso>')`.
2. Agrega una fila en `handlers.cases.ts` con estos campos:
   - `file` y `permission`.
   - `ok`: la petición correcta. Usa objetos de P-01 o P-02.
   - `scope`: `object`, `full`, `filtered` o `none`. El comentario del tipo `HandlerCase` explica cada valor.
   - `outOfScope`, si `scope` es `object`. Usa un objeto de P-03.
   - `invalid`, si el handler valida una entrada.
   - `audit`, si el handler llama a `audit()`.
3. Ejecuta `pnpm test`. El spec genera los tests de 401, 403, 404, 400, caso correcto y privacidad.
4. Si el handler tiene una regla propia (por ejemplo un 409), agrega un test en "more cases" de `handlers.spec.ts`.

Un handler de máquina (lo llama un dispositivo, no un navegador) va en `MACHINE_HANDLER_CASES` de `handlers.cases.ts`, con su propio spec. Su primera instrucción es la función de autenticación de la fila.

Reglas:

- El test de cobertura falla si un handler no tiene fila, o si la fila no coincide con el código del handler.
- No uses `scope: 'none'` para evitar un test. Ese valor es solo para respuestas sin datos de un punto.
- Solo los archivos `*.spec.ts` y los archivos de una carpeta `tests/` importan `server/tests/harness.ts`. Es un atajo de sesión y no puede llegar al build. ESLint lo comprueba.
- No pongas funciones de prueba en `server/utils`: Nitro las entrega como auto-import a todos los handlers.
- Si agregas una ruta en `server/routes`, un middleware o un plugin, actualiza `server/tests/structure.spec.ts` y agrega sus tests. El middleware de sesión protege solo `/api`.
- Para un layer nuevo, copia `handlers.cases.ts` y `handlers.spec.ts` a `layers/<dominio>/server/tests/`.
- El smoke test (`make smoke`) prueba el stack completo: OIDC, cookies, cabeceras y rate limit. No reemplaza estos tests.

## 9. Layer `ola1` (dashboards HSS)

- Plan y contrato: `docs/dashboards/ola1/`. Lee `01_principios.md` antes de cambiar una pantalla.
- Modos de datos:
  - `mock`: `NUXT_OLA1_MOCK=true`. Sin esta variable, los handlers responden 503. No hay fuente de datos real todavía (ADR 0011).
  - `sim`: `NUXT_OLA1_MOCK=true` y `NUXT_OLA1_EDGE_ENABLED=true`. Ingesta del borde simulado en `server/edge/` y plugin `server/plugins/ola1-edge.ts`. El modo `sim` nunca funciona en producción: el servidor no inicia con `NUXT_OLA1_EDGE_ENABLED=true` y `NODE_ENV=production`. Ninguna variable cambia esta regla.
  - La carpeta de evidencia tiene una cuota total (`NUXT_OLA1_EDGE_EVIDENCE_QUOTA_BYTES`, 10 GB por defecto). Una subida sobre la cuota responde `507`. Al iniciar, la ingesta borra los `.part` y los archivos sin hallazgo en memoria.
- `server/edge/` no es una carpeta de auto-imports de Nitro. Importa sus funciones de forma explícita. La lógica de mapeo es pura (`map.ts`) y tiene tests.
- Nunca agregues campos por persona (`personId`, `faceId`, nombre de trabajador). El test de privacidad de `ola1-views.spec.ts` falla si aparecen.
- Cada lectura y escritura filtra por el alcance por punto del usuario. Un recurso fuera de alcance responde 404.
- Las vistas de evidencia, exportaciones, descargas, PTZ, sesiones en vivo y cambios de configuración escriben auditoría con `audit()`.
- Cada pantalla tiene su archivo de tipos y esquemas en `shared/` (`ola1-spatial.ts`, `ola1-compliance.ts`, `ola1-kpis.ts`, `ola1-reports.ts`, `ola1-config.ts`) y su archivo de datos en `server/utils/`.
- Un gráfico nuevo es un componente SVG propio con una tabla `sr-only` equivalente. No agregues una librería de gráficos sin un ADR.
- Un estado usa siempre texto más color, o forma más color (`Ola1StatusMark`, `Ola1StatusBadge`). Nunca solo color.
- Los destinatarios y los escalamientos son listas cerradas de perfiles. No aceptes texto libre que pueda llevar el nombre de una persona.
- Las zonas tienen borrador y versión publicada. Las otras pantallas leen `publishedZones()`, nunca el borrador.
- La fuente de datos y el estado en memoria están en `server/utils/ola1-mock.ts`. El estado se pierde al reiniciar Nuxt.
- Usa `mockNow()` como hora actual. El reloj del modo mock empieza en el "ahora" de los datos simulados (`2027-02-11T17:36:00Z`) y avanza desde ahí. No uses `Date.now()` para filtrar datos.
- En modo `mock`, `ds.now` queda fijo. En modo `sim`, `ds.now` es `mockNow()` y la ingesta convierte las horas reales con `datasetTime()` (§8.3 del contrato).
- Los ajustes globales y los agregados de todos los puntos (KPI, reportes, reglas, usuarios, auditoría) exigen alcance total. Usa `requireFullScope()` o `hasFullScope()`.
- Las diferencias entre el código y el plan están en `docs/dashboards/ola1/04_contrato_api.md` §6, §7 y §8. Registra ahí cada diferencia nueva.
- Los datos simulados salen de `scripts/ola1-fixtures/generate.mjs`. No edites los JSON de `fixtures/ola1` a mano.


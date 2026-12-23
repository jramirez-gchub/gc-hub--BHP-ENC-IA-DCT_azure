# AGENTS.md — apps/web (Nuxt)

Estas reglas agregan detalle a `../../AGENTS.md`. Las reglas de la raíz también aplican.

## 1. Responsabilidades de esta aplicación

- Interfaz de usuario (Torre de Control HSS).
- BFF: login OIDC, sesión y tokens OAuth en Valkey.
- API de datos de negocio, calculada desde un almacén en memoria que es el modelo de lectura (ADR 0020). SQL Server es el registro durable de ese estado (ADR 0025).
- Fuentes de datos (solo desarrollo): la semilla de historial del simulador (se importa 1 vez a SQL Server) y la ingesta en vivo de los bordes simulados por MQTT 5 con mTLS (`docs/dashboards/tower/04_contrato_api.md` §5 y §8).

## 2. Estructura

```text
apps/web/
├─ app/                    # Cliente transversal: layouts, middleware de UX, páginas base
│  └─ components/ui/       # Componentes generados por shadcn-nuxt. Cambios solo en PR propio.
├─ layers/<dominio>/       # Un dominio de negocio completo (páginas, componentes, API, esquemas)
│  ├─ app/pages/app/<dominio>/
│  ├─ app/components/
│  ├─ server/api/<dominio>/
│  ├─ server/store/        # Almacén del dominio (tower): semilla, límites, reloj. Sin auto-imports
│  ├─ server/persistence/  # Puerto de persistencia y su implementación SQL (`sql/`): escritura, carga, diario de cambios
│  ├─ server/utils/        # Vistas calculadas y acceso a datos del dominio
│  └─ shared/              # Esquemas Zod del dominio
├─ server/                 # Servidor transversal: auth, sesión, middleware, Valkey, base de datos
│  └─ database/            # SQL Server: conexión, esquema de tipos, migraciones (`migrations/`), versión del esquema, salud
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
- Todo handler valida su query. Un handler sin parámetros usa `getValidatedQuery(event, noQuerySchema.parse)` (`shared/http/query.ts`). Un test de `handlers.spec.ts` lo comprueba.
- El cuerpo de error JSON sale de `server/error-handler.ts`: estado, mensaje genérico y `correlationId` (ADR 0023). No agregues `stack`, rutas ni mensajes internos.
- No llames a `getUserSession` sin comprobar antes `hasSessionCookie(event)`: la lectura crea una sesión y una cookie para una petición anónima (ADR 0023).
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

### 6.1 Marca

- Fuente: Jost, autoalojada con `@fontsource-variable/jost` (la CSP solo permite `font-src 'self'`). Se enlaza como `--font-sans` en `main.css`.
- El azul de marca (`primary`, `ring`) es para acción y navegación. El gris pizarra es para estructura.
- Los colores `status-*` son solo para estado de seguridad. No los uses como adorno. El color nunca es la única señal: deja el texto.
- `--brand-live` es solo para indicadores de dato en vivo.
- El logo es `app/components/AppLogo.vue` (variantes `lockup` y `mark`). Toma sus colores de `--logo-arc`, `--logo-disc` y `--logo-word`. El favicon es `public/favicon.svg`.
- Un fondo de estado con texto de estado: en el tema claro usa `bg-card`, en el oscuro un tinte (`dark:bg-status-*/10`). Así el texto llega a 4.5:1.
- Los números de tablas y de tarjetas KPI usan cifras tabulares (`tabular-nums`). Jost tiene la característica `tnum`.

## 7. Base de datos

- El motor es SQL Server y el acceso es Kysely 0.29.9 con `tedious` 20.3.10 y `tarn` 3.1.2 (ADR 0025). Aplica las reglas de la sección 5.4 de `../../AGENTS.md`.
- No agregues otro driver ni otro ORM sin un ADR nuevo.
- Obtén la conexión con `db()` (`server/utils/db.ts`). Los handlers no consultan la base de datos de forma directa: usan el puerto de persistencia del layer (`layers/<dominio>/server/persistence/`).
- La conexión usa las variables `NUXT_DATABASE_*` del `runtimeConfig` privado y el login `gchub_app` (sin DDL). El login `gchub_owner` es solo de las migraciones.
- Cada cambio de esquema es 1 archivo nuevo en `server/database/migrations/`, con el nombre `NNNN_descripcion.ts`. Regístralo en `index.ts` de esa carpeta.
- No edites una migración ya aplicada. Crea una migración nueva.
- Las migraciones solo corren en el contenedor `db-migrate` (`make db-migrate`). La aplicación nunca migra: al iniciar, compara la versión del esquema con la última migración que conoce.
- Una migración usa identificadores fijos. Fuera de las migraciones, ESLint prohíbe `sql.raw`, `sql.lit`, `sql.id`, `sql.ref`, `sql.table` y `db.dynamic`.
- Una tabla nueva se clasifica en la matriz de permisos del test de integración. Actualiza también `server/database/schema.ts`.

## 8. Tests

- Tests unitarios con Vitest en archivos `*.spec.ts` junto al código.
- Cada handler nuevo tiene tests de 401, 403, 404 y caso correcto (ADR 0014).
- No pongas un archivo `*.spec.ts` en `server/api`, `server/routes` ni `server/middleware`: Nitro lo convierte en ruta. Usa una carpeta `server/tests/`.

### 8.1 Tests de un handler

Los tests montan los handlers reales en una app de `h3`, sin Nuxt, sin Valkey, sin IdP y sin base de datos. Usan una persistencia nula (`nullPersistence`).

La suite de la base de datos está aparte: archivos `*.db.spec.ts` y `vitest.db.config.ts`. `pnpm test` no la ejecuta. Ejecútala con `make test-db` (SQL Server real, base `gchub_test`). Un cambio de esquema o de persistencia necesita sus tests ahí.

| Archivo | Contenido |
| --- | --- |
| `server/tests/harness.ts` | Carga los handlers de una carpeta `server/api`, crea la sesión de prueba y envía peticiones. |
| `server/tests/setup.ts` | Define los auto-imports de Nitro como globales para Vitest. |
| `layers/tower/server/tests/handlers.cases.ts` | Tabla de casos: una fila por handler del layer `tower`. |
| `layers/tower/server/tests/handlers.spec.ts` | Comprueba que la tabla coincide con el código de cada handler: 1 fila por handler, permiso, validación, auditoría y alcance. También comprueba que los 3 archivos `handlers-rows-*` cubren todas las filas. No monta la app. |
| `layers/tower/server/tests/handlers.shared.ts` | Hooks, ayudas de petición y los tests generados de una fila (`describeHandlerRows`). |
| `layers/tower/server/tests/handlers-rows-1/2/3.spec.ts` | Generan los tests desde la tabla: cada archivo toma 1 de cada 3 filas. Vitest ejecuta los archivos en paralelo. |
| `layers/tower/server/tests/handlers-more.spec.ts` | Casos especiales de un handler (por ejemplo un 409). |
| `layers/tower/server/tests/state.ts` | Crea un almacén nuevo con la semilla congelada `fixtures/seed` y limpia el estado de los usuarios entre tests. Fija el reloj en el "ahora" de la semilla. |
| `layers/tower/server/tests/seed-data.ts` | Búsquedas en la semilla congelada (por ejemplo "el hallazgo pendiente más nuevo de P-01"). Los tests no fijan UUID ni códigos. |
| `server/tests/api.spec.ts`, `origin.spec.ts` | Tests de `/api/me`, `/api/health` y de los middlewares de sesión y de origen. |
| `server/tests/structure.spec.ts` | Lista fija de rutas fuera de `/api`, middlewares y plugins. |
| `server/tests/machine-routes.spec.ts` | La excepción de máquina es exacta y existe solo con la ingesta en vivo activa. Envía el destino crudo por un socket real. |
| `server/tests/body-limit.spec.ts` | Límite del cuerpo: `411` y `413` antes de leer el cuerpo, con un socket real. |
| `layers/tower/server/tests/edge-*.spec.ts` | Ingesta en vivo con un broker simulado (inventario, observaciones, hallazgos, cortes), subida de evidencia, evidencia bajo demanda, video en vivo con un relé simulado, PTZ, snapshots y zonas. |
| `layers/tower/server/store/*.spec.ts`, `layers/tower/server/utils/*.spec.ts` | Almacén (límites, mezcla de observaciones), carga de la semilla, y cálculos de cada pantalla con invariantes y consistencia sobre la semilla congelada. |

Para agregar un handler al layer `tower`:

1. Crea el handler. Su primera instrucción es `requirePermission(event, '<permiso>')`.
2. Agrega una fila en `handlers.cases.ts` con estos campos:
   - `file` y `permission`.
   - `ok`: la petición correcta. Usa objetos de P-01 o P-02, tomados de la semilla con `seed-data.ts`.
   - `scope`: `object`, `full`, `filtered` o `none`. El comentario del tipo `HandlerCase` explica cada valor.
   - `outOfScope`, si `scope` es `object`. Usa un objeto de P-03.
   - `invalid`, si el handler valida una entrada.
   - `audit`, si el handler llama a `audit()`. Si el caso correcto no escribe esa acción (necesita un borde en vivo), agrega `auditInOk: false` y `auditNote` con el spec que la comprueba.
3. Ejecuta `pnpm test`. El spec genera los tests de 401, 403, 404, 400, caso correcto y privacidad.
4. Si el handler tiene una regla propia (por ejemplo un 409), agrega un test en `handlers-more.spec.ts`.

Un handler de máquina (lo llama un dispositivo, no un navegador) va en `MACHINE_HANDLER_CASES` de `handlers.cases.ts`, con su propio spec. Su primera instrucción es la función de autenticación de la fila.

Reglas:

- El test de cobertura falla si un handler no tiene fila, o si la fila no coincide con el código del handler.
- No uses `scope: 'none'` para evitar un test. Ese valor es solo para respuestas sin datos de un punto.
- Solo los archivos `*.spec.ts` y los archivos de una carpeta `tests/` importan `server/tests/harness.ts`. Es un atajo de sesión y no puede llegar al build. ESLint lo comprueba.
- No pongas funciones de prueba en `server/utils`: Nitro las entrega como auto-import a todos los handlers.
- Si agregas una ruta en `server/routes`, un middleware o un plugin, actualiza `server/tests/structure.spec.ts` y agrega sus tests. El middleware de sesión protege solo `/api`.
- Para un layer nuevo, copia `handlers.cases.ts`, `handlers.shared.ts` y los archivos `handlers*.spec.ts` a `layers/<dominio>/server/tests/`.
- El smoke test (`make smoke`) prueba el stack completo: OIDC, cookies, cabeceras y rate limit. No reemplaza estos tests.

## 9. Layer `tower` (dashboards HSS)

- Plan y contrato: `docs/dashboards/tower/`. Lee `01_principios.md` antes de cambiar una pantalla.
- Fuente de datos (ADR 0020, ADR 0025, `04_contrato_api.md` §5): un almacén en memoria (`server/store/store.ts`) con 3 clases de dato: lo que envían los bordes (semilla e ingesta en vivo), lo que crean los usuarios (`TowerState` en `server/utils/tower-data.ts`) y lo que calculan las vistas. Ningún handler lee archivos de ejemplo. Un test de `handlers.spec.ts` falla si el código del servidor menciona `fixtures/tower`, `fixturesDir` o `syntheticSource`.
  - Semilla: `NUXT_TOWER_SEED_DIR`. En desarrollo, la aplicación la importa a SQL Server 1 sola vez, en 1 transacción, y carga el almacén desde la base de datos (ADR 0025 §9 y §10). Los handlers de datos responden 503 hasta que la carga termina, y la ingesta en vivo conecta con el broker solo después. Con base de datos no existe la recarga de la semilla cada 30 s. Un paquete distinto del importado se ignora (`seed_bundle_ignored`). Una importación parcial de una versión anterior detiene el arranque (`seed_import_partial`): ejecuta `make reset`. Sin base de datos (solo los tests unitarios), `server/store/loader.ts` sigue cargando la semilla en memoria.
  - Ingesta en vivo: `NUXT_TOWER_EDGE_ENABLED=true` y `NUXT_TOWER_EDGE_*`. Código en `server/edge/` y plugin `server/plugins/tower-edge.ts`.
  - Sin ninguna fuente, los handlers responden 503.
  - Ninguna fuente funciona en producción: el servidor no inicia con `NUXT_TOWER_SEED_DIR`, `NUXT_TOWER_EDGE_ENABLED=true` o `NUXT_TOWER_MOCK=true` y `NODE_ENV=production` (`tower-guard.ts`). Ninguna variable cambia esta regla. `NUXT_TOWER_MOCK` ya no tiene otro efecto.
  - La carpeta de evidencia tiene una cuota total (`NUXT_TOWER_EDGE_EVIDENCE_QUOTA_BYTES`, 10 GB por defecto; 400 MB en Compose, bajo el tmpfs de 512 MiB). Los archivos de `evidence.fetch` tienen además un presupuesto propio (`NUXT_TOWER_EDGE_EVIDENCE_FETCHED_BYTES`) y salen del menos usado al más usado. La evidencia en vivo nunca sale. Una subida sin espacio responde `507`. Al iniciar, y después de una carga desde la base, la ingesta borra los `.part` y los archivos que no usan ni el almacén ni una fila de `finding_evidence` o `camera_snapshot`. Un archivo referenciado fuera de la ventana de 62 días se conserva (DAT-05). Si no puede leer la base de datos, borra solo los `.part`.
  - Un alcance por punto nunca sale del texto de la auditoría. La semilla da un alcance inicial solo con `scopes.ndjson`, dentro del alcance por defecto. Un alcance de P9 gana (`pointScope()` en `server/utils/tower-data.ts`).
- Las vistas leen los campos del almacén y lo cambian solo con sus métodos. Cada colección tiene un límite (`STORE_LIMITS`). Una colección nueva necesita un límite. Una colección que llenan los bordes tiene un límite por punto: un punto nunca usa la parte de otro.
- Un módulo que guarda estado ligado al almacén (streams SSE, pedidos de evidencia) se registra con `onTowerStoreSwapped()`. Una recarga del almacén (`swapTowerStore`) llama a esos módulos.
- Todo cambio durable pasa por un método del almacén o por `commitChanges()` (`server/utils/tower-data.ts`). No escribas un campo del almacén ni de `TowerState` desde otro archivo. `layers/tower/server/tests/seam.spec.ts` lo comprueba.
- Una acción de una persona confirma primero en SQL Server y después cambia la memoria. Si el commit falla, la memoria no cambia. Usa `runAction()` para ejecutarla en la cola de su clave. Un bloqueo compartido y exclusivo (`persistence/state-lock.ts`) evita que una recarga desde la base se mezcle con el commit y la aplicación de la acción.
- `audit()` es asíncrona. Espera su resultado con `await`: la entrada de auditoría y la acción van en 1 transacción. Para PTZ, video en vivo y pedidos de evidencia, la auditoría se confirma antes del efecto.
- Usa la hora real. Lee "ahora" con `ds.now` (reloj inyectable del almacén). Los tests fijan el reloj en el "ahora" de la semilla congelada.
- Un indicador sin fuente en el mundo simulado devuelve `status: 'no_data'`, `value: null` y `noDataReason` en español. No inventes números.
- En desarrollo, `make dev` monta el volumen `sim-seed` del simulador en `/seed` (`NUXT_TOWER_SEED_DIR`). No existe un arranque de la aplicación sin el mundo simulado. Los tests usan `fixtures/seed` sin levantar el simulador.
- P3: la extensión del plano sale de las zonas y las cámaras del `inventory`, con margen (`planExtent`). No uses `inventory.plan.extent`: es el terreno completo. Un test comprueba que cada zona, cámara y hallazgo del `fixtures/seed` queda dentro del plano.
- Un recuadro de evidencia tiene `kind`: `person` (rojo, parte del hallazgo) o `vehicle` ("Equipo móvil", discontinuo). No hay recuadro "con EPP".
- P4, IND-24: se calcula con los snapshots recibidos (`ds.snapshotReceipts`) y el período del programador (`ds.snapshotSchedule`).
- La evidencia viene del borde. Si la nube no tiene el archivo, `server/edge/evidence-fetch.ts` lo pide con `evidence.fetch` (§8.7 del contrato).
- `server/edge/` y `server/store/` no son carpetas de auto-imports de Nitro. Importa sus funciones de forma explícita. La lógica de mapeo es pura (`map.ts`) y tiene tests.
- Nunca agregues campos por persona (`personId`, `faceId`, nombre de trabajador). Los tests de privacidad fallan si aparecen.
- Cada lectura y escritura filtra por el alcance por punto del usuario. Un recurso fuera de alcance responde 404.
- Las vistas de evidencia, exportaciones, descargas, PTZ, sesiones en vivo y cambios de configuración escriben auditoría con `audit()`.
- Cada pantalla tiene su archivo de tipos y esquemas en `shared/` (`tower-spatial.ts`, `tower-compliance.ts`, `tower-kpis.ts`, `tower-reports.ts`, `tower-config.ts`, `tower-catalog.ts`) y su archivo de datos en `server/utils/`.
- Un gráfico nuevo es un componente SVG propio con una tabla `sr-only` equivalente. No agregues una librería de gráficos sin un ADR.
- Un estado usa siempre texto más color, o forma más color (`TowerStatusMark`, `TowerStatusBadge`). Nunca solo color.
- Los destinatarios y los escalamientos son listas cerradas de perfiles. No aceptes texto libre que pueda llevar el nombre de una persona.
- Las zonas tienen borrador y versión publicada. Las otras pantallas leen `publishedZones()`, nunca el borrador. La primera versión de un punto son las zonas de su inventario.
- Los ajustes globales y los agregados de todos los puntos (KPI, reportes, reglas, usuarios, auditoría) exigen alcance total. Usa `requireFullScope()` o `hasFullScope()`.
- Las diferencias entre el código y el plan están en `docs/dashboards/tower/04_contrato_api.md` §6, §7 y §8. Registra ahí cada diferencia nueva.
- El origen de cada dato de pantalla está en `docs/simulador/09_dato_a_origen.md`.
- Los tests usan la semilla congelada `fixtures/seed`. No la edites a mano: el simulador la genera (`fixtures/seed/README.md`).

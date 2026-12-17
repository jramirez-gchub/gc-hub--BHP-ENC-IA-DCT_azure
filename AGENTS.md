# AGENTS.md — GC-HUB

Reglas para todos los agentes de programación (Claude Code, Codex, Copilot, Cursor y otros).
Estas reglas son obligatorias. Si una tarea entra en conflicto con una regla, detente y pregunta.

Archivos de reglas adicionales:

- `apps/web/AGENTS.md`: reglas de Nuxt (frontend, BFF y API de datos).
- `apps/simulator/AGENTS.md`: reglas del simulador de cámaras y borde.
- `apps/edge/AGENTS.md`: reglas del borde real `hss-edge` (Python).
- Decisiones registradas: `docs/adr/`. Los ADR tienen el estado vigente del stack.
- Plan, contrato de API y reglas de privacidad de la Torre de Control HSS: `docs/dashboards/tower/`. Lee su `README.md` primero.
- Requerimientos de la Torre de Control HSS: `docs/requerimientos/ola1/`.
- Borde real (`hss-edge`) y su integración con `camera-lab`: `docs/borde/`. Lee su `README.md` primero.
- Propuesta inicial de arquitectura (enlace privado): <https://claude.ai/artifact/FpJJjnRbAqKbBckXokJRDi>
- Presentaciones de arquitectura y de seguridad: `docs/presentacion/`. Deben estar siempre al día (sección 4, regla 10).

---

## 1. Idioma y estilo de las respuestas

Responde siempre en **español**, con el estilo de **Español Técnico Simplificado**.
Este estilo aplica las reglas de ASD-STE100 (Simplified Technical English) al español.

### 1.1 Reglas de redacción

1. Escribe frases cortas. Máximo 20 palabras en instrucciones y 25 palabras en descripciones.
2. Escribe una idea en cada frase.
3. Escribe párrafos cortos. Máximo 4 frases. Un tema en cada párrafo.
4. Usa la voz activa. Di quién hace la acción.
5. Usa el imperativo en las instrucciones: "Ejecuta", "Abre", "Cambia".
6. Pon la condición al inicio: "Si la prueba falla, revisa el log".
7. Usa una palabra para un solo significado. Usa siempre el mismo término para el mismo concepto.
8. No uses metáforas, modismos, ironía ni lenguaje coloquial.
9. No encadenes más de 3 sustantivos seguidos. Usa preposiciones y verbos.
10. Usa listas numeradas para pasos en orden. Escribe una acción en cada paso.
11. Usa listas con viñetas para elementos sin orden.
12. Escribe números, unidades y versiones exactas: "30 min", "Nuxt 4.6.4", "puerto 3100".
13. Pon las advertencias antes del paso al que aplican. Usa `ADVERTENCIA:` (riesgo para datos o seguridad) o `PRECAUCIÓN:` (riesgo de error).
14. No uses relleno: no repitas la pregunta, no agradezcas, no uses frases como "Excelente pregunta".

### 1.2 Términos técnicos

- Mantén en inglés los nombres de código, comandos, archivos, librerías, variables y mensajes de error.
- Mantén en inglés los términos sin traducción común: commit, pull request, endpoint, token, middleware, worker, lockfile, build, deploy.
- No traduzcas un término en una frase y lo dejes en inglés en otra.
- Escribe el código, los identificadores y los comentarios de código en inglés.
- Escribe los textos de la interfaz de usuario, la documentación y los ADR en español.

### 1.3 Estructura de cada respuesta

1. **Resultado**: qué hiciste o qué respuesta das, en 1 a 3 frases.
2. **Detalles**: cambios por archivo, decisiones y motivos.
3. **Verificación**: comandos que ejecutaste y su resultado real.
4. **Pendiente**: riesgos, preguntas abiertas o próximos pasos.

Si no ejecutaste una verificación, dilo. Si una prueba falló, muestra el error. No escribas "debería funcionar".

En la respuesta, escribe la verificación en texto corto: el comando y su resultado real. El bloque de evidencia de la sección 11.3 va solo en la descripción del pull request.

### 1.4 Glosario

| Término | Significado en este proyecto |
| --- | --- |
| BFF | Servidor de Nuxt que hace el login OIDC y guarda los tokens. El navegador no ve los tokens. |
| Permiso | Acción permitida, con formato `recurso:acción`. Ejemplo: `tower-findings:review`. |
| Rol | Grupo de permisos que entrega el IdP. Valores: `admin`, `analyst`, `viewer`. |
| Layer | Carpeta de Nuxt en `apps/web/layers/` con un dominio de negocio completo. |
| Torre de Control HSS | Dominio de la aplicación: dashboards HSS, pantallas P1 a P9 (`apps/web/layers/tower`). |
| Punto | Punto de monitoreo con cámaras. ID `P-01` a `P-10`. |
| Hallazgo | Evento de seguridad que la IA detecta. Una persona decide sobre cada hallazgo. |
| Alcance por punto | Lista de puntos que un usuario puede ver. Un recurso fuera del alcance responde 404. |
| Mundo simulado | Fuente de datos de la aplicación en desarrollo local: 10 puntos que simula `apps/simulator`. No corre en el ambiente DEV de AKS, donde el único punto es `P-11` (ADR 0038). El historial de 1 mes entra por una semilla y lo nuevo entra por el contrato de borde (ADR 0020). La aplicación guarda esos datos en SQL Server (ADR 0025). |
| Almacén | Estado en memoria de la Torre de Control HSS (`layers/tower/server/store/`). Es el modelo de lectura: las vistas y la API leen de él. Lo llenan la carga desde SQL Server, la ingesta en vivo y las acciones de las personas (ADR 0020, ADR 0025). |
| Registro durable | SQL Server (Azure SQL Database en producción). Guarda decisiones, auditoría, alcances, zonas y datos de la ingesta. Un reinicio de `web` no los pierde (ADR 0025). |
| Modo `sim` | Ingesta en vivo activa: la aplicación recibe los datos del borde simulado por MQTT 5 y HTTPS (ADR 0018, ADR 0019). Es el modo de `make dev`. Solo desarrollo. |
| Simulador | Paquete `apps/simulator`. Reemplaza a las cámaras y al borde en desarrollo. Nunca entra en producción (ADR 0016). |
| Mundo | Modelo 3D del frente de trabajo del simulador: actores, zonas, cámaras y reloj simulado. |
| Cámara virtual | Cámara del mundo. Entrega video RTSP de una vista dibujada por el renderizador. |
| Consola del simulador | Interfaz web del simulador (puerto 8700, con token). Controla el mundo y muestra hallazgos. |
| Borde | Equipo del punto que consume las cámaras y habla con la nube. El simulador tiene un borde simulado. |
| Contrato borde–nube | Mensajes entre el borde y la nube. Está en `packages/edge-contract` (borrador v0). |
| `hss-edge` | Borde real, en Python (`apps/edge`, ADR 0033). Habla con la nube por el contrato borde–nube. En desarrollo es el punto de prueba `P-11`. |
| `camera-lab` | Banco local de cámaras en Python, en otro repositorio. Es la base oficial del borde real. No entra en este repositorio (ADR 0033). |
| API de entrada del borde | Entrada HTTP local de `hss-edge` (fuente `api`, ADR 0036, borrador v1). La percepción envía eventos, fotos, muestras de personas, estado de cámaras y métricas. `hss-edge` los convierte al contrato borde–nube. |
| Emisor de ejemplo | Reemplazo de prueba de la percepción (`apps/edge/dev/api_sender`). Toma del simulador las personas de la cámara virtual y las envía a la API de entrada. Su foto es una carta de ajuste sintética. Solo desarrollo (ADR 0036). |
| Doble de `visionkit` | Reemplazo de prueba del SDK privado `visionkit` en `camera-lab` (`apps/edge/dev/visionkit_standin`). No ejecuta modelos: lee el código de cuadro del flujo `lab-<cámara>` y toma del simulador las personas, el EPP, el celular y la cabeza de ese cuadro. Oculta las cabezas. Sin código o sin verdad, entrega un cuadro negro. Solo desarrollo (ADR 0033). |

---

## 2. Contexto del proyecto

GC-HUB es un sistema web interno. Hoy tiene un dominio: la Torre de Control HSS (`apps/web/layers/tower`). En desarrollo local, todo dato de ese dominio nace en el mundo simulado (`apps/simulator`). En el ambiente DEV de AKS, los datos vienen solo de `P-11` (ADR 0038).

| Componente | Tecnología | Carpeta |
| --- | --- | --- |
| Frontend, BFF y API de datos | Nuxt 4.6, Vue 3.5, Nitro | `apps/web` |
| Componentes de UI | shadcn-nuxt (Reka UI) + Tailwind CSS 4 | `apps/web/app/components/ui` |
| Datos de la Torre de Control HSS | Mundo simulado de 10 puntos: semilla de 1 mes más ingesta en vivo, en SQL Server y en un almacén en memoria como modelo de lectura (ADR 0020, ADR 0025) | `apps/simulator`, `layers/tower/server/store` |
| Contrato borde-nube | Mensajes entre el borde y la nube, v0.2 (ADR 0018, ADR 0020) | `packages/edge-contract` |
| Semilla congelada de tests | Historial de fecha fija que usan los tests de la aplicación | `fixtures/seed` |
| Simulador de cámaras y borde (solo desarrollo) | TypeScript, rasterizador propio, MediaMTX (ADR 0016, ADR 0017) | `apps/simulator`, `packages/edge-contract`, `infra/compose.sim.yaml` |
| Borde real `hss-edge` | Python 3.10 o superior, uv 0.13.12, `paho-mqtt` (MQTT 5 con mTLS), `jsonschema` (ADR 0033). Imagen `gchub-edge:dev` | `apps/edge`, `infra/compose.edge.yaml` |
| Base de datos | SQL Server 2025 en Docker (desarrollo y CI) y Azure SQL Database (producción). Acceso con Kysely 0.29.9, `tedious` 20.4.4 y `tarn` 3.1.2 (ADR 0025) | `apps/web/server/database`, `apps/web/layers/tower/server/persistence` |
| Sesiones | Valkey 9.1 | `infra/compose.yaml` |
| Identidad | OIDC. En desarrollo: mock-oauth2-server | `infra/idp` |

Flujo principal:

1. El navegador habla solo con Nuxt.
2. Nuxt habla con el IdP (login OIDC) y con Valkey (sesiones).
3. El simulador escribe un historial de 1 mes en un volumen. En desarrollo, Nuxt lo importa a SQL Server 1 sola vez. Después recibe los datos en vivo por MQTT y HTTPS.
4. Nuxt confirma cada cambio en SQL Server y lo aplica en el almacén en memoria. Al iniciar, carga el almacén desde SQL Server.
5. No hay servicio de IA (ADR 0013). Un ADR nuevo lo define.

---

## 3. Comandos

Ejecuta los comandos desde la raíz del repositorio.

| Tarea | Comando |
| --- | --- |
| Levantar la aplicación y el mundo simulado en Docker con hot reload | `make dev` (puerto 3100) |
| Detener el stack | `make down` (`make reset` borra también los volúmenes, la base de datos incluida) |
| Levantar el stack en segundo plano, sin hot reload, y esperar que esté sano | `make up` (con `OBSERVATION_PERIOD=60` acorta el período de observación EPP) |
| Ver los logs o el estado de los servicios | `make logs`, `make ps` |
| Borrar las imágenes de desarrollo sin etiqueta de este proyecto | `make clean-images` (`make up`, `make down`, `make reset` y `make test-db` ya lo ejecutan) |
| Crear `.env` de desarrollo (secretos aleatorios) | `pnpm setup:env` |
| Instalar dependencias JS | `pnpm install --frozen-lockfile` |
| Lint | `pnpm lint` |
| Type check | `pnpm typecheck` |
| Tests (sin base de datos) | `pnpm test` (no ejecuta la suite `*.db.spec.ts`) |
| Aplicar las migraciones pendientes a la base `gchub` | `make db-migrate` |
| Tests de integración de la base de datos (SQL Server real, base `gchub_test`) | `make test-db` |
| Smoke test end-to-end (stack en marcha con `make up`) | `make smoke` o `./scripts/smoke-test.sh` |
| Prueba de persistencia: el estado de las personas sobrevive a un reinicio de `web` (stack en marcha con `make up`; unos 3 min) | `make db-e2e` |
| Lo anterior y una falla de la base de datos: detiene `mssql` unos 60 s durante la ingesta (necesita `make up OBSERVATION_PERIOD=60`; unos 8 min) | `make db-e2e FAILURE_DRILL=1` |
| Lint, type check o tests sin Node en el equipo (con `make dev` en marcha) | `docker exec gchub-web-1 pnpm <lint\|typecheck\|test>` |
| Levantar solo el simulador, para trabajar en él | `make sim` |
| Prueba de fallas, recuadros y origen del dato (extremo a extremo) | `make sim-e2e` (necesita `make up OBSERVATION_PERIOD=60 HEARTBEAT=15`; unos 7 min) |
| Pruebas de navegador (Playwright) de todas las pantallas (necesita `make up E2E=1 OBSERVATION_PERIOD=60 HEARTBEAT=15`) | `make e2e` (`AREAS=p2,p5` para algunas áreas; `make e2e-changed` para las áreas cambiadas). El CI las ejecuta a pedido y 1 vez por semana en `main`. Ver `e2e/README.md` |
| Escanear las imágenes de contenedor como el CI (Grype; no necesita el stack; unos 3 min) | `make scan-images` |
| Lint, type check o tests del simulador | `pnpm --filter simulator <lint\|typecheck\|test>` |
| Lint, type check o tests del contrato borde–nube | `pnpm --filter @gchub/edge-contract <lint\|typecheck\|test>` |
| Levantar el borde real `hss-edge` como punto `P-11` (stack en marcha con `make up` o `make dev`) | `make edge` (fuente `fake`) |
| Levantar `hss-edge` con la fuente `camera-lab`: el banco de `camera-lab` con el doble de `visionkit`, sobre la cámara virtual `p01-pan1` (solo video simulado; `docs/borde/05_integracion-camera-lab-con-doble.md`) | `make edge CAMERA_LAB_DIR=<ruta de un clon de camera-lab>` |
| Levantar `hss-edge` con la fuente `api`: la API de entrada del borde en `http://127.0.0.1:8780` y un emisor de ejemplo con los datos de la cámara virtual `p01-pan1` (ADR 0036; `docs/borde/07_api-de-entrada.md`) | `make edge SOURCE=api` (`SENDER=0` para no levantar el emisor) |
| Prueba de extremo a extremo de cámara virtual, `camera-lab`, `hss-edge` y nube (necesita `make up OBSERVATION_PERIOD=60 HEARTBEAT=15` y `make edge CAMERA_LAB_DIR=<ruta>`; unos 3 min; solo en el equipo) | `make edge-e2e` |
| Lockfile, lint, type check y tests del borde real en Python 3.10 y 3.12, y vectores del contrato (en contenedores; no necesita Python ni Node) | `make edge-test` (`PYTHON=3.10` para 1 versión) |
| Todos los tests del doble de `visionkit`, también los que usan numpy y OpenCV, en la imagen `gchub-camera-lab:dev` (la crea `make edge CAMERA_LAB_DIR=<ruta>`) | `./scripts/standin-test.sh` |
| Agregar un componente de shadcn | `pnpm --filter web ui:add <componente>` |

Antes de terminar una tarea, ejecuta `pnpm lint`, `pnpm typecheck` y `pnpm test`. Si la tarea toca autenticación o permisos, ejecuta también `./scripts/smoke-test.sh`.
Si la tarea toca el esquema o la persistencia, ejecuta también `make test-db`.

Pruebas de navegador antes del commit:

1. Ejecuta `make e2e-changed`. El comando elige las áreas del cambio con `e2e/impact-map.json`.
2. Si ningún área cambia, el comando no ejecuta pruebas y no necesita el stack.
3. Si el comando elige áreas, necesita el stack en marcha: `make up E2E=1 OBSERVATION_PERIOD=60 HEARTBEAT=15`.

El CI no ejecuta las pruebas de navegador en un pull request (ADR 0031). La ejecución en el equipo es el único control antes de la fusión. El CI ejecuta la suite completa en `main` 1 vez por semana.

- `make dev` no necesita Node en el equipo. Si `.env` no existe, lo crea.
- El smoke test necesita `bash`, `curl` y `python3`.
- PRECAUCIÓN: el último paso del smoke test activa el rate limit. El login queda bloqueado cerca de 1 min.
- Usa solo las etiquetas de imagen del repositorio (`gchub/web:dev`, `gchub-simulator:dev`, `gchub-edge:dev`, `gchub-camera-lab:dev`). No crees etiquetas ni proyectos de Compose propios para una prueba.
- Si una prueba necesita otro proyecto de Compose, termina con `docker compose -p <proyecto> down --volumes --rmi local`.
- PRECAUCIÓN: `make db-e2e` escribe en la base de desarrollo. Cada ejecución crea 1 incidente, decide y preserva hallazgos, publica 1 versión de zonas y exporta evidencia. Esos datos quedan hasta `make reset`.
- PRECAUCIÓN: un cambio en `apps/web/package.json` o en `pnpm-lock.yaml` reconstruye el contenedor `web` de `make dev`.
- PRECAUCIÓN: `make edge` crea el punto de prueba `P-11` en la base de desarrollo. El punto queda, sin enlace, hasta `make reset`. Las pruebas de navegador esperan solo los 10 puntos del mundo simulado: ejecuta `make reset` antes de `make e2e`.
- ADVERTENCIA: el doble de `visionkit` no es un anonimizador. Oculta solo las cabezas que informa el simulador. Usa `make edge CAMERA_LAB_DIR=<ruta>` solo con la cámara virtual del simulador. `camera-lab` es código externo: no entra al repositorio y corre solo en su contenedor.
- `make edge CAMERA_LAB_DIR=<ruta>` necesita el simulador con `SIM_TRUTH_TOKEN`. El comando agrega la variable a `.env` y crea otra vez el simulador y MediaMTX si les falta la configuración. Si crea otra vez el simulador, el mundo simulado empieza de nuevo.
- PRECAUCIÓN: cada inicio del contenedor `camera-lab` (`make edge CAMERA_LAB_DIR=<ruta>`, `make edge-e2e`) crea hallazgos nuevos de `P-11` en la base de desarrollo. Quedan hasta `make reset`.
- PRECAUCIÓN: `make edge SOURCE=api` también crea hallazgos de `P-11` mientras el emisor de ejemplo está en marcha. Usa solo datos simulados con la API de entrada en desarrollo.

---

## 4. Reglas generales de trabajo

1. Lee el código existente antes de cambiarlo. Sigue los patrones que ya existen.
2. Haz cambios pequeños y enfocados. No cambies código que la tarea no pide.
3. Escribe o actualiza tests en el mismo cambio.
4. No desactives, no saltes y no debilites un control de seguridad para que algo funcione. Si un control bloquea la tarea, detente y pregunta.
5. No agregues dependencias sin cumplir la sección 7.
6. Registra en `docs/adr/` cada decisión de arquitectura o de seguridad.
7. Usa Conventional Commits: `feat:`, `fix:`, `docs:`, `refactor:`, `test:`, `chore:`, `security:`.
8. No hagas `git push`, `git push --force` ni cambios en `main` sin una orden explícita del usuario.
9. Si no estás seguro de un dato (versión, API, comportamiento), verifícalo en la documentación oficial o en el código. No inventes APIs.
10. Mantén al día las 2 presentaciones de `docs/presentacion/`. Actualízalas en el mismo pull request del cambio:
    - `arquitectura-y-stack.html`: si el cambio altera la arquitectura, el stack, el despliegue, el contrato borde–nube o la forma de trabajar.
    - `seguridad-estado-y-brechas.html`: si el cambio agrega, quita o debilita un control de seguridad, o si cierra o abre una brecha. Cambia el estado (Bien, Parcial, Falta) y las prioridades.
    - Cambia la fecha de la portada. Si agregas una sigla o una etiqueta de origen, agrégala a `SIGLAS` o a `REFS` del mismo archivo.

### 4.1 Flujo de git

1. `main` cambia solo por pull request. La única excepción fue el commit inicial.
2. Crea una rama corta desde `main` actualizado. Nombre: `<tipo>/<descripción-en-kebab-case>`. Ejemplo: `feat/tower-p6-filtro-zona`.
3. Los tipos de rama son los tipos de Conventional Commits de la regla 7.
4. Escribe el título de cada commit y de cada pull request con Conventional Commits, en español y en imperativo. Máximo 72 caracteres.
5. El scope es opcional. Valores: `tower`, `auth`, `infra`, `ci`, `docs`, `sim`, `edge`. Ejemplo: `fix(tower): corrige el filtro de turno en P6`.
6. Abre un pull request por cambio. Usa la plantilla `.github/pull_request_template.md`.
7. Un pull request se fusiona con el CI en verde y con 1 aprobación de una persona distinta del autor.
8. Un agente no aprueba y no fusiona un pull request. Una persona lo hace.
9. Fusiona con squash. Borra la rama después de la fusión.
10. Para actualizar tu rama, haz merge de `main`. No uses force push.
11. La regla 8 sigue vigente: un agente hace `git push` y abre un pull request solo con una orden explícita del usuario.
12. Excepción a la regla 7 de este flujo: Renovate fusiona solo los parches de `devDependencies`, con el CI en verde (`renovate.json`).

---

## 5. Reglas de seguridad obligatorias

Referencias: OWASP ASVS 5.0 (nivel 2; nivel 3 en módulos sensibles), OWASP Top 10 2025 y OWASP Top 10 for LLM Applications 2025.

### 5.1 Autenticación y sesiones

- El login usa solo OIDC con el IdP corporativo. No crees usuarios ni contraseñas locales.
- Los tokens OAuth quedan en el servidor (Valkey). Nunca envíes un token al navegador.
- No guardes tokens, secretos ni datos personales en `localStorage`, `sessionStorage`, Pinia ni en el estado SSR.
- La cookie de sesión es `HttpOnly`, `Secure` (en producción) y `SameSite=Lax`.
- Si un servicio interno acepta tokens del IdP, valida firma, `iss`, `aud` y `exp`. Usa una audiencia propia del servicio.

### 5.2 Autorización

- Deniega por defecto. Toda ruta nueva de servidor exige sesión, salvo las de la lista pública.
- Comprueba el permiso en el servidor en cada handler. Usa `requirePermission(event, 'recurso:acción')`.
- Comprueba la propiedad del objeto (IDOR). Un usuario solo ve los objetos que le corresponden.
- Si un objeto no pertenece al usuario, responde 404, no 403. Así no revelas que existe.
- El middleware de rutas del cliente (`app/middleware`) es solo UX. No es un control de seguridad.
- La matriz de permisos está en `apps/web/shared/auth/permissions.ts`. Si otro servicio la necesita, copia la matriz y agrega un test de paridad.

### 5.3 Validación de entradas y salidas

- Valida toda entrada en el servidor: body, query, params, headers y archivos.
- En Nuxt usa Zod con `readValidatedBody`, `getValidatedQuery` y `getValidatedRouterParams`.
- Usa `z.strictObject` en bodies, queries y params: rechaza los campos desconocidos. Usa `z.looseObject` solo para respuestas de terceros, por ejemplo el callback OIDC.
- Define límites: longitud de textos, tamaño de archivos, tamaño de página (máximo 100 elementos).
- Usa esquemas de salida explícitos. No devuelvas filas completas de la base de datos.
- No uses `v-html`. Si es necesario, usa DOMPurify y pide revisión.

### 5.4 Base de datos

- El motor es SQL Server y el acceso a datos es Kysely (ADR 0025). Estas reglas aplican a todo código de base de datos.
- Usa solo consultas parametrizadas. No concatenes SQL con datos, tampoco con datos que vienen de la propia base de datos.
- No uses las funciones de SQL crudo de Kysely: `sql.raw`, `sql.lit`, `sql.id`, `sql.ref`, `sql.table`, `db.dynamic` y `CompiledQuery`. ESLint las prohíbe fuera de las migraciones. Las plantillas `sql` con valores interpolados se permiten: Kysely envía los valores como parámetros. Si no hay alternativa, pide revisión y registra un ADR.
- El usuario de la aplicación (`gchub_app`) no tiene permisos DDL. Solo las migraciones usan el usuario propietario (`gchub_owner`).
- La auditoría es de solo inserción: `gchub_app` no tiene `UPDATE` ni `DELETE` sobre `tower.audit_entry` ni sobre `tower.evidence_export`.
- Cada tabla nueva se clasifica en la matriz de permisos del test de integración (DML completo o solo inserción). Una tabla sin clasificar hace fallar el test.
- Cada cambio de esquema necesita una migración versionada y revisada. No edites una migración ya aplicada.
- La conexión siempre usa TLS con verificación (`encrypt: true`, `trustServerCertificate: false`).

### 5.5 Secretos y configuración

- No escribas secretos en el código, en los tests, en los logs ni en los commits.
- Lee los secretos desde variables de entorno o desde el gestor de secretos.
- `.env` está en `.gitignore`. Solo `.env.example` entra en git, sin valores reales.
- En Nuxt, los secretos van en `runtimeConfig` privado. Nunca en `runtimeConfig.public`.
- Si encuentras un secreto en el código, detente y avisa al usuario.

### 5.6 Errores y logs

- No muestres trazas, SQL ni rutas internas al cliente. Devuelve un mensaje genérico y un ID de correlación.
- Usa logs estructurados (JSON). No registres tokens, cookies, contraseñas ni datos personales.
- Registra los eventos de seguridad: login, logout, acceso denegado, error de validación de token.

### 5.7 Cabeceras HTTP

- `nuxt-security` aplica CSP, HSTS y otras cabeceras. No relajes la CSP sin un ADR.
- No agregues `unsafe-inline` ni `unsafe-eval` a `script-src`.
- No habilites CORS. Toda la aplicación usa un solo origen.

### 5.8 Peticiones salientes (SSRF)

- El servidor solo llama a hosts fijos de la configuración. Hoy llama al IdP y a la base de datos configurada (`NUXT_DATABASE_*`).
- No uses una URL que envía el usuario para hacer una petición desde el servidor.

### 5.9 IA y LLM

Hoy el proyecto no usa modelos de IA (ADR 0013). Estas reglas aplican cuando se agregue una función de IA.


- Trata todo texto del usuario y de documentos como dato no confiable.
- Trata la respuesta del modelo como dato no confiable. Valida su estructura con un esquema (Zod o equivalente).
- No ejecutes, no evalúes y no renderices como HTML la salida de un modelo.
- No pongas secretos ni reglas de autorización dentro de un prompt.
- Las herramientas que use un modelo actúan con los permisos del usuario y están en una lista permitida.
- Aplica límites: tokens por petición, timeout y cuota por usuario.
- Solo el servidor conoce las claves del proveedor de modelos. El navegador nunca las recibe.

### 5.10 Revisión de seguridad antes de terminar

Haz esta revisión si el cambio toca autenticación, autorización, validación, base de datos, secretos, dependencias, cabeceras HTTP (CSP, CORS), CI, contenedores o IA.

Cómo hacerla:

1. Haz la revisión en una pasada separada, después de programar. Si tu herramienta tiene subagentes o sesiones nuevas, usa una con contexto nuevo.
2. Lee el diff completo (`git diff` y `git diff --staged`) y el código relacionado. No cambies archivos durante la revisión.
3. Revisa cada cambio contra la lista de abajo. Confirma cada hallazgo en el código antes de informarlo.
4. Corrige los hallazgos críticos, altos y medios. Un hallazgo crítico o alto sin corregir bloquea el cierre de la tarea: detente y pregunta.
5. Si no corriges un hallazgo medio o bajo, regístralo en "Pendiente" con su motivo.
6. Escribe el resultado en "Verificación": hallazgos por severidad, o "Sin hallazgos" y las áreas revisadas.

Lista de comprobación:

- Autenticación: tokens fuera del navegador, validación de JWT (firma, `iss`, `aud`, `exp`).
- Autorización: permiso en cada handler, propiedad del objeto (IDOR), 404 para objetos ajenos, alcance por punto.
- Validación: Zod (`z.strictObject`) en toda entrada, límites de tamaño, esquemas de salida.
- Inyección: SQL parametrizado, sin funciones de SQL crudo del ORM (5.4), sin `v-html`, sin `eval`.
- Secretos: sin secretos en código, logs, tests ni `runtimeConfig.public`.
- Errores y logs: sin trazas al cliente, sin datos sensibles en logs.
- SSRF: peticiones salientes solo a URLs de configuración.
- Cabeceras HTTP: CSP sin `unsafe-inline` ni `unsafe-eval` en `script-src`, sin CORS (5.7).
- Cadena de suministro: dependencias nuevas justificadas, lockfiles, actions fijadas por SHA, imágenes con digest.
- Privacidad de la Torre de Control HSS: sin datos por persona, auditoría de cada acción sensible (`docs/dashboards/tower/01_principios.md`).
- IA: salida del modelo validada y no ejecutada, prompts sin secretos, cuotas y límites.
- Código de prueba: los atajos de los tests (sesiones simuladas, datos de prueba) no llegan al build de producción.

Formato de cada hallazgo: severidad (Crítica, Alta, Media, Baja), archivo y línea, problema en una frase, escenario de ataque en una frase y corrección propuesta.

En Claude Code, el subagente `security-reviewer` hace esta revisión.

---

## 6. Archivos y funciones prohibidos

No hagas estas acciones:

- Usar `eval`, `new Function`, `exec`, `pickle` con datos externos, ni `yaml.load` sin `SafeLoader`.
- Usar `subprocess` con `shell=True` o con argumentos del usuario.
- Desactivar la verificación TLS (`verify=False`, `NODE_TLS_REJECT_UNAUTHORIZED=0`).
- Usar algoritmos débiles: MD5 o SHA-1 para seguridad, `Math.random()` o `random` para tokens.
- Usar `pull_request_target` en GitHub Actions o referenciar una action por tag en vez de SHA.
- Activar componentes `.server.vue` o `experimental.componentIslands` en Nuxt.
- Agregar caché compartida (`swr`, `isr`, `cache`) a rutas con datos de usuario.
- Leer o mostrar el contenido de archivos `.env`.

---

## 7. Dependencias y cadena de suministro

Antes de agregar una dependencia:

1. Comprueba que el proyecto no tiene ya una solución.
2. Comprueba que el paquete tiene mantenimiento activo (release en los últimos 12 meses).
3. Comprueba que no tiene vulnerabilidades conocidas (`pnpm audit`).
4. Justifica la dependencia en la descripción del pull request.

Reglas de configuración:

- pnpm: no cambies `minimumReleaseAge`, `trustPolicy`, `blockExoticSubdeps` ni `strictDepBuilds` en `pnpm-workspace.yaml`.
- pnpm: agrega un paquete a `allowBuilds` solo si necesita un script de instalación y después de revisarlo.
- Siempre haz commit de `pnpm-lock.yaml`.
- En CI usa `pnpm install --frozen-lockfile`.
- En GitHub Actions, fija cada action por SHA completo con un comentario de versión.
- Las imágenes Docker usan tag y digest fijos.
- La etapa `runtime` de un Dockerfile no tiene gestores de paquetes (`npm`, `corepack`, `yarn`, `pip`, `uv`). Ejecuta solo la aplicación.

Reglas de Python (`apps/edge`, ADR 0033):

- Usa uv. Haz commit de `apps/edge/uv.lock`: guarda la versión exacta y el hash SHA-256 de cada archivo.
- En CI y en las imágenes instala con `uv sync --locked`. Si el lockfile no coincide con `pyproject.toml`, el comando falla.
- No cambies `exclude-newer` de `apps/edge/pyproject.toml` (cuarentena de 7 días, igual que `minimumReleaseAge`) sin un ADR.
- La etapa `runtime` de `apps/edge/Dockerfile` no tiene `pip`, `ensurepip` ni `uv`.
- Revisa la licencia de cada dependencia nueva y anótala en `apps/edge/README.md`. Una licencia copyleft o no abierta necesita un ADR (ADR 0027).
- La imagen de uv (`apps/edge/Dockerfile`) y el rango `uv_build` de `apps/edge/pyproject.toml` cambian juntos. Si uv sale del rango, el build descarga un backend fuera del lockfile. `renovate.json` los agrupa.
- Ejecuta `make edge-test` antes de terminar un cambio de `apps/edge`.

Excepciones de vulnerabilidades (`osv-scanner.toml`):

1. Primero intenta actualizar la dependencia. Una excepción es el último recurso.
2. Cada excepción tiene el ID del aviso, un motivo (`reason`) y una fecha de vencimiento (`ignoreUntil`) de 90 días o menos.
3. No agregues una excepción para un aviso alto o crítico sin una orden explícita del usuario. Usa la severidad más alta entre el aviso de GitHub y el CVSS.
4. `pnpm audit --audit-level high` y el escaneo de la imagen de contenedor no tienen excepciones.
5. Cuando una excepción vence, el job falla otra vez. Revisa el aviso y actualiza la dependencia o renueva la fecha con un motivo nuevo.
6. Declara cada excepción nueva o renovada en la descripción del pull request, en "Dependencias nuevas".

---

## 8. Convenciones de código

### TypeScript y Vue

- `strict: true`. No uses `any`. Usa `unknown` y valida.
- Usa `<script setup lang="ts">` y Composition API.
- Nombres: componentes en `PascalCase`, composables con prefijo `use`, archivos de servidor en `kebab-case`.
- Los esquemas Zod compartidos van en `shared/`.

---

## 9. Tests

- Cada endpoint nuevo tiene tests de Vitest de: acceso sin sesión (401), sin permiso (403), objeto ajeno (404) y caso correcto.
- El patrón de tests de handlers está en `apps/web/AGENTS.md` sección 8.1 (ADR 0014). Un handler sin fila en la tabla de casos hace fallar `pnpm test`.
- El smoke test no reemplaza los tests de Vitest. Prueba el stack completo: OIDC, cookies, cabeceras y rate limit.
- Cada esquema de validación tiene tests de entradas inválidas.
- Los tests no usan servicios externos reales. El proveedor de modelos se simula.
- La suite de la base de datos (`*.db.spec.ts`, `make test-db`) usa un SQL Server local en Docker, no un servicio externo. `pnpm test` no la ejecuta.
- Un test que borra datos corre solo en la base `gchub_test`, con sus logins propios. Esos logins no abren la base `gchub`.
- Un cambio de esquema o de persistencia necesita tests de integración nuevos y `make test-db` en verde.
- Los tests no contienen secretos reales.

---

## 10. Definición de terminado

Una tarea está terminada si se cumplen todas estas condiciones:

- [ ] El código cumple las secciones 5 a 8.
- [ ] `pnpm lint`, `pnpm typecheck` y `pnpm test` pasan sin errores.
- [ ] Los tests nuevos cubren los casos de la sección 9.
- [ ] `make e2e-changed` pasa en el equipo, o no elige ningún área (sección 3).
- [ ] No hay secretos, `console.log` de depuración ni código comentado.
- [ ] Las migraciones nuevas están en el cambio.
- [ ] La documentación y los ADR están actualizados.
- [ ] Las presentaciones de `docs/presentacion/` están al día (sección 4, regla 10).
- [ ] La revisión de seguridad de la sección 5.10 está hecha, si aplica.
- [ ] El cambio está en una rama y sigue el flujo de git de la sección 4.1.
- [ ] La descripción del pull request tiene la evidencia de la sección 11.
- [ ] La respuesta al usuario sigue la sección 1.

---

## 11. Validación con evidencia

Un cambio funciona solo si una verificación real lo demuestra. La evidencia debe permitir a otra persona repetir la verificación.

### 11.1 Procedimiento

1. Escribe la afirmación exacta. Ejemplo: "`GET /api/tower/points/P-03` responde 404 a un usuario con alcance solo sobre P-01 y P-02".
2. Elige la prueba más simple que puede demostrar que la afirmación es falsa.
3. Ejecuta la prueba. No predigas el resultado.
4. Copia la salida real. Recorta solo las líneas que demuestran la afirmación.
5. Compara la salida con la afirmación. Si no coinciden, la afirmación es falsa: corrige el cambio o informa la diferencia.
6. Prueba también el caso de error, no solo el caso correcto.
7. Después de una corrección, ejecuta otra vez la prueba y los tests vecinos.

### 11.2 Qué evidencia usar

| Tipo de cambio | Evidencia mínima |
| --- | --- |
| Endpoint o lógica de servidor | Test de Vitest que falla sin el cambio y pasa con el cambio |
| Autenticación, permisos o stack | Lo anterior y `make smoke` |
| Pantalla o componente | Captura de pantalla y una prueba de navegador del área (`make e2e AREAS=<área>`). Si cambia una pantalla existente, captura de antes y de después |
| Flujo con varios pasos en la interfaz | Grabación corta (GIF o MP4, menos de 30 s) |
| Datos simulados o contrato de API | Diff de `fixtures/seed` y test del esquema |
| Esquema de la base de datos o persistencia | Lo de "Endpoint o lógica de servidor", la salida de `make test-db` en verde y la salida de `make db-e2e` (con `FAILURE_DRILL=1` si el cambio toca la política de falla de la ingesta) |
| CI, contenedores o dependencias | Enlace a la ejecución del workflow en verde |
| Documentación | Enlaces y rutas comprobados |

La evidencia más fuerte es un test automático. Un razonamiento sin ejecución no es evidencia. Si no puedes ejecutar una prueba, marca la afirmación como `SIN VERIFICAR` y escribe el motivo.

### 11.3 Formato

Agrega este bloque en "Verificación", en la descripción del pull request. La respuesta al usuario no usa el bloque (sección 1.3):

```text
Afirmación: <qué debe ser verdadero>
Prueba:     <comando o test que ejecutaste>
Resultado:  <salida real, recortada a las líneas relevantes>
Captura:    <ruta o enlace de la captura o grabación, o "no aplica">
Veredicto:  VERIFICADO | PARCIAL (qué falta) | SIN VERIFICAR (motivo)
```

Usa `VERIFICADO` solo si la salida demuestra la afirmación.

### 11.4 Capturas y grabaciones

ADVERTENCIA: las capturas pueden exponer datos bajo NDA. Usa solo datos simulados. No incluyas datos reales ni imágenes de personas reales.

- Haz la captura del sistema en marcha, en la misma ejecución. No edites ni simules una captura.
- Escribe debajo de cada captura qué demuestra.
- Adjunta las capturas en el pull request. No hagas commit de imágenes ni de videos de evidencia.

### 11.5 Skill `prove-it-validation`

Claude Code tiene el skill `.claude/skills/prove-it-validation`. El skill aplica esta sección paso a paso. Úsalo antes de informar que un cambio funciona o está terminado.

Otros agentes aplican esta sección directamente.

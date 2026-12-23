# Inventario de controles de seguridad y requerimientos en el repositorio GC-HUB (rama `test/e2e-playwright`, 2026-12-04)

Fuente única: archivos del repositorio. Las rutas son relativas a la raíz del repositorio. "L" = línea. No se leyó ningún archivo `.env` (solo `.env.example`). Ningún dato viene de la web.

## 1. Requerimientos SEG, PRI (y relacionados) y su implementación

### Takeaway
La matriz tiene 10 requerimientos PRI y 8 SEG. PRI-01 y PRI-02 están "Por definir (TBD-04)". El resto está "Definido". El código implementa bien RBAC, auditoría durable, TLS a la base de datos y "sin datos por persona". MFA, cifrado en reposo, DPIA, TPCRM, segmentación de red y los estándares H0 no tienen evidencia en el repositorio.

### Cited Findings
- Filas PRI-01..PRI-10 y SEG-01..SEG-08 — [docs/requerimientos/ola1/matriz_trazabilidad.csv L145-L162](docs/requerimientos/ola1/matriz_trazabilidad.csv); texto igual en [05_privacidad_seguridad_ia.md L15-L41](docs/requerimientos/ola1/05_privacidad_seguridad_ia.md).
- Requerimientos relacionados: DAT-04 (60 días de video e imágenes, L129), DAT-05 (preservar evidencia, L130), DAT-06 (eliminación auditable, L131), DAT-11 (registro de uso, L136), ARQ-11 (observabilidad central, L116), ARQ-12 (tolerancia a fallas y respaldo, L117), ARQ-13 (gestión de secretos, L118), ARQ-20 (RTO 48 h, RPO 24 h, L125), OPS-11 (incidentes y brechas, L186), OPS-23 (plan de continuidad, L198), HW-44 (red separada, L92), HW-60 (señalética, L97) — [matriz_trazabilidad.csv](docs/requerimientos/ola1/matriz_trazabilidad.csv).
- TBD de seguridad: TBD-04 anonimización (irreversible o no; también video en vivo), decide BHP Data Privacy, plazo "H0 (estándares, 4-dic)" — [10_por_definir_y_diferencias.md L82 (archivo L22 de la tabla)](docs/requerimientos/ola1/10_por_definir_y_diferencias.md). TBD-12: nube, VMS, modelo de IA, identidad (Azure AD / SSO) sin decidir; nota 2026-11-24: GC-HUB eligió Azure SQL sin aprobación de BHP — mismo archivo, fila TBD-12. TBD-18: valores de SLA. DIF-02: dónde se guardan los 60 días de video (borde o nube) — mismo archivo, sección 2.

Tabla de requerimientos:

| ID | Resumen | Estado en la matriz | ¿Implementado en el repo? | Evidencia |
| --- | --- | --- | --- | --- |
| PRI-01 | Anonimización irreversible en origen; no identificar personas | Por definir (TBD-04) | Parcial (solo contrato) | El contrato exige `anonymized: z.literal(true)` y `anonymizedAt: z.literal('edge')` ([packages/edge-contract/src/messages.ts L83-L84, L327](packages/edge-contract/src/messages.ts)). El borde real no existe; el simulador dibuja las imágenes. El método de anonimización no está en el repo. |
| PRI-02 | Declarar método, alcance, limitaciones, reversibilidad | Por definir (TBD-04) | No | Sin documento de método. Decisión por defecto de diseño: "el video en vivo también se anonimiza" ([docs/dashboards/tower/06_decisiones_abiertas.md L12](docs/dashboards/tower/06_decisiones_abiertas.md)). |
| PRI-03 | Anonimización en el borde | Definido | Parcial (contrato) | Igual que PRI-01; ADR 0018 tabla de trazabilidad ([docs/adr/0018-protocolo-borde-nube.md L30](docs/adr/0018-protocolo-borde-nube.md)). |
| PRI-04 | No identificar personas por nombre | Definido | Sí (diseño + tests) | Regla PR-1/PR-6 ([01_principios.md L11, L16](docs/dashboards/tower/01_principios.md)); "Nunca agregues campos por persona... Los tests de privacidad fallan si aparecen" ([apps/web/AGENTS.md L181](apps/web/AGENTS.md)); ingesta rechaza `personId` (test [edge-ingest.spec.ts L141](apps/web/layers/tower/server/tests/edge-ingest.spec.ts)); smoke "Resumen sin campos por persona" ([scripts/smoke-test.sh L87](scripts/smoke-test.sh)). |
| PRI-05 | Uso preventivo, no disciplinario | Definido | Sí (UI y exportes) | Franja de privacidad PR-3 ([01_principios.md L13](docs/dashboards/tower/01_principios.md)); componente [TowerPrivacyStrip.vue](apps/web/layers/tower/app/components/TowerPrivacyStrip.vue); texto también en PDF y XLSX ([tower-report-pdf.ts](apps/web/layers/tower/server/utils/tower-report-pdf.ts), [tower-report-xlsx.ts](apps/web/layers/tower/server/utils/tower-report-xlsx.ts)); marca de agua "Uso preventivo. No disciplinario." (ADR 0021, [01_principios.md L18](docs/dashboards/tower/01_principios.md)). |
| PRI-06 | Ejecutar DPIA | Definido | No | No se encontró documento DPIA en `docs/`. |
| PRI-07 | Cumplir GDPR y Ley 21.719 | Definido | No (sin acreditación) | Sin documento de cumplimiento en el repo. |
| PRI-08 | No compartir con terceros no autorizados | Definido | Organizacional | Sin control técnico específico; `connect-src 'self'` en CSP limita salidas del navegador ([apps/web/nuxt.config.ts L144](apps/web/nuxt.config.ts)). |
| PRI-09 | No procesar fuera de ambientes BHP | Definido | Abierto | ADR 0030 detecta cómputo en US West 2 y datos posiblemente en Chile Central; pide aprobación escrita ([docs/adr/0030-nombres-de-bases-de-datos-y-aks.md L115](docs/adr/0030-nombres-de-bases-de-datos-y-aks.md)). Respaldos "nunca geo-redundante" (L58). |
| PRI-10 | Señalética de captura | Definido | No aplica al software | Requisito de hardware (HW-60). |
| SEG-01 | Cumplir estándares BHP Technology | Definido | No verificable | Los estándares de BHP no están en el repo. |
| SEG-02 | MFA, RBAC, segregación, mínimo privilegio | Definido | Parcial | RBAC 3 roles / 12 permisos ([apps/web/shared/auth/permissions.ts L3-L41](apps/web/shared/auth/permissions.ts)); alcance por punto; login de BD sin DDL. MFA: el código no pide ni verifica `acr`/`amr` ([apps/web/server/routes/auth/login.get.ts L29-L36](apps/web/server/routes/auth/login.get.ts)); MFA queda delegado al IdP (Entra ID, sin configuración en el repo). |
| SEG-03 | TLS ≥1.2 en tránsito, AES-256 en reposo | Definido | Parcial | SQL: `encrypt: true`, verificación obligatoria ([apps/web/server/database/connection.ts L5-L7, L80](apps/web/server/database/connection.ts)). MQTT TLS 1.3 + mTLS ([infra/sim/mosquitto.conf L13-L14](infra/sim/mosquitto.conf)). HSTS en prod ([nuxt.config.ts L151-L153](apps/web/nuxt.config.ts)). Valkey en dev usa `redis://` sin TLS ([infra/compose.dev.yaml L128](infra/compose.dev.yaml)). Cifrado en reposo: no hay configuración (sin IaC). RTSP del borde sin TLS hoy ([ADR 0030 L110](docs/adr/0030-nombres-de-bases-de-datos-y-aks.md)). |
| SEG-04 | Registro auditable de accesos, consultas, descargas, cambios, eliminaciones, alertas | Definido | Parcial-alto | Auditoría durable en SQL, solo inserción (ver §5). PR-4 enumera acciones auditadas ([01_principios.md L14](docs/dashboards/tower/01_principios.md)). Excepción: `tower:read` en listas no se audita ([05_roles_permisos.md L48](docs/dashboards/tower/05_roles_permisos.md)); login/logout van solo al log JSON, no a la tabla de auditoría. |
| SEG-05 | TPCRM de BHP | Definido | Organizacional | Sin evidencia en repo. |
| SEG-06 | Red del punto segmentada | Definido | Solo simulado | Redes Compose `site`/`cloud` separadas en el simulador ([infra/compose.sim.yaml](infra/compose.sim.yaml)); amenaza "RTSP u ONVIF expuestos" ([docs/simulador/02_propuesta_protocolo_seguridad.md L128](docs/simulador/02_propuesta_protocolo_seguridad.md)). Red real: no en repo. |
| SEG-07 | Declarar componentes out-house | Definido | Parcial | ADR 0030 declara `valkey`, `mqtt`, `media-relay`, `db-migrate` que no estaban en el diagrama de BHP ([L111](docs/adr/0030-nombres-de-bases-de-datos-y-aks.md)). SBOM CycloneDX en CI ([.github/workflows/containers.yml L55-L60](.github/workflows/containers.yml)). |
| SEG-08 | Entregar en H0 estándares de accesos, privacidad, ciberseguridad e IA | Definido | No encontrado | No hay documento de "estándares" en `docs/`. Fecha H0 antes del 31-dic-2026 ([10_por_definir_y_diferencias.md L71](docs/requerimientos/ola1/10_por_definir_y_diferencias.md)). |

### Inferences
- El control técnico más débil frente a la matriz es SEG-02 (MFA): el BFF confía en el IdP sin verificar `amr`/`acr`.
- SEG-03 "en reposo" y SEG-06 dependen totalmente de una infraestructura que no está en el repositorio.
- DAT-04/DAT-06 (retención de 60 días y purga auditable) no están implementados (ver §12).

### Gaps
- No se encontraron DPIA, AI Risk Assessment, documento de estándares H0 ni evidencia TPCRM. Pueden existir fuera del repositorio.

## 2. Reglas del proyecto (AGENTS.md §5–§7, apps/web/AGENTS.md, principios, roles, ADR)

### Takeaway
Las reglas son detalladas y se aplican con código y tests: deny by default, `requirePermission` en cada handler, 404 fuera de alcance, Zod `strictObject`, SQL parametrizado, sin `v-html`, CSP sin `unsafe-inline` en `script-src`, fijación por SHA/digest y cuarentena de 7 días. Hay 31 ADR (sin 0015); varios con "Pendiente" de seguridad.

### Cited Findings
- AGENTS.md §5.1–§5.10: OIDC solo, tokens en Valkey, cookie HttpOnly/Secure/SameSite=Lax; deny by default; 404 para objeto ajeno; Zod `z.strictObject`, página máx. 100; Kysely parametrizado y ban de `sql.raw` etc.; auditoría solo inserción; TLS con verificación; secretos fuera de `runtimeConfig.public`; logs JSON sin tokens; CSP sin `unsafe-inline`/`unsafe-eval` en `script-src`; sin CORS; SSRF solo hosts de configuración; reglas LLM futuras — [AGENTS.md §5](AGENTS.md).
- AGENTS.md §6: prohíbe `eval`, desactivar TLS, `Math.random()` para tokens, `pull_request_target`, actions por tag, `componentIslands`, caché compartida en rutas con datos de usuario — [AGENTS.md §6](AGENTS.md).
- AGENTS.md §7: cuarentena pnpm, `allowBuilds` revisado, lockfile, actions por SHA, imágenes con tag+digest, runtime sin gestores de paquetes, excepciones OSV ≤ 90 días y sin excepción alta/crítica sin orden — [AGENTS.md §7](AGENTS.md).
- apps/web/AGENTS.md §3: rutas públicas solo en `PUBLIC_API_PATHS` (cambio con ADR); excepciones de máquina solo en modo `sim` y comparando el destino crudo; body-limit primero; origen en métodos que cambian datos — [apps/web/AGENTS.md L38-L57](apps/web/AGENTS.md). §8.1 tabla de casos por handler — [L109-L156](apps/web/AGENTS.md). §9 reglas del layer tower: alcance, auditoría, sin campos por persona, colecciones con límite — [L158-L192](apps/web/AGENTS.md).
- Principios PR-1..PR-6 (privacidad) y RH-1..RH-4 (revisión humana) — [docs/dashboards/tower/01_principios.md L9-L27](docs/dashboards/tower/01_principios.md).
- Roles: `viewer`, `analyst`, `admin` del IdP; matriz de 12 permisos; alcance por punto y `scope_denied` — [docs/dashboards/tower/05_roles_permisos.md](docs/dashboards/tower/05_roles_permisos.md).

ADR relevantes para seguridad (índice en [docs/adr/README.md](docs/adr/README.md)):

| ADR | Decisión (1 línea) | Estado | Pendiente de seguridad |
| --- | --- | --- | --- |
| 0002 | BFF OIDC, Code + PKCE, tokens en Valkey, sesión 30 min inactividad / 8 h absoluta, roles desde sesión servidor, CSRF por `Origin` | Aceptada | Punto 5 (token exchange IA) retirado por 0013 |
| 0003 | Zona `/app` sin SSR (sin payload SSR ni caché compartida) | Aceptada | — |
| 0004 | Imágenes por digest; DHI en producción | Aceptada | "en producción la base pasa a Docker Hardened Images" pendiente (L30) |
| 0006 | pnpm 11 y cuarentena de 7 días | Aceptada | Revisar pnpm 12 |
| 0008 | Rate limiting propio con Valkey y proxies de confianza | Aceptada | — |
| 0010 | Desarrollo en Docker; HTTP inseguro al IdP solo local con bandera | Aceptada | — |
| 0013 | Retiro de PostgreSQL y del servicio de IA | Aceptada | IA: un ADR nuevo debe definir dónde corre, cola y autenticación entre servicios (L50-L57) |
| 0014 | Tests de handlers con Vitest y h3 (tabla de casos) | Aceptada | — |
| 0016 | Simulador en el monorepo, solo desarrollo; puertos en 127.0.0.1 | Aceptada | — |
| 0018 | Borde–nube: MQTT 5 + mTLS, comandos firmados (JWS EdDSA), evidencia por HTTPS con SHA-256 | Aceptada para simulador | Aprobación de BHP Technology para producción (L3) |
| 0019 | Video en vivo WebRTC + relé, PTZ y snapshots por comandos firmados | Propuesta | Relé y servidor de medios corren como root sin límites; pendiente usuario sin privilegios (L140) |
| 0020 | Mundo simulado como única fuente; un token de subida para todos los puntos | Aceptada | Token compartido; `X-Point-Id` declarado por el cliente (L108) |
| 0021 | Exportación con marca de agua (código EXP firmado HMAC/HKDF) | Aceptada | Marca de trazabilidad, no control de copia |
| 0023 | Cuerpo de error genérico + ID de correlación; sin cookie para anónimos | Aceptada | — |
| 0025 | SQL Server + Kysely; roles owner/app; auditoría solo inserción; TLS verificado | Aceptada | Entra ID SIN VERIFICAR; región Chile; purga 60 días; respaldos/RPO/RTO; migraciones en pipeline; job `web-db` en CI no visto; cuarentena sin tabla; colas sin cuota por usuario (L≈"## Pendiente") |
| 0026 | Jobs del CI por tipo de cambio y escaneo diario de contenedores | Aceptada | — |
| 0027 | Valkey para sesiones; licencia del núcleo | Aceptada | Validación de Azure por BHP |
| 0028 | Actualización del borde: versión deseada firmada, A/B | Aceptada para simulador | Aprobación 2 personas; cosign/ACR; credencial por punto (hallazgo bajo 2); procedencia del catálogo (hallazgo bajo 3) |
| 0030 | Despliegue PoV en Azure de BHP: AKS, Azure SQL solo Entra ID y private endpoint, Key Vault + Workload Identity | Propuesta | 8 puntos "Por resolver con BHP" (residencia, UDP de WebRTC, PKI de ingesta, CI/CD, identidad del borde) (L113-L122) |
| 0031 | Playwright; límite `api` configurable 300–5000 | Aceptada | Pruebas de video/WebRTC en navegador |

### Inferences
- Las reglas del repo están por encima de la media: muchas tienen test que falla si se rompen (tabla de handlers, ESLint, matriz de privilegios, `structure.spec.ts`).
- Las decisiones de producción (0019, 0024, 0030) siguen en estado "Propuesta".

### Gaps
- No se revisó línea a línea cada ADR; solo estado y secciones "Pendiente".

## 3. Autenticación y sesión

### Takeaway
BFF OIDC con Authorization Code + PKCE S256, `state` y `nonce` de un solo uso en Valkey (10 min). Tokens en Valkey bajo un SID aleatorio de 256 bits. Cookie sellada `__Host-`, HttpOnly, Secure, SameSite=Lax. Timeouts 30 min inactividad y 8 h absoluto. Logout destruye la sesión del servidor y redirige al `end_session_endpoint`. No hay back-channel logout ni verificación de MFA.

### Cited Findings
- Login: `randomPKCECodeVerifier`, `randomState`, `randomNonce`; `code_challenge_method: 'S256'`; scope `openid profile email`; cookie de estado HttpOnly, SameSite=Lax, path `/auth`, 600 s — [apps/web/server/routes/auth/login.get.ts L16-L36](apps/web/server/routes/auth/login.get.ts).
- `returnTo` limitado a `/app...` (anti open redirect) — [apps/web/shared/auth/return-to.ts L1-L7](apps/web/shared/auth/return-to.ts).
- Callback: compara `state` de la query con la cookie, consume el estado con `GETDEL` (un solo uso), valida `expectedState`, `expectedNonce`, `idTokenExpected: true` con `openid-client` — [apps/web/server/routes/auth/callback.get.ts L17-L43](apps/web/server/routes/auth/callback.get.ts); [session-store.ts L65-L67](apps/web/server/utils/session-store.ts). Query con `z.looseObject` (respuesta de tercero, permitido por AGENTS.md 5.3) — callback L10-L13.
- Nueva sesión en cada login (SID nuevo `randomBytes(32)`), y la sesión anterior del navegador se destruye (fijación de sesión) — [callback.get.ts L49-L61](apps/web/server/routes/auth/callback.get.ts); [session-store.ts L26-L31](apps/web/server/utils/session-store.ts); [session-clear.ts L23-L26](apps/web/server/utils/session-clear.ts).
- Timeouts: `IDLE_SECONDS = 30*60`, `ABSOLUTE_SECONDS = 8*60*60`; TTL = mín(inactividad, absoluto restante) — [session-store.ts L5-L6, L21-L24](apps/web/server/utils/session-store.ts). Cookie `maxAge` 8 h — [nuxt.config.ts L124-L128](apps/web/nuxt.config.ts).
- Cookie: `__Host-gchub-session`, `secure: true`, `sameSite: 'lax'`, `httpOnly: true`, `path: '/'` — [nuxt.config.ts L125-L127](apps/web/nuxt.config.ts). Dev la cambia a `gchub-session` sin Secure — [.env.example L30-L32](.env.example).
- Refresh: renueva 60 s antes de expirar el access token; re-lee roles del IdP; `invalid_grant` destruye la sesión; otro error devuelve 502 — [session-refresh.ts L17-L39](apps/web/server/utils/session-refresh.ts). El SID no rota en el refresh (mismo `sid`, `updateServerSession` con `XX`) — [session-store.ts L47-L51](apps/web/server/utils/session-store.ts).
- Middleware de sesión: deny by default en todo `/api`; roles y permisos salen de la sesión del servidor, no de la cookie; sesión revocada → 401 y `session_revoked` — [apps/web/server/middleware/01.auth.ts L20-L62](apps/web/server/middleware/01.auth.ts). Única ruta pública: `GET/HEAD /api/_auth/session` — L11-L12.
- Logout `POST /auth/logout`: destruye la sesión Valkey, borra la cookie, devuelve URL de `end_session` con `id_token_hint` — [logout.post.ts L9-L37](apps/web/server/routes/auth/logout.post.ts). Hook `clear` destruye la sesión servidor también en el `DELETE` del módulo — [server/plugins/session-clear.ts](apps/web/server/plugins/session-clear.ts).
- HTTP plano al IdP solo con bandera explícita y host local — [shared/auth/local-dev-host.ts L17-L19](apps/web/shared/auth/local-dev-host.ts); [server/utils/oidc.ts L7-L18](apps/web/server/utils/oidc.ts).
- Tests: `session-cookie.spec.ts`, `session-clear.spec.ts`, `api.spec.ts`, `origin.spec.ts` en [apps/web/server/tests/](apps/web/server/tests); `local-dev-host.spec.ts`, `return-to.spec.ts`, `permissions.spec.ts` en [apps/web/shared/auth/](apps/web/shared/auth). Smoke: login PKCE de 3 roles, cookie HttpOnly, `/api/_auth/session` no expone `sid` — [scripts/smoke-test.sh L59-L65](scripts/smoke-test.sh).

### Inferences
- No existe endpoint de back-channel ni front-channel logout (rutas de `server/routes/auth`: solo `login.get.ts`, `callback.get.ts`, `logout.post.ts`). Una desactivación en el IdP tarda hasta 1 vida del access token + margen en tener efecto (documentado en session-refresh.ts L13-L14).
- La cookie sellada guarda `name` y `email` del usuario (callback L62-L67); no es un token, pero es dato personal en el cliente (sellado).
- El secreto que sella la cookie es `NUXT_APP_SECRET`, reutilizado (vía HKDF) para la clave de los códigos de exportación — [tower-export-code.ts L32-L40](apps/web/layers/tower/server/utils/tower-export-code.ts).

### Gaps
- Sin back-channel logout, sin verificación de `amr`/`acr` (MFA), sin límite de sesiones concurrentes por usuario (solo SSE, ver §6), sin rotación de SID en refresh.
- La configuración real de Entra ID (MFA, acceso condicional) no está en el repo.

## 4. Autorización

### Takeaway
Matriz única rol→permiso con deny by default; `requirePermission` como primera instrucción; alcance por punto con 404 y evento `scope_denied`; recursos globales exigen alcance total (403). Un test de cobertura obliga a una fila por handler y genera 401/403/404/400/ok/privacidad.

### Cited Findings
- 12 permisos; `viewer` ⊂ `analyst` ⊂ `admin`; roles desconocidos no dan nada; `Map` evita `__proto__` — [apps/web/shared/auth/permissions.ts L3-L50](apps/web/shared/auth/permissions.ts).
- `requirePermission`: 401 sin sesión, 403 sin permiso con log `permission_denied` — [apps/web/server/utils/authz.ts L19-L28](apps/web/server/utils/authz.ts).
- `pointScope` (P9 > semilla > `NUXT_TOWER_DEFAULT_SCOPE`), `requireFullScope` 403 con `scope_denied`; re-chequeo de alcance justo antes del commit (`requirePointInScopeNow`) → 404 — [layers/tower/server/utils/tower-data.ts L260-L300, L724-L737](apps/web/layers/tower/server/utils/tower-data.ts).
- Producción: el servidor no arranca con `NUXT_TOWER_DEFAULT_SCOPE=all` — [layers/tower/server/plugins/tower-guard.ts L22-L25](apps/web/layers/tower/server/plugins/tower-guard.ts).
- Tabla de casos: 59 filas `file:` en [layers/tower/server/tests/handlers.cases.ts](apps/web/layers/tower/server/tests/handlers.cases.ts); regla y proceso en [apps/web/AGENTS.md L133-L155](apps/web/AGENTS.md); ADR 0014.
- Test de alcance: [layers/tower/server/tests/scope.spec.ts](apps/web/layers/tower/server/tests/scope.spec.ts). Smoke: permisos por rol — [smoke-test.sh L67-L76](scripts/smoke-test.sh).
- UI: `useCan()` oculta acciones; el servidor también comprueba — [05_roles_permisos.md L46](docs/dashboards/tower/05_roles_permisos.md).
- PTZ: un usuario por cámara, bloqueo de 300 s, 423 con el dueño — [layers/tower/server/utils/tower-ptz.ts L1-L18](apps/web/layers/tower/server/utils/tower-ptz.ts).

### Inferences
- La autorización es fuerte a nivel de aplicación. Los roles se mapean desde el claim `roles` del IdP (`rolesFrom`, [session-refresh.ts L7-L10](apps/web/server/utils/session-refresh.ts)); la gobernanza de quién recibe cada rol está fuera del repo.
- `tower-evidence:preserve` y `tower-users:admin` solo para `admin`; no hay segunda aprobación (ADR 0028 pendiente de "2 personas").

### Gaps
- No hay separación entre administrador de plataforma y auditor (el mismo `admin` asigna alcances y lee la auditoría).

## 5. Validación, errores, correlación, logs de seguridad y auditoría

### Takeaway
Zod estricto en las entradas, `noQuerySchema` en handlers sin parámetros, límites de cuerpo antes de leer, cuerpo de error genérico con `correlationId`, logs JSON de seguridad con 18 acciones, y auditoría durable en SQL Server con DENY UPDATE/DELETE para el login de la aplicación.

### Cited Findings
- Reglas: Zod con `readValidatedBody`/`getValidatedQuery`/`getValidatedRouterParams`; todo handler valida su query — [apps/web/AGENTS.md L49-L50](apps/web/AGENTS.md). Contrato borde–nube: todo esquema `z.strictObject` — [ADR 0018 L95](docs/adr/0018-protocolo-borde-nube.md).
- Body limit: 411 con `Transfer-Encoding`, 413 sobre el límite por ruta (1 MB por defecto; evidencia 500 MB; snapshot 1 MiB; relay 16 KiB; WHEP 32 KiB) — [server/utils/body-limit.ts L14-L48](apps/web/server/utils/body-limit.ts); [middleware/00.body-limit.ts](apps/web/server/middleware/00.body-limit.ts); test [body-limit.spec.ts](apps/web/server/tests/body-limit.spec.ts).
- Error handler: estado, mensaje genérico (regex de mensaje seguro), `correlationId`; sin stack, sin URL, sin `data` en errores de validación; 5xx se registra con solo frames de stack — [apps/web/server/error-handler.ts L19-L114](apps/web/server/error-handler.ts); ADR 0023; test [errors.spec.ts](apps/web/server/tests/errors.spec.ts).
- ID de correlación: UUID del servidor, ignora `X-Request-Id` del cliente — [server/utils/request-id.ts L14-L28](apps/web/server/utils/request-id.ts); [plugins/request-id.ts](apps/web/server/plugins/request-id.ts).
- `logSecurity`: JSON a stdout con `type: 'security'`, acción, `requestId`, método, ruta; acciones: `login_success`, `login_failed`, `logout`, `unauthenticated`, `permission_denied`, `scope_denied`, `origin_rejected`, `session_revoked`, `rate_limited`, `edge_auth_failed`, `edge_evidence_rejected`, `relay_auth_failed`, `relay_access_denied`, `edge_snapshot_rejected`, `request_body_rejected`, `edge_storage_quota_exceeded`, `edge_release_point_mismatch`, `edge_release_artifact_mismatch` — [server/utils/security-log.ts L4-L35](apps/web/server/utils/security-log.ts).
- Auditoría: `audit()` confirma en SQL en la misma transacción que la acción; para PTZ, video y evidencia la auditoría se confirma antes del efecto; `auditDenied` registra rechazos; deduplicación de "denied" por usuario/acción/minuto — [tower-data.ts L743-L792](apps/web/layers/tower/server/utils/tower-data.ts).
- DB: `GRANT SELECT, INSERT, UPDATE, DELETE ON SCHEMA::tower TO tower_app` + `DENY UPDATE, DELETE` sobre `audit_entry` y `evidence_export` — [server/database/migrations/0002_tower_schema.ts L12, L57-L58](apps/web/server/database/migrations/0002_tower_schema.ts); original en [0001_ola1_initial.ts L594-L597](apps/web/server/database/migrations/0001_ola1_initial.ts).
- Test: "inserts and reads the audit, but cannot update or delete it"; "inserts an export record, but cannot update or delete it" — [server/database/tests/privileges.db.spec.ts L78, L95](apps/web/server/database/tests/privileges.db.spec.ts).
- Memoria: P9 muestra hasta `AUDIT_MAX` 5.000 entradas; la BD guarda todas — ADR 0025 Pendiente.

### Inferences
- La auditoría es "solo inserción" para `tower_app`, pero `gchub_owner`/`db_owner` puede modificarla. No se vio cadena de hash, firma ni exportación a almacenamiento inmutable (no se buscó de forma exhaustiva).
- Los logs de seguridad van a stdout; no hay destino central (SIEM, Log Analytics) en el repo.

### Gaps
- Sin retención definida para los logs de seguridad ni de auditoría.

## 6. Cabeceras, CSP, CSRF, rate limit y SSE

### Takeaway
`nuxt-security` con CSP por nonce y `strict-dynamic`, `script-src-attr 'none'`, `frame-ancestors 'none'`, HSTS 2 años con preload en producción, COOP, XFO DENY. CSRF por verificación de `Origin`/`Sec-Fetch-Site`. Rate limit propio con Valkey por IP y ventana fija; falla abierto si Valkey cae. SSE limitado a 5 streams por usuario y 5 min.

### Cited Findings
- CSP: `default-src 'self'`; `script-src 'self' 'nonce-{{nonce}}' 'strict-dynamic'`; `script-src-attr 'none'`; `style-src 'self' 'unsafe-inline'`; `img-src 'self' data:`; `connect-src 'self'` (prod); `object-src 'none'`; `base-uri 'none'`; `frame-ancestors 'none'`; `form-action 'self'`; `upgrade-insecure-requests` en prod — [apps/web/nuxt.config.ts L132-L150](apps/web/nuxt.config.ts).
- HSTS `maxAge: 63072000, includeSubdomains, preload` solo prod; `referrerPolicy: strict-origin-when-cross-origin`; COOP `same-origin`; `xFrameOptions: DENY`; `corsHandler: false`; `hidePoweredBy` — [nuxt.config.ts L134-L161](apps/web/nuxt.config.ts).
- Respuestas de error JSON con CSP `default-src 'none'`, `no-store`, `nosniff` — [error-handler.ts L105-L112](apps/web/server/error-handler.ts). `Cache-Control: no-store` en `/api/tower/*` — [layers/tower/server/middleware/tower-no-store.ts](apps/web/layers/tower/server/middleware/tower-no-store.ts).
- Sin islas, sin sourcemaps de servidor en prod, `/app/**` sin SSR — [nuxt.config.ts L29-L32, L57-L58](apps/web/nuxt.config.ts).
- CSRF: métodos no seguros en `/api` y `/auth` exigen `Origin == appOrigin` o `Sec-Fetch-Site: same-origin`; 403 y `origin_rejected` — [server/middleware/02.origin.ts L7-L22](apps/web/server/middleware/02.origin.ts); test [origin.spec.ts](apps/web/server/tests/origin.spec.ts); smoke [smoke-test.sh L78-L81](scripts/smoke-test.sh).
- Rate limit: buckets `auth` 20/min, `api` 300/min (configurable 300–5000, ADR 0031), `edge` 240/min por IP; ventana fija 60 s en Valkey; `Retry-After`; falla abierto si Valkey no responde — [server/utils/rate-limit.ts L1-L20](apps/web/server/utils/rate-limit.ts); [middleware/00.rate-limit.ts L8-L27](apps/web/server/middleware/00.rate-limit.ts). IP real: `X-Forwarded-For` solo desde `NUXT_TRUSTED_PROXIES` — [server/utils/client-ip.ts L7-L18](apps/web/server/utils/client-ip.ts). Test [rate-limit.spec.ts](apps/web/server/tests/rate-limit.spec.ts). ADR 0008.
- SSE `/api/tower/stream`: heartbeat 25 s, vida máx. 5 min, máx. 5 streams por usuario — [layers/tower/server/api/tower/stream.get.ts L7-L43](apps/web/layers/tower/server/api/tower/stream.get.ts).
- Smoke: CSP con nonce, XFO DENY, sin `X-Powered-By`, `../` sin sesión → 401 — [smoke-test.sh L50-L57](scripts/smoke-test.sh).

### Inferences
- `style-src 'unsafe-inline'` existe (permitido por AGENTS.md, que solo prohíbe en `script-src`).
- El rate limit es por IP; detrás del Application Gateway de BHP depende de configurar `NUXT_TRUSTED_PROXIES` correctamente.
- No se vio `Permissions-Policy` explícita en la config (puede venir por defecto de `nuxt-security`; no verificado).

### Gaps
- Sin bloqueo de cuenta por intentos fallidos (no aplica con OIDC; el IdP lo maneja).

## 7. Base de datos

### Takeaway
SQL Server (Azure SQL en prod) con Kysely/tedious. TLS siempre con verificación del certificado. Dos logins: owner (migraciones) y app (sin DDL). ESLint prohíbe SQL crudo fuera de migraciones. Un test de integración verifica la matriz de privilegios por tabla. La autenticación hoy es usuario/contraseña; Entra ID está "SIN VERIFICAR".

### Cited Findings
- `encrypt: true`, `trustServerCertificate: false`, CA opcional (dev) o CAs del sistema (Azure); sin opción para saltar la verificación — [apps/web/server/database/connection.ts L5-L7, L66-L80](apps/web/server/database/connection.ts).
- Autenticación `type: 'default'` (usuario/contraseña) — [connection.ts L76](apps/web/server/database/connection.ts); ADR 0030 "La conexión a SQL Server acepta hoy solo usuario y contraseña" — [L28](docs/adr/0030-nombres-de-bases-de-datos-y-aks.md).
- `propagateCreateError: true` evita ~150 logins fallidos por contraseña incorrecta — [connection.ts L69-L71](apps/web/server/database/connection.ts).
- ESLint: prohíbe `sql.raw|lit|id|ref|table`, `db.dynamic`, `CompiledQuery`, alias o destructuring de `sql`, acceso computado — [apps/web/eslint.config.mjs L19-L74, L126-L131](apps/web/eslint.config.mjs); test [server/tests/eslint-sql-rules.spec.ts](apps/web/server/tests/eslint-sql-rules.spec.ts). ESLint también impide que código de producción importe el harness de tests — [eslint.config.mjs L105-L115](apps/web/eslint.config.mjs).
- Las migraciones sí usan `sql.raw` con texto DDL fijo — [0002_tower_schema.ts L14-L16](apps/web/server/database/migrations/0002_tower_schema.ts).
- Matriz de privilegios: login app no es `db_owner`, sin `CREATE TABLE`, no ejecuta DDL, DML según `TABLE_PRIVILEGES`, audit insert-only, lee migraciones pero no las cambia — [server/database/tests/privileges.db.spec.ts L31-L139](apps/web/server/database/tests/privileges.db.spec.ts). Otras suites: `constraints`, `isolation`, `migrations`, `schema`, `counter` (`*.db.spec.ts`) en [server/database/tests/](apps/web/server/database/tests).
- `db-init` crea logins con contraseñas `[A-Za-z0-9]` y solo `GRANT CONNECT` — [infra/mssql/init-db.sql L74-L76](infra/mssql/init-db.sql); [.env.example L8-L17](.env.example).
- La app no migra; compara versión de esquema al iniciar — [apps/web/AGENTS.md L99](apps/web/AGENTS.md). En prod no arranca sin `NUXT_DATABASE_*` — [tower-guard.ts L12-L14](apps/web/layers/tower/server/plugins/tower-guard.ts).
- Base de tests `gchub_test` con logins propios que no abren `gchub` — [.env.example L15-L17](.env.example); AGENTS.md §9.

### Inferences
- El hardening de SQL es sólido en desarrollo. En producción falta: Entra ID (managed identity), private endpoint, TDE/CMK, auditoría de Azure SQL, que solo existen como propuesta en ADR 0030 §2.

### Gaps
- "La ejecución real del job `web-db` en CI aún no se vio" (ADR 0025 Pendiente).

## 8. Secretos y configuración

### Takeaway
Secretos solo en `runtimeConfig` privado (`NUXT_*`); `public` contiene solo `appOrigin`. Un script genera `.env` de desarrollo con `crypto.randomBytes`. En producción se propone Key Vault + Workload Identity + Secrets Store CSI (sin IaC).

### Cited Findings
- `runtimeConfig`: `valkeyUrl`, `database.*`, `oidc.*`, `tower.edge.uploadToken`, `relayHookSecret`, rutas de llaves (`cmdSigningKeyFile`, `releaseSigningKeyFile`, `certFile`, `keyFile`) en privado; `public: { appOrigin }` — [apps/web/nuxt.config.ts L60-L130](apps/web/nuxt.config.ts).
- `.env.example` sin valores reales; advierte "Production secrets come from the secrets manager" — [.env.example L1-L2](.env.example). Variables: `VALKEY_PASSWORD`, `MSSQL_*_PASSWORD` (5), `NUXT_APP_SECRET`, `NUXT_OIDC_CLIENT_SECRET`, `SIM_*` tokens.
- Generador: `randomBytes(24)` base64url; contraseñas SQL de 32 caracteres con `randomInt`; `NUXT_APP_SECRET: secret(48)` — [scripts/generate-dev-env.mjs L2, L10-L19, L72](scripts/generate-dev-env.mjs).
- Test de config con secreto aleatorio por ejecución — [server/tests/runtime-config.ts L6](apps/web/server/tests/runtime-config.ts).
- CI: TruffleHog — [.github/workflows/secrets.yml L24](.github/workflows/secrets.yml); Semgrep `p/secrets` — [sast.yml](.github/workflows/sast.yml).
- Prod propuesto: "Secretos y llaves de firma desde Key Vault, con Workload Identity y el driver Secrets Store CSI" — [ADR 0030 L73](docs/adr/0030-nombres-de-bases-de-datos-y-aks.md).

### Inferences
- `NUXT_APP_SECRET` cumple dos funciones (sellado de cookie y raíz HKDF de códigos de exportación); su rotación invalida sesiones y la verificación de códigos EXP anteriores.
- No hay procedimiento de rotación de secretos documentado.

### Gaps
- Sin IaC de Key Vault; sin política de rotación ni inventario de secretos de producción.

## 9. Borde–nube (contrato, ingesta, MQTT, MediaMTX, sesiones en vivo, PTZ)

### Takeaway
Todo el canal borde–nube existe solo en modo `sim` y el servidor se niega a arrancar con él en producción. MQTT 5 con mTLS (TLS 1.3, CN = punto, ACL por punto). Comandos y versiones firmados con Ed25519 (JWS EdDSA, `jti`, vencimiento, guarda anti-repetición). Las subidas HTTP del borde usan **un token bearer compartido** para todos los puntos; el relé usa Basic. La ingesta de producción no está diseñada (ADR pendiente).

### Cited Findings
- Rutas de máquina exactas (4): `PUT /api/edge/v1/evidence/<uuid>/<thumbnail|clip>`, `PUT /api/edge/v1/snapshots/<uuid>`, `POST /api/edge/v1/relay/auth`, `GET /api/edge/v1/releases/<uuid>/artifacts/<name>`; solo con modo `sim`; destino crudo = enrutado = normalizado — [apps/web/server/utils/machine-routes.ts L10-L93](apps/web/server/utils/machine-routes.ts); test [machine-routes.spec.ts](apps/web/server/tests/machine-routes.spec.ts).
- `requireEdgeUploader`: Bearer comparado en tiempo constante (SHA-256 + `timingSafeEqual`); 404 si el modo `sim` está apagado — [layers/tower/server/edge/auth.ts L13-L30](apps/web/layers/tower/server/edge/auth.ts). `requireRelayHook`: Basic `mediamtx:<secret>` — L32-L50.
- Token único para todos los puntos; el punto se declara en `X-Point-Id`; integridad por SHA-256 recibido por MQTT mTLS — [ADR 0020 L108](docs/adr/0020-fuente-unica-de-datos-y-almacen.md); hallazgo bajo 2 abierto — [ADR 0028 Pendiente](docs/adr/0028-actualizacion-del-borde.md).
- Mosquitto: listener 8883, `tls_version tlsv1.3`, `require_certificate true`, `use_identity_as_username true`, `message_size_limit 65536`, `max_queued_messages 2000` — [infra/sim/mosquitto.conf L8-L22](infra/sim/mosquitto.conf). ACL deny por defecto; nube lee todo y escribe solo `cmd/+/req` y `cfg/*`; borde solo su `%u` — [infra/sim/mosquitto.acl L1-L26](infra/sim/mosquitto.acl). Puerto publicado solo en `127.0.0.1:8883` — [infra/compose.sim.yaml L74-L75](infra/compose.sim.yaml). No se vio `crlfile` (sin revocación).
- PKI del simulador: certificados de 30 días, llaves 0600, un caso de certificado vencido para pruebas — [apps/simulator/src/edge/pki-init.ts L11-L34](apps/simulator/src/edge/pki-init.ts).
- Firma de comandos: JWS desacoplado `alg: EdDSA`, `typ: gchub-cmd+jws`, rechazo por firma, llave ajena y vencimiento; `ReplayGuard` — [packages/edge-contract/src/sign.spec.ts L2-L61](packages/edge-contract/src/sign.spec.ts). Llaves por ruta de archivo (`cmdSigningKeyFile`, `releaseSigningKeyFile`) — [nuxt.config.ts L98-L101](apps/web/nuxt.config.ts).
- MediaMTX relé: `authMethod: http` hacia el hook de la app; WebRTC sin STUN, candidato solo loopback — [infra/sim/media-relay.yml L5-L40](infra/sim/media-relay.yml). Sesiones de video: token `randomBytes(32)`, guardado como hash, comparación en tiempo constante, un lector por sesión, ligado al primer publicador — [layers/tower/server/edge/video.ts L60-L72](apps/web/layers/tower/server/edge/video.ts); SDP ≤ 32 768 caracteres ASCII — L24-L34; vida 20–300 s — [nuxt.config.ts L117-L118](apps/web/nuxt.config.ts).
- PTZ: bloqueo 300 s por cámara, timeout de comando 15 s — [tower-ptz.ts L1](apps/web/layers/tower/server/utils/tower-ptz.ts); [edge/ptz.ts L12](apps/web/layers/tower/server/edge/ptz.ts).
- Evidencia: cuota 10 GB, 507 al superarla, log `edge_storage_quota_exceeded` — [nuxt.config.ts L104-L107](apps/web/nuxt.config.ts).
- Relé y servidor de medios corren como root sin límites (pendiente) — [ADR 0019 L140](docs/adr/0019-video-en-vivo-por-webrtc-y-rele.md). En `compose.dev.yaml` el relé tiene `user: '65534:65534'` — [infra/compose.dev.yaml L35](infra/compose.dev.yaml) (posible desfase entre ADR y Compose; no verificado a fondo).
- Propuesta de producción: X.509 por borde con llave en TPM, EST, CRL, mTLS o token ligado a certificado en HTTPS, NTS — [docs/simulador/02_propuesta_protocolo_seguridad.md L111-L122](docs/simulador/02_propuesta_protocolo_seguridad.md); tabla de amenazas y controles — L124-L138; decisiones abiertas SIM-D1..D8 (incluye IEC 62443 nivel objetivo) — L140-L151.
- Ingesta de producción: requiere ADR con PKI, credencial por punto y retiro del bloqueo de `tower-guard.ts` — [ADR 0030 L117](docs/adr/0030-nombres-de-bases-de-datos-y-aks.md); RTSP sin TLS hoy — L110.

### Inferences
- En producción, hoy la aplicación no tiene fuente de datos: la ingesta está bloqueada (`tower-guard.ts` L26-L28). El diseño de seguridad del borde real sigue abierto.
- El token compartido de subida es la debilidad conocida más clara del canal HTTP del borde.

### Gaps
- Sin revocación de certificados de borde implementada; sin registro de dispositivos; identidad del borde con Entra ID por preguntar (ADR 0030 L121).

## 10. Infraestructura y contenedores

### Takeaway
Dockerfiles multi-etapa con base `node:24-alpine` fijada por digest, `USER node`, y etapa `runtime` sin npm/corepack/yarn. Compose de desarrollo publica puertos solo en 127.0.0.1, con `read_only`, `cap_drop: [ALL]`, `no-new-privileges`, límites de memoria y procesos en varios servicios. No hay IaC de producción (sin Terraform, Bicep, Helm ni manifiestos de Kubernetes). El despliegue está solo en ADR 0030 (Propuesta) y en un reporte HTML.

### Cited Findings
- Web Dockerfile: etapas `dev`, `migrate-deps`, `migrate`, `build`, `runtime`, todas `node:24-alpine@sha256:116b80...`; `pnpm install --frozen-lockfile --ignore-scripts`; runtime/migrate: `apk add --upgrade zlib libcrypto3 libssl3 busybox...` y `rm` de npm, npx, corepack; `USER node` — [apps/web/Dockerfile L6-L84](apps/web/Dockerfile). Simulador: igual base, `USER node` — [apps/simulator/Dockerfile L7-L29](apps/simulator/Dockerfile).
- Compose base: "Ports bind to 127.0.0.1 only"; ancla con `read_only`, `cap_drop: [ALL]`, `no-new-privileges`; Valkey `9.1.3-alpine@sha256`; SQL Server `2025-CU11@sha256` con `mem_limit`/`pids_limit`; IdP mock por digest — [infra/compose.yaml L1-L138](infra/compose.yaml). `mssql` y el init corren como `user: '0:0'` (L32).
- Web dev en `127.0.0.1:3100` — [infra/compose.dev.yaml L190](infra/compose.dev.yaml). Simulador: 8700, 8554, 8889, 8189/udp solo en 127.0.0.1; ONVIF 8720 no publicado — [infra/compose.sim.yaml L195-L198, L252-L256](infra/compose.sim.yaml).
- Producción propuesta: AKS de BHP, 1 réplica de `web` (`Recreate`), `valkey` y `mqtt` StatefulSet de 1, balanceadores internos, sin IP pública, imágenes del ACR por digest y firmadas con cosign, private endpoints — [ADR 0030 L60-L75](docs/adr/0030-nombres-de-bases-de-datos-y-aks.md). Flujos de firewall pedidos — L90-L103. Reporte para BHP — [docs/propuesta-despliegue-pov/index.html](docs/propuesta-despliegue-pov/index.html).
- `find` de `*.tf`, `*.bicep`, `Chart.yaml`, `kustomization.yaml`: sin resultados (búsqueda propia en la raíz).
- DHI (Docker Hardened Images) en producción pendiente — [ADR 0004 L30](docs/adr/0004-imagenes-de-contenedor.md).

### Inferences
- `web`, `mqtt` y `valkey` son puntos únicos de falla en el PoV (ADR 0030 L108, ARQ-12 parcial).
- Sin manifiestos de Kubernetes no hay `securityContext`, NetworkPolicy, PodSecurity ni límites de producción revisables.

### Gaps
- Sin IaC, sin configuración de WAF/Application Gateway, sin configuración de Defender for Cloud ni de TLS de Valkey en producción.

## 11. CI y cadena de suministro

### Takeaway
7 workflows con `permissions: {}` por defecto, actions fijadas por SHA, `harden-runner`, Semgrep (OWASP, secrets, TS, Dockerfile), TruffleHog, OSV-Scanner + `pnpm audit --audit-level high`, Grype (falla en high/critical) + SBOM CycloneDX, zizmor + actionlint, publicación a GHCR con cosign y provenance (condicional). pnpm con cuarentena de 7 días y políticas estrictas. No hay CODEOWNERS ni configuración de protección de rama en el repo. 5 excepciones OSV vencen en 2026-12-12 / 2026-12-16.

### Cited Findings
- `ci.yml`: jobs `changes`, `web`, `web-db`, `workspace-packages`; `permissions: {}`; harden-runner — [.github/workflows/ci.yml L8-L118](.github/workflows/ci.yml).
- `sast.yml`: Semgrep `1.183.0@sha256` con `--config p/owasp-top-ten p/secrets p/typescript p/dockerfile`, excluye `app/components/ui`; semanal + PR + push — [.github/workflows/sast.yml L1-L35](.github/workflows/sast.yml).
- `secrets.yml`: TruffleHog v3.99.8 por SHA — [secrets.yml L24](.github/workflows/secrets.yml).
- `dependencies.yml`: OSV-Scanner v2.7.0 y `pnpm audit --audit-level high`; semanal — [dependencies.yml L15-L49](.github/workflows/dependencies.yml).
- `containers.yml`: build, Grype `fail-build: true`, `severity-cutoff: high`, `only-fixed: true`, SBOM CycloneDX; diario (cron `43 6 * * *`); `publish` solo en push a `main` con `vars.PUBLISH_IMAGES == 'true'`, GHCR, `cosign sign`, `attest-build-provenance` — [containers.yml L8-L125](.github/workflows/containers.yml).
- `workflows-lint.yml`: zizmor y actionlint — [workflows-lint.yml](.github/workflows/workflows-lint.yml). `e2e.yml`: Playwright — [e2e.yml](.github/workflows/e2e.yml).
- pnpm: `minimumReleaseAge: 10080` (7 días) estricto, `trustPolicy: no-downgrade`, `blockExoticSubdeps`, `strictDepBuilds` con `allowBuilds` (esbuild sí, vue-demi no), `trustLockfile: false`, `verifyDepsBeforeRun: error` — [pnpm-workspace.yaml L7-L31](pnpm-workspace.yaml).
- Renovate: `pinGitHubActionDigests`, `docker:pinDigests`, `minimumReleaseAge: 7 days`, automerge solo parches de devDependencies, mayores de frameworks de seguridad con aprobación — [renovate.json](renovate.json).
- `osv-scanner.toml`: 9 excepciones; vencimientos: GHSA-vjh5-4x84-xrqp **2026-12-12**; GHSA-f3x9-2chm-73c8, GHSA-96x6-fvhx-49hg, GHSA-hf59-9xwc-2g4p **2026-12-16**; GHSA-3g3m-2fjr-6pw4, GHSA-g3hv-75wg-m249, GHSA-gcqx-w48m-w2h4 2027-02-10; GHSA-qxr8-q827-836c, GHSA-c859-jr93-m5j4 2027-03-02 — [osv-scanner.toml L6-L56](osv-scanner.toml).
- Flujo de git: `main` solo por PR, 1 aprobación humana distinta del autor, agente no aprueba ni fusiona — [AGENTS.md §4.1](AGENTS.md). `.github/` contiene solo `pull_request_template.md`, `scripts`, `workflows` (sin CODEOWNERS). La memoria del usuario indica que el CLI `gh` no ve el repositorio, así que la protección de rama real no se puede verificar desde aquí.

### Inferences
- La cadena de suministro es el área más madura. Faltan: CODEOWNERS, firma de commits, verificación de firma cosign en el despliegue (no hay despliegue), y el pipeline de Azure DevOps (ADR 0030 L118).

### Gaps
- Estado real de los workflows (verde/rojo) y reglas de protección de rama: no verificables desde el repo.

## 12. Privacidad

### Takeaway
Privacidad por diseño en la aplicación: sin campos por persona (con tests), franja de privacidad en todas las pantallas y reportes, motivo obligatorio para exportar/preservar, marca de agua con código EXP, destinatarios como listas cerradas de perfiles. Faltan la purga de retención de 60 días, la DPIA y la definición del método de anonimización.

### Cited Findings
- PR-1..PR-6 — [01_principios.md L9-L18](docs/dashboards/tower/01_principios.md).
- Sin campos por persona; destinatarios sin texto libre — [apps/web/AGENTS.md L181, L187](apps/web/AGENTS.md).
- Franja: [TowerPrivacyStrip.vue](apps/web/layers/tower/app/components/TowerPrivacyStrip.vue), PDF/XLSX y test [tower-report-files.spec.ts](apps/web/layers/tower/server/utils/tower-report-files.spec.ts).
- Exportación: motivo obligatorio; marca de agua generada en el navegador con código `EXP-<año>-<secuencia>` y código de verificación HMAC (HKDF de `NUXT_APP_SECRET`) — ADR 0021; [tower-export-code.ts L32-L81](apps/web/layers/tower/server/utils/tower-export-code.ts); `evidence_export` solo inserción (§5).
- Retención: "Purga de retención de 60 días (DAT-04, DAT-06): necesita un ADR propio, un rol con `DELETE` limitado y una entrada de auditoría por purga"; hoy solo se limpian archivos `.part` y no referenciados; "la carpeta crece hasta que exista la purga" — [ADR 0025, Pendiente](docs/adr/0025-sql-server-con-kysely-y-almacen-de-lectura.md). Smoke rechaza períodos de 61 días — [smoke-test.sh L88](scripts/smoke-test.sh).
- Preservación más allá de 60 días: permiso `tower-evidence:preserve` solo admin — [permissions.ts L30](apps/web/shared/auth/permissions.ts).
- Clasificación: los documentos llevan "Confidencial. Uso interno bajo el NDA con GC-HUB SpA." — p. ej. [05_privacidad_seguridad_ia.md L3](docs/requerimientos/ola1/05_privacidad_seguridad_ia.md). No hay esquema formal de clasificación de datos.
- Residencia: posible procesamiento fuera de Chile (US West 2) — [ADR 0030 L115](docs/adr/0030-nombres-de-bases-de-datos-y-aks.md).
- Propuesta para Power BI: esquema `report` con vistas sin datos por persona — [ADR 0030 L120](docs/adr/0030-nombres-de-bases-de-datos-y-aks.md).

### Inferences
- Los datos personales que sí guarda el sistema son de los operadores (sub, nombre, rol en auditoría y en la cookie sellada), no de los trabajadores observados.
- La anonimización real depende del borde, que no está en el repo.

### Gaps
- Sin DPIA, sin registro de actividades de tratamiento, sin política de retención de auditoría/logs, sin procedimiento de derechos del titular.

## 13. Respuesta a incidentes, respaldo, monitoreo, pentest, modelo de amenazas

### Takeaway
Ausentes como documentos operativos. Existe una tabla de amenazas del canal borde–nube y un registro de incidentes técnicos de negocio en la app (OPS-11). Respaldos, RPO/RTO, monitoreo/alertas, plan de respuesta a incidentes de seguridad y pentest: no hay documento ni configuración en el repo.

### Cited Findings
- Modelo de amenazas parcial (solo borde–nube): [docs/simulador/02_propuesta_protocolo_seguridad.md L124-L138](docs/simulador/02_propuesta_protocolo_seguridad.md).
- Incidentes técnicos en la app: permiso `tower-incidents:write` (OPS-11) — [05_roles_permisos.md L29](docs/dashboards/tower/05_roles_permisos.md).
- Respaldos y recuperación (ARQ-12) pendientes: "punto de restauración de Azure SQL Database, RPO y RTO" — [ADR 0025 Pendiente](docs/adr/0025-sql-server-con-kysely-y-almacen-de-lectura.md). Requerimiento RTO 48 h / RPO 24 h — [matriz L125](docs/requerimientos/ola1/matriz_trazabilidad.csv). Respaldos ZRS/LRS propuestos — [ADR 0030 L58](docs/adr/0030-nombres-de-bases-de-datos-y-aks.md).
- Simulacro de falla de BD: `make db-e2e FAILURE_DRILL=1` detiene `mssql` 60 s durante la ingesta — [AGENTS.md §3](AGENTS.md); [scripts/db-e2e.sh](scripts/db-e2e.sh).
- Health: `/api/health` reporta `web`, `cache`, `db` (requiere sesión) — [smoke-test.sh L75-L76](scripts/smoke-test.sh).
- Requerimientos sin implementación visible: ARQ-11 observabilidad central, OPS-03 monitoreo proactivo, OPS-11 brechas, OPS-23 continuidad — [matriz L116, L178, L186, L198](docs/requerimientos/ola1/matriz_trazabilidad.csv).
- Revisión de seguridad por agente: subagente `security-reviewer` y AGENTS.md §5.10 (revisión por cambio, no pentest).

### Inferences
- La práctica de seguridad está centrada en el desarrollo (shift-left); la operación segura (detectar, responder, recuperar) no está documentada.

### Gaps
- Sin plan de respuesta a incidentes, sin runbooks, sin alertas sobre los eventos `logSecurity`, sin plan de pentest, sin modelo de amenazas de la aplicación web completa.

## 14. IA

### Takeaway
No hay código de IA ni de LLM en la aplicación. ADR 0013 retiró el servicio de IA; su "Pendiente" de IA sigue abierto. AGENTS.md §5.9 tiene reglas para funciones LLM futuras. Los requerimientos IA-01..IA-13 (13 filas) están en la matriz; IA-03 (TBD-12) e IA-07 (TBD-17) por definir.

### Cited Findings
- ADR 0013 retira `services/ia/`, `packages/ia-client/` y el token exchange; Pendiente: un ADR nuevo debe definir dónde corre la IA, la cola y la autenticación entre servicios — [docs/adr/0013-retiro-postgresql-y-servicio-ia.md L20-L57](docs/adr/0013-retiro-postgresql-y-servicio-ia.md). Nota: "El punto de IA sigue pendiente" — L3.
- Búsqueda de `openai|anthropic|langchain|ollama|onnx|tensorflow|torch|yolo|llm` en `apps/` y `packages/`: solo coincidencias falsas (p. ej. `llM` en [map.spec.ts L82](apps/web/layers/tower/server/edge/map.spec.ts)); ningún SDK de modelos.
- Reglas futuras: salida del modelo como dato no confiable con esquema, sin ejecutar ni renderizar como HTML, sin secretos en prompts, herramientas con permisos del usuario, límites de tokens/timeout/cuota, claves solo en servidor — [AGENTS.md §5.9](AGENTS.md).
- IA en el borde (detección) existe solo simulada; "IA sugiere, una persona decide" (IA-13, RH-1..RH-4) — [01_principios.md L20-L27](docs/dashboards/tower/01_principios.md). Smoke: "Módulo Análisis IA retirado (404)" — [smoke-test.sh L74](scripts/smoke-test.sh).
- IA-01..IA-13 — [matriz L163-L175](docs/requerimientos/ola1/matriz_trazabilidad.csv).

### Inferences
- Los riesgos de IA del proyecto están en el borde (visión computacional) y en el ciclo de vida de modelos (IA-05, IA-09, IA-11), no en LLM. Ningún control de modelos (versión, firma, procedencia) existe aún, salvo la firma de versiones del borde (ADR 0028).

### Gaps
- Sin AI Risk Assessment (IA-02), sin model card ni registro de modelos.

## 15. Brechas visibles en el repositorio

### Takeaway
Las brechas se concentran en producción y operación, no en el código de la aplicación.

### Cited Findings
- **Excepciones OSV que vencen pronto**: GHSA-vjh5-4x84-xrqp el 2026-12-12; GHSA-f3x9-2chm-73c8, GHSA-96x6-fvhx-49hg, GHSA-hf59-9xwc-2g4p el 2026-12-16 — [osv-scanner.toml L9, L33, L38, L43](osv-scanner.toml). Al vencer, el job `osv-scanner` falla.
- **MFA no verificado por la app** (SEG-02): sin `acr_values` ni comprobación de `amr` — [login.get.ts L29-L36](apps/web/server/routes/auth/login.get.ts); [callback.get.ts L38-L47](apps/web/server/routes/auth/callback.get.ts).
- **Sin back-channel logout**; revocación en el IdP tarda hasta la vida de un access token — [session-refresh.ts L12-L16](apps/web/server/utils/session-refresh.ts).
- **Rate limit falla abierto** si Valkey cae — [00.rate-limit.ts L19-L22](apps/web/server/middleware/00.rate-limit.ts).
- **Token de subida del borde compartido** por todos los puntos; `X-Point-Id` declarado por el cliente — [ADR 0020 L108](docs/adr/0020-fuente-unica-de-datos-y-almacen.md); [ADR 0028 Pendiente](docs/adr/0028-actualizacion-del-borde.md).
- **Procedencia del catálogo de versiones** sin firma propia — [ADR 0028 Pendiente](docs/adr/0028-actualizacion-del-borde.md).
- **Ingesta de producción sin diseño** (PKI, credencial por punto) — [ADR 0030 L117](docs/adr/0030-nombres-de-bases-de-datos-y-aks.md).
- **Sin revocación de certificados** del borde en Mosquitto (sin `crlfile`) — [infra/sim/mosquitto.conf](infra/sim/mosquitto.conf); propuesta de CRL en [02_propuesta_protocolo_seguridad.md L119](docs/simulador/02_propuesta_protocolo_seguridad.md).
- **RTSP sin TLS** entre borde y relé — [ADR 0030 L110](docs/adr/0030-nombres-de-bases-de-datos-y-aks.md).
- **Relé de medios como root** (según ADR 0019 L140; Compose dev muestra `user: 65534`, revisar).
- **BD con usuario/contraseña**; Entra ID "SIN VERIFICAR" — [connection.ts L76](apps/web/server/database/connection.ts); [ADR 0025 Pendiente](docs/adr/0025-sql-server-con-kysely-y-almacen-de-lectura.md).
- **Valkey sin TLS** en dev (`redis://`) y sin decisión de TLS en prod — [compose.dev.yaml L128](infra/compose.dev.yaml).
- **Cifrado en reposo (AES-256)** sin configuración en el repo (SEG-03).
- **Purga de 60 días no implementada** (DAT-04, DAT-06) — [ADR 0025 Pendiente](docs/adr/0025-sql-server-con-kysely-y-almacen-de-lectura.md).
- **Respaldos, RPO/RTO, continuidad** no definidos (ARQ-12, ARQ-20, OPS-23) — ADR 0025 Pendiente.
- **Sin IaC** (Terraform/Bicep/Helm/K8s) ni pipeline de despliegue; migraciones en pipeline pendientes — ADR 0025 Pendiente; ADR 0030 L118.
- **Sin observabilidad central ni alertas** de eventos de seguridad (ARQ-11, OPS-03).
- **Sin plan de respuesta a incidentes, pentest ni modelo de amenazas** de la aplicación completa.
- **Sin DPIA, AI Risk Assessment, documento de estándares H0, TPCRM** (PRI-06, IA-02, SEG-08, SEG-05).
- **TBD-04 anonimización** abierto; plazo H0 "estándares, 4-dic" (hoy) — [10_por_definir_y_diferencias.md](docs/requerimientos/ola1/10_por_definir_y_diferencias.md).
- **Residencia de datos** (US West 2 vs Chile) por resolver — [ADR 0030 L115](docs/adr/0030-nombres-de-bases-de-datos-y-aks.md).
- **Puntos únicos de falla**: `web`, `mqtt`, `valkey` con 1 réplica — [ADR 0030 L108](docs/adr/0030-nombres-de-bases-de-datos-y-aks.md).
- **Colas globales sin cuota por usuario**; cuarentena de mensajes solo en log — [ADR 0025 Pendiente](docs/adr/0025-sql-server-con-kysely-y-almacen-de-lectura.md).
- **Aprobación de 2 personas** para versiones del borde pendiente; cosign/ACR pendiente — [ADR 0028 Pendiente](docs/adr/0028-actualizacion-del-borde.md).
- **DHI en producción** pendiente — [ADR 0004 L30](docs/adr/0004-imagenes-de-contenedor.md).
- **Sin CODEOWNERS**; protección de rama no verificable desde el repo.
- **ADR 0019, 0024, 0030 en estado "Propuesta"**; ADR 0018 pendiente de aprobación de BHP Technology.

### Inferences
- Los controles de aplicación (authn, authz, validación, errores, CSP, CSRF, SQL) están implementados y probados. El riesgo residual está en la frontera de producción: identidad del borde, infraestructura, operación y cumplimiento documental.

### Gaps
- No se leyeron todos los handlers ni todas las líneas de los ADR largos (0018, 0019, 0025). No se ejecutó ningún test. No se verificó el estado del CI ni la configuración de GitHub (rulesets).

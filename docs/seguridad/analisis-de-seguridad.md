# GC-HUB protege bien el código; falta producción

GC-HUB tiene controles de aplicación por encima de la media. El BFF OIDC, la autorización por punto, la validación con Zod, el SQL parametrizado, la CSP con nonce y la cadena de suministro están implementados. Además, tienen tests que fallan si alguien los rompe. El riesgo real está en otra parte: en la frontera de producción. Esa frontera incluye la identidad del borde, la infraestructura de Azure, la operación (detectar, responder, recuperar) y el cumplimiento documental (DPIA, DPA, estándares H0, residencia de datos). El despliegue de producción no está decidido: ADR 0030 está en estado "Propuesta" y el repositorio no tiene IaC. Por eso, la mayoría de las brechas son "Falta", no "Parcial". Hay dos plazos inmediatos. Primero, 4 excepciones de `osv-scanner.toml` vencen el 2026-12-12 y el 2026-12-16. Segundo, la entrega H0 de estándares (SEG-08, TBD-04) vence antes del 31-12-2026. Una corrección importante: la Ley 21.719 no entró en vigencia el 1-12-2026. La Ley 21.855 la posterga al 15-10-2027, según fuentes secundarias que coinciden. Hasta esa fecha rige la Ley 19.628. Aun así, el contrato con BHP durará más allá de esa fecha, así que el diseño debe cumplir la Ley 21.719 desde ahora.

Fuentes: las notas `repo_inventory.md` son la fuente de verdad sobre el repositorio (rama `test/e2e-playwright`, 2026-12-04). Las citas de archivo usan la forma `ruta L<línea>`. Las otras 5 notas son fuentes externas y se citan con su URL. Ningún test se ejecutó para este informe.

---

## 1. Resumen ejecutivo: 10 prioridades por riesgo para este proyecto

El orden refleja el riesgo para GC-HUB, no una lista genérica. Las prioridades 1 y 2 tienen plazo en diciembre de 2026. Las prioridades 3 a 8 bloquean la salida a producción. Las prioridades 9 y 10 reducen riesgos que ya existen hoy en el repositorio.

| # | Prioridad | Por qué ahora | Plazo |
| --- | --- | --- | --- |
| 1 | Resolver las 4 excepciones OSV que vencen (GHSA-vjh5-4x84-xrqp el 2026-12-12; GHSA-f3x9-2chm-73c8, GHSA-96x6-fvhx-49hg y GHSA-hf59-9xwc-2g4p el 2026-12-16) | Al vencer, el job `osv-scanner` falla y bloquea los pull requests (`osv-scanner.toml` L6-L56). GHSA-f3x9-2chm-73c8 es el bypass de `routeRules` con `%2F` que Nuxt 4.6.4 corrige ([GHSA-f3x9-2chm-73c8](https://github.com/advisories/GHSA-f3x9-2chm-73c8)). El lockfile ya resuelve Nuxt 4.6.4, pero OSV sigue detectando los 3 avisos de Nuxt por la rama 3.x, que no tiene versión corregida: renueva las excepciones con un motivo nuevo (`AGENTS.md` §7, regla 5). | Antes del 2026-12-12 |
| 2 | Entregar los estándares H0 (SEG-08) y el método de anonimización (PRI-01, PRI-02, TBD-04) | El repositorio no tiene esos documentos (`repo_inventory.md` §1). El plazo H0 figura como "4-dic" y antes del 31-12-2026 (`docs/requerimientos/ola1/10_por_definir_y_diferencias.md` L71, L82). | Antes del 31-12-2026 |
| 3 | Diseñar la identidad del borde de producción: credencial por punto, PKI, revocación | Hoy un solo token bearer sirve a todos los puntos y el punto se declara en `X-Point-Id` (ADR 0020 L108). Mosquitto no tiene `crlfile`. La ingesta de producción no tiene diseño (ADR 0030 L117). | Antes de producción |
| 4 | Hacer la DPIA, el DPA (art. 15 bis) y decidir la residencia de datos | PRI-06 y PRI-07 sin evidencia. ADR 0030 L115 detecta cómputo en US West 2. La Ley 21.719 exige DPIA para tecnología de alto riesgo y contrato de encargado ([DO 2024](https://www.diariooficial.interior.gob.cl/publicaciones/2024/12/13/44023/01/2583630.pdf)). | Antes de producción |
| 5 | Verificar MFA en el BFF (`acr`/`amr`) y agregar back-channel logout y terminación administrativa de sesiones | SEG-02 pide MFA. El BFF no pide ni verifica `acr`/`amr` (`apps/web/server/routes/auth/login.get.ts` L29-L36). ASVS 6.3.3 y 6.8.4 lo exigen en L2 ([ASVS V6](https://raw.githubusercontent.com/OWASP/ASVS/master/5.0/en/0x15-V6-Authentication.md)). | Antes de producción |
| 6 | Escribir la IaC de Azure con Entra ID para SQL, private endpoint, Key Vault y Valkey con TLS y ACL | La conexión a SQL usa usuario y contraseña (`apps/web/server/database/connection.ts` L76). Valkey usa `redis://` en desarrollo y no tiene decisión de TLS en producción. Microsoft pide managed identity ([Azure SQL security playbook](https://learn.microsoft.com/en-us/azure/azure-sql/database/security-best-practice)). | Antes de producción |
| 7 | Hacer la auditoría inviolable y centralizar los logs de seguridad | `gchub_owner` puede cambiar la auditoría sin rastro. `logSecurity` escribe solo en stdout (`repo_inventory.md` §5). Ledger append-only y almacenamiento inmutable detectan la manipulación ([Ledger overview](https://learn.microsoft.com/en-us/sql/relational-databases/security/ledger/ledger-overview)). | Antes de producción |
| 8 | Implementar la purga de 60 días y definir respaldos, RPO y RTO | DAT-04 y DAT-06 no están implementados; "la carpeta crece hasta que exista la purga" (ADR 0025, Pendiente). ARQ-20 pide RTO 48 h y RPO 24 h. | Antes de producción |
| 9 | Escribir el plan de respuesta a incidentes con plazos de horas | No hay plan ni runbook (`repo_inventory.md` §13). Si BHP es OIV, la alerta temprana a la ANCI vence en 3 h ([Cariola](https://www.cariola.cl/app/uploads/2025/03/Alerta-Legal_04.03.2025.pdf)). El encargado reporta toda vulneración al responsable ([DO 2024](https://www.diariooficial.interior.gob.cl/publicaciones/2024/12/13/44023/01/2583630.pdf)). | Antes de producción |
| 10 | Cerrar las brechas residuales del CI: CODEOWNERS (también sobre archivos de agentes), `harden-runner` en modo `block`, ruleset de `main` verificado | No hay CODEOWNERS. La protección de rama no se puede verificar desde el repositorio (`repo_inventory.md` §11). Los gusanos de 2026 plantan archivos `.claude/` y `AGENTS.md` ([Cloudsmith](https://cloudsmith.com/blog/evolution-of-shai-hulud-worms)). | Inmediato a 1 mes |

---

## 2. Contexto: qué protege GC-HUB y dónde está el riesgo

GC-HUB es la Torre de Control HSS de una faena de BHP en Chile. Las cámaras observan frentes de trabajo. Una IA en el borde detecta hallazgos de seguridad (EPP, zonas, celular). Una persona decide sobre cada hallazgo. El sistema guarda decisiones, auditoría y evidencia en SQL Server. Ningún dato real existe hoy: toda la información nace en el mundo simulado (`apps/simulator`). El canal borde–nube (MQTT 5 con mTLS, HTTPS, MediaMTX) corre solo en modo `sim`. En producción, `tower-guard.ts` impide arrancar con ese modo (`apps/web/layers/tower/server/plugins/tower-guard.ts` L26-L28). Por eso, hoy la aplicación de producción no tiene fuente de datos.

Esta distinción es importante para leer el informe. Un control del simulador (por ejemplo, mTLS con TLS 1.3 en `infra/sim/mosquitto.conf` L13-L14) prueba un diseño, no un control de producción. El borde real, la red de la faena, Entra ID y la infraestructura de Azure no están en el repositorio. Cada fila de las tablas indica si la evidencia es de desarrollo o de producción.

El dato más sensible del sistema no es el video. Es la combinación de video de trabajadores, decisiones humanas y evidencia exportada. Una imagen con el rostro difuminado puede seguir siendo un dato personal. La persona se identifica por contextura, EPP con número, turno, hora o punto (art. 2, [DO 2024](https://www.diariooficial.interior.gob.cl/publicaciones/2024/12/13/44023/01/2583630.pdf)). Además, el borde procesa el fotograma sin difuminar antes de anonimizarlo. Por eso el sistema es un tratamiento de datos personales de trabajadores, no de datos anónimos. Esta conclusión es una inferencia de las notas, no un dictamen.

---

## 3. Brechas por dominio

Cada control aparece en un solo dominio. Estado: **Bien** (implementado con evidencia), **Parcial** (implementado en parte o solo en desarrollo), **Falta** (sin evidencia en el repositorio).

### 3.1 Aplicación y BFF

| Control | Referencia externa | Estado en GC-HUB | Evidencia | Acción propuesta | Prioridad |
| --- | --- | --- | --- | --- | --- |
| Tokens OAuth solo en el servidor | ASVS 10.1.1 ([V10](https://raw.githubusercontent.com/OWASP/ASVS/master/5.0/en/0x19-V10-OAuth-and-OIDC.md)) | Bien | Tokens en Valkey bajo SID de 256 bits (`apps/web/server/utils/session-store.ts` L26-L31) | Mantener | — |
| PKCE S256, `state` y `nonce` de un solo uso | ASVS 10.1.2, 10.5.1; [RFC 9700](https://www.rfc-editor.org/rfc/rfc9700.html) §2.1.1 | Bien | `login.get.ts` L16-L36; `GETDEL` en `callback.get.ts` L17-L43 | Mantener | — |
| Sesión nueva en cada login | ASVS 7.2.4 ([V7](https://raw.githubusercontent.com/OWASP/ASVS/master/5.0/en/0x16-V7-Session-Management.md)) | Bien | `callback.get.ts` L49-L61; `session-clear.ts` L23-L26 | Mantener | — |
| Cookie `__Host-`, HttpOnly, Secure, SameSite | ASVS 3.3.1-3.3.4 ([V3](https://raw.githubusercontent.com/OWASP/ASVS/master/5.0/en/0x12-V3-Web-Frontend-Security.md)) | Bien | `apps/web/nuxt.config.ts` L124-L128 | Evaluar `SameSite=Strict` para la cookie de sesión, como recomienda RFC 10017 ([Datatracker](https://datatracker.ietf.org/doc/draft-ietf-oauth-browser-based-apps/)) | Baja |
| Timeouts documentados (30 min inactividad, 8 h absoluto) | ASVS 7.1.1, 7.3.1, 7.3.2; [OWASP Session Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html) | Bien | `session-store.ts` L5-L6; ADR 0002 | Confirmar que el tráfico SSE no renueva la inactividad | Baja |
| Verificación de MFA (`acr`/`amr`) | ASVS 6.3.3, 6.8.4, 10.3.4 | Falta | `login.get.ts` L29-L36 no pide `acr_values`; `callback.get.ts` L38-L47 no lee `amr` | Pedir `acr_values` y rechazar sesiones sin MFA. Si el IdP no entrega el claim, asumir fuerza mínima | Alta |
| Back-channel logout y terminación de todas las sesiones de un usuario | ASVS 7.4.2, 7.4.5, 7.6.1, 10.5.5 | Falta | Solo existen `login.get.ts`, `callback.get.ts`, `logout.post.ts`. La revocación en el IdP tarda una vida de access token (`session-refresh.ts` L12-L16) | Índice `user:{sub}` → SIDs en Valkey. Endpoint de back-channel logout que valida `logout+jwt`. Cerrar los streams SSE de la sesión revocada | Alta |
| Límite y vista de sesiones concurrentes | ASVS 7.1.2, 7.5.2 | Parcial | Solo SSE: 5 streams por usuario (`stream.get.ts` L7-L43) | Documentar la política. Usar el mismo índice de la fila anterior | Media |
| Autorización en cada handler, 404 fuera de alcance | ASVS 8.2.1, 8.2.2, 8.3.1 | Bien | `requirePermission` (`apps/web/server/utils/authz.ts` L19-L28); `requirePointInScopeNow` (`tower-data.ts` L724-L737); 59 filas en `handlers.cases.ts` | Mantener. Ver la fila de logs de decisiones en 3.6 | — |
| Separación entre administrador y auditor | ASVS 8.4.2 (L3); separación de funciones de SEG-02 | Falta | El mismo rol `admin` asigna alcances y lee la auditoría (`repo_inventory.md` §4) | Crear un rol `auditor` de solo lectura de auditoría. Quitar a `admin` la lectura de su propia auditoría | Media |
| Aprobación de 2 personas en flujos de alto valor | ASVS 2.3.5 (L3), 7.5.3 (L3) | Falta | `tower-evidence:preserve` y versiones del borde con un solo `admin` (ADR 0028, Pendiente) | Segunda aprobación para preservar evidencia y publicar versiones del borde | Media |
| Validación con Zod estricto y límites de cuerpo | ASVS 2.2.1, 4.2.1 | Bien | `apps/web/AGENTS.md` L49-L50; `body-limit.ts` L14-L48 (411 con `Transfer-Encoding`, 413 por ruta) | Mantener | — |
| Errores genéricos con ID de correlación | ASVS 16.5.1, 16.5.4 | Bien | `apps/web/server/error-handler.ts` L19-L114; el servidor ignora `X-Request-Id` del cliente (`request-id.ts` L14-L28) | Mantener | — |
| CSP con nonce y `strict-dynamic`, COOP, HSTS | ASVS 3.4.1, 3.4.3, 3.4.6, 3.4.8; [nuxt-security Strict CSP](https://nuxt-security.vercel.app/advanced/strict-csp) | Bien | `nuxt.config.ts` L132-L161 | Agregar `report-to` (ASVS 3.4.7, L3) y `Permissions-Policy` explícita | Baja |
| CSRF por `Origin` y `Sec-Fetch-Site` | ASVS 3.5.1-3.5.3; [OWASP CSRF Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Cross-Site_Request_Forgery_Prevention_Cheat_Sheet.html) | Bien | `apps/web/server/middleware/02.origin.ts` L7-L22 compara con `appOrigin` de la configuración | Mantener. Es más importante si BHP usa subdominios hermanos | — |
| Rate limit con proxies de confianza | ASVS 2.4.1, 4.1.3; [h3 request utils](https://h3.dev/utils/request) | Parcial | Buckets por IP; `X-Forwarded-For` solo desde `NUXT_TRUSTED_PROXIES` (`client-ip.ts` L7-L18). Falla abierto si Valkey cae (`00.rate-limit.ts` L19-L22) | Decidir y documentar fallo abierto o cerrado (OWASP A10:2025). Agregar un límite por `sub` en rutas autenticadas: en la red de BHP muchos usuarios comparten IP | Media |
| Sin islas, sin caché compartida | Advisories de Nuxt 2026 ([Nuxt blog](https://nuxt.com/blog/v4-5-security)) | Bien | `nuxt.config.ts` L29-L32, L57-L58; regla de AGENTS.md §6 | Verificar que `/__nuxt_island` responde 404 en el build de producción | Baja |
| Exportación XLSX sin inyección de fórmulas | ASVS 1.2.10 (L3) | Sin verificar | `tower-report-xlsx.ts` existe; las notas no revisan el escape | Anteponer comilla simple a celdas que empiezan con `=`, `+`, `-`, `@` | Baja |

### 3.2 Datos e infraestructura

| Control | Referencia externa | Estado en GC-HUB | Evidencia | Acción propuesta | Prioridad |
| --- | --- | --- | --- | --- | --- |
| SQL parametrizado y prohibición de SQL crudo | ASVS 1.2.4; avisos de Kysely 2026 ([GitLab: kysely](https://advisories.gitlab.com/pkg/npm/kysely)) | Bien | ESLint prohíbe `sql.raw`, `sql.lit`, `db.dynamic` y otros, con test (`apps/web/eslint.config.mjs` L19-L74; `eslint-sql-rules.spec.ts`) | Extender la regla a las rutas JSON (`.key()`, `.at()`) y a `CreateIndexBuilder.where()`, que compilan literales ([OSV GHSA-wmrf-hv6w-mr66](https://osv.dev/vulnerability/GHSA-wmrf-hv6w-mr66); [OSV GHSA-8cpq-38p9-67gx](https://osv.dev/vulnerability/GHSA-8cpq-38p9-67gx)) | Baja |
| Login de aplicación sin DDL, auditoría solo inserción | Mínimo privilegio; [Azure SQL playbook](https://learn.microsoft.com/en-us/azure/azure-sql/database/security-best-practice) | Bien | `DENY UPDATE, DELETE` (`0002_tower_schema.ts` L12, L57-L58); `privileges.db.spec.ts` L31-L139 | Mantener | — |
| TLS a la base de datos con verificación | SEG-03; [Connectivity settings](https://learn.microsoft.com/en-us/azure/azure-sql/database/connectivity-settings) | Bien | `encrypt: true`, `trustServerCertificate: false` (`connection.ts` L5-L7, L80) | Evaluar `encrypt: 'strict'` (TDS 8.0, TLS 1.3). Requiere confirmar la versión de tedious (ver §8) | Baja |
| Autenticación de la aplicación a Azure SQL con Entra ID | [Azure SQL playbook](https://learn.microsoft.com/en-us/azure/azure-sql/database/security-best-practice); política "Entra-only" ([Azure Policy](https://learn.microsoft.com/azure/azure-sql/database/authentication-azure-ad-only-authentication-policy)) | Falta | `type: 'default'` (`connection.ts` L76); ADR 0030 L28 | Soportar managed identity en `connection.ts`. Activar Entra-only y "Public network access: Disable" | Alta |
| Integridad de la auditoría frente al DBA | Ledger append-only ([Ledger overview](https://learn.microsoft.com/en-us/sql/relational-databases/security/ledger/ledger-overview)) | Falta | `gchub_owner` puede cambiar `tower.audit_entry` (`repo_inventory.md` §5) | Migrar `audit_entry` y `evidence_export` a tablas ledger append-only. Enviar los digests a blob inmutable. Probarlo antes en SQL Server 2025 en Docker | Alta |
| Cifrado en reposo (AES-256) | SEG-03; TDE por defecto en Azure SQL ([playbook](https://learn.microsoft.com/en-us/azure/azure-sql/database/security-best-practice)) | Falta | Sin IaC (`repo_inventory.md` §10) | Declarar TDE en la IaC. Evaluar claves del cliente (CMK) para separar dueño de datos y dueño de seguridad | Media |
| Valkey: ACL, TLS, versión de parche | [Valkey security](https://valkey.io/topics/security/); CVE de 2025-2026 ([Percona](https://www.percona.com/blog/security-advisory-a-series-of-cves-affecting-valkey/); [OSV CVE-2026-63639](https://osv.dev/vulnerability/CVE-2026-63639)) | Parcial | Imagen `9.1.3-alpine@sha256` (`infra/compose.yaml`); `redis://` sin TLS (`infra/compose.dev.yaml` L128); `VALKEY_PASSWORD` en `.env.example` | Usuario ACL con solo comandos de sesión y patrón de claves; usuario `default` desactivado; TLS en producción; subir a la última 9.1.x | Alta |
| Secretos en gestor de secretos, con rotación | ASVS 13.3.1, 13.3.4; [Key Vault rotation](https://learn.microsoft.com/azure/key-vault/secrets/tutorial-rotation) | Parcial | `runtimeConfig` privado (`nuxt.config.ts` L60-L130); Key Vault solo propuesto (ADR 0030 L73) | IaC de Key Vault con Workload Identity. Procedimiento de rotación. Separar la clave de la cookie de la raíz HKDF de los códigos EXP (hoy ambas usan `NUXT_APP_SECRET`, `tower-export-code.ts` L32-L40) | Media |
| Contenedores sin root, sin capacidades, solo lectura | [OWASP Docker Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Docker_Security_Cheat_Sheet.html) reglas 2-8 | Parcial | `USER node`, runtime sin npm (`apps/web/Dockerfile` L6-L84); `read_only`, `cap_drop: [ALL]`, `no-new-privileges` (`infra/compose.yaml`). `mssql` corre como `user: '0:0'` (L32) | Quitar `0:0` a `mssql`: la imagen corre sin root desde 2019 ([Microsoft](https://learn.microsoft.com/en-us/sql/linux/sql-server-linux-docker-container-security)). En AKS: `securityContext`, NetworkPolicy y PodSecurity | Media |
| Imágenes endurecidas en producción | ADR 0004 L30 | Falta | DHI pendiente | Decidir la base de producción en el ADR de despliegue | Baja |
| Red privada: sin IP pública, private endpoints | [Connectivity settings](https://learn.microsoft.com/en-us/azure/azure-sql/database/connectivity-settings) | Falta | Solo en ADR 0030 L60-L75 (Propuesta) | Llevar la propuesta a IaC revisable | Alta (incluida en la prioridad 6) |

### 3.3 Cadena de suministro y CI

| Control | Referencia externa | Estado en GC-HUB | Evidencia | Acción propuesta | Prioridad |
| --- | --- | --- | --- | --- | --- |
| Cuarentena de versiones y bloqueo de scripts | [pnpm supply-chain security](https://pnpm.io/supply-chain-security); [pnpm 11.0](https://pnpm.io/blog/releases/11.0) | Bien | `minimumReleaseAge: 10080`, `trustPolicy: no-downgrade`, `blockExoticSubdeps`, `strictDepBuilds`, `trustLockfile: false` (`pnpm-workspace.yaml` L7-L31) | Mantener. Revisar cada entrada de `allowBuilds`: pnpm no cubre `binding.gyp` ([Cloudsmith](https://cloudsmith.com/blog/evolution-of-shai-hulud-worms)) | — |
| Actions por SHA, `permissions: {}`, sin `pull_request_target` | [GitHub: SHA pinning policy](https://github.blog/changelog/2025-08-15-github-actions-policy-now-supports-blocking-and-sha-pinning-actions/); [CISA tj-actions](https://www.cisa.gov/news-events/alerts/2025/03/18/supply-chain-compromise-third-party-github-action-cve-2025-30066) | Bien | `.github/workflows/*.yml`; zizmor y actionlint (`workflows-lint.yml`) | Activar la política de organización "require SHA pinning" | Baja |
| SAST, secretos, dependencias, imágenes, SBOM | OWASP A03:2025 ([Top 10:2025](https://top10.owasp.org/2025)) | Bien | Semgrep (`sast.yml`), TruffleHog (`secrets.yml` L24), OSV y `pnpm audit` (`dependencies.yml`), Grype y CycloneDX (`containers.yml` L55-L60) | Mantener | — |
| Excepciones OSV vigentes | AGENTS.md §7 | Parcial | 4 vencen el 2026-12-12 y el 2026-12-16 (`osv-scanner.toml` L9, L33, L38, L43) | Ver prioridad 1 | Alta |
| Egress del runner en modo `block` | [StepSecurity Harden-Runner](https://docs.stepsecurity.io/github-actions/harden-runner); [CVE-2026-32946](https://nvd.nist.gov/vuln/detail/CVE-2026-32946) | Parcial | `harden-runner` presente (`ci.yml`); el modo audit es inferencia de las notas | Pasar a `block` con allowlist por job. Usar versión > 2.15.1 | Media |
| CODEOWNERS y ruleset de `main` | OpenSSF Scorecard Branch-Protection ([ossf/scorecard](https://github.com/ossf/scorecard)) | Falta | `.github/` sin CODEOWNERS. La regla de 1 aprobación existe en AGENTS.md §4.1, pero no se puede verificar en GitHub | CODEOWNERS sobre `.github/`, `pnpm-workspace.yaml`, `renovate.json`, `osv-scanner.toml` y archivos de agentes. Verificar el ruleset en la interfaz de GitHub | Alta |
| Archivos de agentes de IA como código ejecutable | [Check Point CVE-2025-59536](https://research.checkpoint.com/2026/rce-and-api-token-exfiltration-through-claude-code-project-files-cve-2025-59536/); [CSA](https://labs.cloudsecurityalliance.org/research/csa-research-note-agent-instruction-file-poisoning-20261027/) | Parcial | El repositorio tiene `AGENTS.md`, `CLAUDE.md`, `.claude/skills/` y el subagente `security-reviewer` | CODEOWNERS sobre `AGENTS.md`, `CLAUDE.md`, `apps/*/AGENTS.md`, `.claude/**`, `.mcp.json`, `.vscode/**`. Reforzar "no leas `.env`" con reglas `deny` del harness, no solo con instrucciones | Alta |
| Firma y procedencia de imágenes verificadas en el deploy | [actions/attest-build-provenance](https://github.com/actions/attest-build-provenance) | Parcial | `cosign sign` y provenance solo si `vars.PUBLISH_IMAGES == 'true'` (`containers.yml` L8-L125). Sin deploy | Verificar firma y procedencia en la admisión de AKS o en el pipeline de Azure DevOps (ADR 0030 L118) | Media |
| Auto-fusión de Renovate | Control de scripts de instalación ([Cloudsmith](https://cloudsmith.com/blog/evolution-of-shai-hulud-worms)) | Parcial | Solo parches de `devDependencies`, con cuarentena de 7 días (`renovate.json`) | Excluir de la auto-fusión todo paquete presente en `allowBuilds` | Baja |

### 3.4 Borde, MQTT y video

Todo este dominio existe hoy solo en el simulador. Las filas "Bien" describen el diseño probado en desarrollo, no un control de producción.

| Control | Referencia externa | Estado en GC-HUB | Evidencia | Acción propuesta | Prioridad |
| --- | --- | --- | --- | --- | --- |
| mTLS por dispositivo y ACL por punto en MQTT | [OASIS MQTT 5.0](https://docs.oasis-open.org/mqtt/mqtt/v5.0/os/mqtt-v5.0-os.html) §1.6; [EMQX checklist](https://docs.emqx.com/en/emqx/latest/access-control/security-checklist.html) | Parcial (solo simulador) | TLS 1.3, `require_certificate`, `use_identity_as_username` (`infra/sim/mosquitto.conf` L8-L22); ACL deny por defecto (`infra/sim/mosquitto.acl` L1-L26) | Llevar el mismo patrón al broker de producción. Si es Azure Event Grid MQTT, usar registro de clientes y topic spaces ([Azure](https://learn.microsoft.com/azure/event-grid/mqtt-client-certificate-authentication)) | Alta (prioridad 3) |
| Revocación de certificados del borde | OWASP IoT I1 ([OWASP IoT](https://owasp.org/www-project-internet-of-things/)) | Falta | Sin `crlfile`; CRL solo propuesta (`docs/simulador/02_propuesta_protocolo_seguridad.md` L119) | CRL u OCSP en el broker. Registro de dispositivos con baja inmediata | Alta (prioridad 3) |
| Credencial HTTPS por punto para la subida de evidencia | ASVS 8.2.2 aplicado a máquinas | Falta | Token compartido; `X-Point-Id` declarado por el cliente (ADR 0020 L108; ADR 0028, hallazgo bajo 2) | mTLS o token ligado al certificado del punto. El servidor deriva el punto de la credencial, no de una cabecera | Alta (prioridad 3) |
| Comandos y versiones firmados, anti-repetición | OWASP IoT I4; [ETSI EN 303 645](https://standards.iteh.ai/catalog/standards/sist/a9cbdb8b-3e14-4178-af7a-ded023baefe1/sist-en-303-645-v3-1-3-2024) 5.3 | Bien (diseño) | JWS EdDSA con `jti`, vencimiento y `ReplayGuard` (`packages/edge-contract/src/sign.spec.ts` L2-L61) | Guardar las claves de firma en HSM o Key Vault. Separar claves de software, modelos y zonas. Firmar el catálogo de versiones (ADR 0028, hallazgo bajo 3) | Media |
| Integridad de la evidencia desde el origen | [C2PA 2.2](https://c2pa.org/specifications/specifications/2.2/specs/C2PA_Specification.html) | Parcial | SHA-256 de la evidencia recibido por MQTT mTLS (ADR 0018) | El borde firma hash y metadatos (punto, cámara, hora, versión de modelo y de anonimización) con la clave del dispositivo, después de anonimizar | Media |
| MediaMTX: autenticación, superficie mínima, versión | [MediaMTX auth](https://mediamtx.org/docs/features/authentication); [MediaMTX advisories](https://github.com/bluenviron/mediamtx/security/advisories) | Parcial | `authMethod: http` hacia la aplicación; WebRTC sin STUN (`infra/sim/media-relay.yml` L5-L40); token de sesión de 32 bytes con hash (`video.ts` L60-L72) | Fijar una versión posterior a los avisos de oct-nov 2026 (CSRF en Control API, Crítico; bypass de playback, Alto). Desactivar RTMP, SRT, MoQ y `playback`. API, `metrics` y `pprof` solo en red interna | Alta |
| Relé y servidor de medios sin root | [OWASP Docker](https://cheatsheetseries.owasp.org/cheatsheets/Docker_Security_Cheat_Sheet.html) regla 2 | Sin verificar | ADR 0019 L140 dice root; `infra/compose.dev.yaml` L35 muestra `user: '65534:65534'` | Resolver la contradicción y actualizar ADR 0019 | Baja |
| RTSP cifrado entre borde y relé | MediaMTX recomienda cifrado o VPN ([docs](https://mediamtx.org/docs/features/authentication)) | Falta | RTSP sin TLS (ADR 0030 L110) | RTSPS o túnel iniciado por el borde. Quitar credenciales RTSP de los logs | Media |
| Segmentación de la red del punto (zonas y conductos) | SEG-06; IEC 62443 ([Cisco](https://cisco.com/c/en/us/td/docs/solutions/Verticals/IoT_Security_Lab/IEC62443_WP.pdf)); [NIST SP 800-82r3](https://csrc.nist.gov/pubs/sp/800/82/r3/final) | Parcial (solo simulador) | Redes Compose `site` y `cloud` (`infra/compose.sim.yaml`); nivel IEC 62443 abierto (SIM-D1..D8) | Definir con BHP las zonas: cámaras, borde, transporte, ingesta y web. Cámaras sin ruta a Internet. Solo conexiones salientes del borde | Media |
| Cámaras IP con fallas explotadas | CISA KEV: Hikvision ([CISA](https://www.cisa.gov/news-events/alerts/2021/09/28/rce-vulnerability-hikvision-cameras-cve-2021-36260)), Dahua ([SecurityWeek](https://www.securityweek.com/cisa-warns-of-exploited-vulnerabilities-impacting-dahua-products/amp/)) | Falta (fuera del repositorio) | Las cámaras no están elegidas (TBD-12) | Inventario de firmware contra KEV. Credenciales únicas por cámara. Sin UPnP, P2P ni Telnet | Media |
| Evasión del modelo de visión (parches, oclusión) | [Springer 2025](https://link.springer.com/article/10.1007/s10207-025-01067-3); [arXiv 2410.19863](https://arxiv.org/abs/2410.19863) | Parcial | Revisión humana de cada hallazgo (RH-1..RH-4, `01_principios.md` L20-L27) | Detectar oclusión o manipulación de cámara como evento de salud. Alertar caídas bruscas de detecciones por punto | Baja |

### 3.5 Privacidad, legal e IA

| Control | Referencia externa | Estado en GC-HUB | Evidencia | Acción propuesta | Prioridad |
| --- | --- | --- | --- | --- | --- |
| Sin datos por persona en la aplicación | Ley 21.719 art. 3 c (proporcionalidad) ([DO 2024](https://www.diariooficial.interior.gob.cl/publicaciones/2024/12/13/44023/01/2583630.pdf)); doctrina DT de control "accidental" ([ORD. 408/2025](https://dt.gob.cl/legislacion/1624/w3-article-127893.html)) | Bien | Tests de privacidad (`apps/web/AGENTS.md` L181); la ingesta rechaza `personId` (`edge-ingest.spec.ts` L141); smoke (`scripts/smoke-test.sh` L87) | Mantener. Es el control legal más valioso del proyecto | — |
| Uso preventivo, no disciplinario, y revisión humana | Ley 21.719 art. 8 bis (decisiones automatizadas) | Bien | `TowerPrivacyStrip.vue`; marca de agua en PDF y XLSX (ADR 0021); RH-1..RH-4 | Documentar estas salvaguardas como control en la DPIA | — |
| Método de anonimización declarado | PRI-01, PRI-02; art. 14 quinquies a ("seudonimización y cifrado") | Falta | Solo el contrato exige `anonymized: true` y `anonymizedAt: 'edge'` (`packages/edge-contract/src/messages.ts` L83-L84) | Documento del método: alcance, limitaciones, reversibilidad, riesgo de re-identificación, video en vivo | Alta (prioridad 2) |
| DPIA | PRI-06; art. 15 ter ([DO 2024](https://www.diariooficial.interior.gob.cl/publicaciones/2024/12/13/44023/01/2583630.pdf)) | Falta | Sin documento en `docs/` | DPIA antes de producción. Incluir re-identificación, falsos positivos y desvío hacia uso disciplinario. Actualizarla con cada detección nueva | Alta (prioridad 4) |
| Contrato de encargado (DPA) y subencargados | Art. 15 bis ([DO 2024](https://www.diariooficial.interior.gob.cl/publicaciones/2024/12/13/44023/01/2583630.pdf)) | Falta | Sin evidencia (organizacional) | DPA con BHP: objeto, finalidad, plazo de aviso de vulneraciones en horas, autorización escrita de Microsoft como subencargado, devolución o supresión al final | Alta (prioridad 4) |
| Residencia y transferencia internacional | PRI-09; arts. 27-28 | Falta | Cómputo en US West 2 (ADR 0030 L115); respaldos "nunca geo-redundante" (L58) | Región de Azure en Chile si cubre los servicios. Si no, cláusulas contractuales con garantías y autorización de BHP. Aplicar la política de Azure de residencia de datos ([Automated backups](https://learn.microsoft.com/en-us/azure/azure-sql/database/automated-backups-overview)) | Alta (prioridad 4) |
| Base para el RIOHS y la información a trabajadores | Doctrina DT ([ORD. 408/2025](https://dt.gob.cl/legislacion/1624/w3-article-127893.html)); art. 49 Ley 21.719 | Falta | Obligación de BHP o del contratista, no de GC-HUB | Entregar a BHP una ficha técnica: finalidad, puntos, analítica, retención, accesos, prohibición de uso disciplinario | Media |
| Detección de celular ligada a un peligro documentado | Proporcionalidad; DS 44 y MIPER ([DT](https://dt.gob.cl/portal/1626/w3-article-127643.html)) | Falta | Sin vínculo documentado entre detección y peligro | Ligar cada tipo de detección a un peligro de la MIPER. Limitar "uso de celular" a zonas donde es un peligro operacional | Media |
| Sin biometría ni reconocimiento de emociones | Art. 16 ter; Ley de IA de la UE art. 5(1)(f) ([texto](https://artificialintelligenceact.eu/article/5/)) | Bien (por diseño) | Sin código de IA; sin identificación de personas | Registrar en un ADR la prohibición de re-ID, reconocimiento facial, fatiga y emoción | Baja |
| Gobierno de modelos de visión | OWASP LLM03 y LLM04 por analogía ([OWASP GenAI](https://genai.owasp.org/llm-top-10/)); [Sigstore model-transparency](https://blog.sigstore.dev/model-transparency-v1.0) | Falta | Sin registro de modelos, sin firma de modelos, sin AI Risk Assessment (IA-02) | Firmar modelos (OpenSSF Model Signing) y verificarlos en cada carga. Model card con versión y datos de entrenamiento anonimizados | Media |
| Reglas para funciones LLM futuras | OWASP LLM Top 10 2025 ([OWASP GenAI](https://genai.owasp.org/llm-top-10/)) | Bien (reglas) | AGENTS.md §5.9; sin código de LLM (`repo_inventory.md` §14) | Aplicar las reglas cuando un ADR nuevo agregue IA (ADR 0013, Pendiente) | Baja |

### 3.6 Operación: incidentes, respaldos, monitoreo

| Control | Referencia externa | Estado en GC-HUB | Evidencia | Acción propuesta | Prioridad |
| --- | --- | --- | --- | --- | --- |
| Logs de seguridad estructurados | ASVS 16.2.4, 16.3.1, 16.3.2 ([V16](https://raw.githubusercontent.com/OWASP/ASVS/master/5.0/en/0x25-V16-Security-Logging-and-Error-Handling.md)) | Bien | 18 acciones en `logSecurity` (`apps/web/server/utils/security-log.ts` L4-L35) | Mantener | — |
| Logs enviados a un sistema separado, con alertas | ASVS 16.4.2, 16.4.3; [Sentinel Azure SQL connector](https://learn.microsoft.com/azure/sentinel/data-connectors/azure-sql-databases) | Falta | Solo stdout; ARQ-11 y OPS-03 sin implementación (`matriz_trazabilidad.csv` L116, L178) | Enviar logs a Log Analytics o Sentinel. Alertas sobre `edge_auth_failed`, `scope_denied` repetido, `rate_limited` y TLS antiguo | Alta (prioridad 7) |
| Registro de todas las decisiones de autorización y lecturas de datos sensibles | ASVS 16.3.2 (L3) | Parcial | `tower:read` en listas no se audita (`05_roles_permisos.md` L48). Login y logout van solo al log, no a la tabla | Auditar la visualización de clips y snapshots. Llevar login y logout a la auditoría durable | Media |
| Auditoría de Azure SQL y Defender for SQL | [Azure SQL Auditing](https://learn.microsoft.com/en-us/azure/azure-sql/database/auditing-overview) | Falta | Sin IaC | Auditing a blob con "protected append writes". Defender for SQL activo | Media |
| Respaldos, RPO 24 h y RTO 48 h | ARQ-12, ARQ-20; [Automated backups](https://learn.microsoft.com/en-us/azure/azure-sql/database/automated-backups-overview) | Falta | ADR 0025, Pendiente | PITR ≥ 7 días. LTR inmutable para evidencia preservada (solo LTR admite inmutabilidad). Bloqueo `CanNotDelete` sobre el servidor lógico. Prueba de restauración con resultado registrado | Alta (prioridad 8) |
| Purga de retención de 60 días auditada | DAT-04, DAT-06; art. 3 c | Falta | ADR 0025, Pendiente; el smoke rechaza períodos de 61 días (`smoke-test.sh` L88) | ADR de purga. Rol con `DELETE` limitado. Una entrada de auditoría por purga. Excluir lo preservado | Alta (prioridad 8) |
| Plan de respuesta a incidentes | Ley 21.663 art. 9 ([Cariola](https://www.cariola.cl/app/uploads/2025/03/Alerta-Legal_04.03.2025.pdf)); Ley 21.719 arts. 14 sexies y 15 bis | Falta | Sin plan ni runbook (`repo_inventory.md` §13) | Runbook con aviso a BHP en horas. Registro de cada vulneración (naturaleza, efectos, datos, titulares, medidas). Doble notificación ANCI y Agencia desde el 15-10-2027 | Alta (prioridad 9) |
| Simulacro de falla de la base de datos | Art. 14 quinquies c (restauración rápida) | Bien (desarrollo) | `make db-e2e FAILURE_DRILL=1` (`scripts/db-e2e.sh`) | Repetir el simulacro en el entorno de producción | — |
| Modelo de amenazas y pentest | Art. 14 quinquies d (verificación regular); OWASP A06:2025 | Parcial | Solo el canal borde–nube (`02_propuesta_protocolo_seguridad.md` L124-L138) | Modelo de amenazas de toda la aplicación. Pentest antes de producción. Usar el programa de divulgación de BHP ([BHP](https://www.bhp.com/responsible-disclosure)) | Media |
| Puntos únicos de falla | ARQ-12 | Falta | `web`, `mqtt` y `valkey` con 1 réplica (ADR 0030 L108) | Aceptar el riesgo por escrito para el PoV o agregar réplicas | Baja |

---

## 4. Qué está bien: los controles de aplicación ya cumplen ASVS L2

La fortaleza principal de GC-HUB es que sus reglas se aplican con código y tests, no solo con documentos. La tabla de casos de handlers tiene 59 filas y genera pruebas de 401, 403, 404, 400, caso correcto y privacidad para cada handler (`apps/web/layers/tower/server/tests/handlers.cases.ts`; ADR 0014). Un handler sin fila hace fallar `pnpm test`. Ese mecanismo cubre directamente el riesgo número uno de OWASP: **A01:2025 Broken Access Control** ([OWASP Top 10:2025](https://top10.owasp.org/2025)). Los dos bypass de autorización de Nuxt en 2026 (GHSA-hxvh-4h3w-prp9 y GHSA-f3x9-2chm-73c8) atacaron `routeRules` y el middleware de ruta ([Nuxt blog](https://nuxt.com/blog/v4-5-security)). GC-HUB no depende de esas capas: `requirePermission` es la primera instrucción de cada handler. El middleware del cliente es solo UX.

El BFF sigue la guía de OAuth para aplicaciones de navegador. El flujo usa Authorization Code con PKCE S256, `state` y `nonce` de un solo uso, consumidos con `GETDEL` en Valkey. Los tokens nunca llegan al navegador. Cada login crea un SID nuevo de 256 bits y destruye el anterior. La cookie es `__Host-gchub-session`, HttpOnly, Secure y SameSite=Lax. Estos puntos cumplen ASVS 10.1.1, 10.1.2, 7.2.3 y 7.2.4 ([ASVS V10](https://raw.githubusercontent.com/OWASP/ASVS/master/5.0/en/0x19-V10-OAuth-and-OIDC.md); [ASVS V7](https://raw.githubusercontent.com/OWASP/ASVS/master/5.0/en/0x16-V7-Session-Management.md)) y RFC 9700 §2.1.1 ([RFC 9700](https://www.rfc-editor.org/rfc/rfc9700.html)). El refresh vuelve a leer los roles del IdP (`session-refresh.ts` L17-L39). Así, un cambio de rol tiene efecto en minutos, cerca de ASVS 8.3.2 (L3).

La defensa CSRF cumple la recomendación actual de OWASP. El middleware exige `Origin` igual a `appOrigin` o `Sec-Fetch-Site: same-origin` en métodos no seguros. `appOrigin` viene de la configuración, no de la cabecera `Host`. OWASP considera `Sec-Fetch-Site` la señal principal y `Origin` el respaldo obligatorio ([OWASP CSRF Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Cross-Site_Request_Forgery_Prevention_Cheat_Sheet.html)). La CSP usa nonce por respuesta y `strict-dynamic`, sin `unsafe-inline` en `script-src`, con `object-src 'none'`, `base-uri 'none'` y `frame-ancestors 'none'`. Eso cumple ASVS 3.4.3 en L3, no solo en L2 ([ASVS V3](https://raw.githubusercontent.com/OWASP/ASVS/master/5.0/en/0x12-V3-Web-Frontend-Security.md)).

La base de datos tiene un diseño de mínimo privilegio verificable. El login de la aplicación no tiene DDL. `DENY UPDATE, DELETE` protege `audit_entry` y `evidence_export`. Un test de integración falla si una tabla nueva no tiene clasificación de privilegios (`privileges.db.spec.ts` L31-L139). ESLint prohíbe las funciones de SQL crudo de Kysely fuera de las migraciones, y un test prueba la regla. La conexión no tiene ninguna opción para saltar la verificación TLS. Kysely 0.29.9 es posterior a las versiones corregidas de los avisos de 2026 (0.28.14) ([GitLab: kysely](https://advisories.gitlab.com/pkg/npm/kysely)).

La cadena de suministro es el área más madura. pnpm tiene cuarentena de 7 días, superior al valor por defecto de 1 día de pnpm 11 ([pnpm 11.0](https://pnpm.io/blog/releases/11.0)). También tiene `trustPolicy: no-downgrade`, `blockExoticSubdeps` y `strictDepBuilds`. Las campañas de 2025 y 2026 (chalk/debug, Shai-Hulud, Mini Shai-Hulud de TanStack) se retiraron en horas o pocos días ([Snyk](https://snyk.io/blog/tanstack-npm-packages-compromised); [The Register](https://www.theregister.com/2025/09/08/dev_falls_for_phishing_email)). Una cuarentena de 7 días habría evitado la instalación. Los workflows fijan actions por SHA, usan `permissions: {}` y no usan `pull_request_target`. Ese evento fue la puerta de entrada del ataque a TanStack.

La privacidad por diseño está en el código, no solo en la política. La aplicación no tiene campos por persona, y los tests fallan si aparecen. Cada pantalla, PDF y XLSX muestra "Uso preventivo. No disciplinario.". La exportación exige motivo y deja un código EXP con HMAC. Los destinatarios son listas cerradas de perfiles. Estas decisiones responden a la doctrina de la DT. La DT exige que el control de la actividad del trabajador sea "accidental" y que la finalidad sea la seguridad ([ORD. 408/2025](https://dt.gob.cl/legislacion/1624/w3-article-127893.html)). También responden al art. 8 bis de la Ley 21.719 sobre decisiones automatizadas ([DO 2024](https://www.diariooficial.interior.gob.cl/publicaciones/2024/12/13/44023/01/2583630.pdf)).

El diseño del canal borde–nube es correcto para el simulador. Usa mTLS con TLS 1.3, la identidad sale del certificado y una ACL limita cada punto a sus temas. Los comandos van firmados con Ed25519, con `jti`, vencimiento y guarda anti-repetición. Este es el patrón que recomiendan el estándar MQTT 5 y los brokers principales ([OASIS MQTT 5.0](https://docs.oasis-open.org/mqtt/mqtt/v5.0/os/mqtt-v5.0-os.html); [EMQX](https://docs.emqx.com/en/cloud/latest/deployments/mtls_best_practices.html)).

---

## 5. Qué falta y qué mejorar: el riesgo está en la frontera de producción

### 5.1 Qué falta

La brecha más grande es que **la producción no existe como código**. El repositorio no tiene archivos `*.tf`, `*.bicep`, `Chart.yaml` ni `kustomization.yaml` (`repo_inventory.md` §10). Por eso no hay evidencia revisable de varios controles: cifrado en reposo, private endpoints, Entra ID para SQL, TLS de Valkey, NetworkPolicy, `securityContext` de AKS y Key Vault. Microsoft recomienda managed identity para las aplicaciones y "Public network access: Disable" en Azure SQL ([Azure SQL playbook](https://learn.microsoft.com/en-us/azure/azure-sql/database/security-best-practice); [Connectivity settings](https://learn.microsoft.com/en-us/azure/azure-sql/database/connectivity-settings)). ADR 0030 propone esto, pero una propuesta no es un control. Además, `connection.ts` acepta hoy solo usuario y contraseña. Usar Entra ID exige un cambio de código, no solo de infraestructura.

La segunda brecha es **la identidad del borde real**. Un solo token bearer sirve a todos los puntos, y el punto se declara en una cabecera. Si un atacante roba el token de un borde, puede subir evidencia en nombre de cualquier punto. El hash recibido por MQTT mitiga parte del riesgo, pero no reemplaza una credencial por punto. Tampoco hay revocación de certificados, registro de dispositivos ni claves en TPM. OWASP IoT I1 y ETSI EN 303 645 §5.1 exigen credenciales únicas y no universales ([OWASP IoT](https://owasp.org/www-project-internet-of-things/); [iTeh EN 303 645](https://standards.iteh.ai/catalog/standards/sist/a9cbdb8b-3e14-4178-af7a-ded023baefe1/sist-en-303-645-v3-1-3-2024)). El borde de una faena minera es un equipo físico expuesto: alguien puede robarlo o abrirlo.

La tercera brecha es **la operación de seguridad**. El sistema produce buenos logs de seguridad, pero los envía solo a stdout. Nadie recibe una alerta. No hay plan de respuesta a incidentes, runbooks, pentest ni modelo de amenazas de la aplicación web. Esto choca con dos obligaciones legales. Primera: la Ley 21.719 invierte la carga de la prueba; después de un incidente, el responsable debe acreditar que sus medidas existían y funcionaban (art. 14 quinquies, [DO 2024](https://www.diariooficial.interior.gob.cl/publicaciones/2024/12/13/44023/01/2583630.pdf)). Segunda: si BHP es OIV, la Ley 21.663 exige una alerta temprana en 3 h y una actualización en 24 h ([Cariola](https://www.cariola.cl/app/uploads/2025/03/Alerta-Legal_04.03.2025.pdf); [ANCI](https://anci.gob.cl/documents/4692/PPT_Presentacion_SE_y_OIV_VF.pdf)). La ley obliga al OIV, no al proveedor. Pero BHP trasladará ese plazo a GC-HUB por contrato. Sin detección central, GC-HUB no puede avisar en horas.

La cuarta brecha es **documental y legal**. No hay DPIA, DPA, documento de estándares H0, método de anonimización, AI Risk Assessment ni evidencia de TPCRM. La DPIA es casi segura por el art. 15 ter: el sistema hace monitoreo sistemático con tecnología de IA. GC-HUB actúa como encargado del art. 15 bis. Por eso necesita un contrato con BHP y una autorización escrita para usar Microsoft como subencargado. El cómputo en US West 2 (ADR 0030 L115) es una transferencia internacional. La Agencia todavía no publica países adecuados ni cláusulas modelo.

La quinta brecha es **la retención**. DAT-04 fija 60 días y DAT-06 pide eliminación auditable. La purga no existe. Hoy la carpeta de evidencia crece sin límite. Guardar video de trabajadores más allá del plazo declarado viola la proporcionalidad (art. 3 c). También aumenta el impacto de una brecha.

### 5.2 Qué mejorar

Varios controles existen, pero tienen una debilidad concreta:

- **Rate limit con fallo abierto**. Si Valkey cae, el límite desaparece (`00.rate-limit.ts` L19-L22). OWASP A10:2025 trata el manejo de condiciones excepcionales como categoría propia ([Top 10:2025](https://top10.owasp.org/2025)). Decide el comportamiento y regístralo en un ADR. Con Valkey caído las sesiones tampoco funcionan, así que el riesgo real se limita a `/auth/login`.
- **Límite solo por IP**. En la red de BHP, muchos usuarios salen por la misma IP. Un límite por IP puede bloquear un sitio completo. Agrega un límite por `sub` en las rutas autenticadas.
- **Valkey como almacén de tokens**. Los tokens OAuth viven en Valkey. Hubo un RCE en Lua (CVE-2025-49844) y varios DoS sin autenticación en 2026 ([NVD](https://nvd.nist.gov/vuln/detail/CVE-2025-49844); [Percona](https://www.percona.com/blog/security-advisory-a-series-of-cves-affecting-valkey/)). Un usuario ACL sin `@scripting`, `RESTORE`, `CONFIG` ni `KEYS` elimina esa superficie antes de parchear. Si Valkey persiste en disco (RDB o AOF), los tokens quedan en el volumen: cífralo o desactiva la persistencia.
- **Clave única para dos funciones**. `NUXT_APP_SECRET` sella la cookie y es la raíz HKDF de los códigos EXP. Si rotas la clave, cierras todas las sesiones y no puedes verificar los códigos EXP anteriores. Separa las dos claves y documenta la rotación con clave actual y clave anterior.
- **Auditoría incompleta para L3**. Las lecturas de listas (`tower:read`) no se auditan, y login y logout van solo al log. Para el módulo de evidencia, ASVS 16.3.2 en L3 pide registrar todas las decisiones de autorización y el acceso a datos sensibles. Audita al menos cada visualización de clip y snapshot.
- **MediaMTX**. El relé ya usa autenticación HTTP contra la aplicación, lo cual es correcto. Pero 2026 trajo avisos graves: CSRF con RCE en la Control API (Crítico) y bypass de autenticación en playback (Alto) ([MediaMTX advisories](https://github.com/bluenviron/mediamtx/security/advisories)). Fija una versión posterior, desactiva los protocolos que no usas y deja `api`, `metrics` y `pprof` solo en la red interna.
- **`mssql` como root** en Compose (`user: '0:0'`). La imagen oficial corre sin root desde 2019 ([Microsoft](https://learn.microsoft.com/en-us/sql/linux/sql-server-linux-docker-container-security)). Ajusta los permisos del volumen y quita `0:0`.

---

## 6. Trazabilidad de los requerimientos SEG y PRI

| ID | Requerimiento (resumen) | Estado en la matriz | Estado en GC-HUB | Evidencia | Acción |
| --- | --- | --- | --- | --- | --- |
| PRI-01 | Anonimización irreversible en origen | Por definir (TBD-04) | Parcial | Contrato exige `anonymized: true`, `anonymizedAt: 'edge'` (`messages.ts` L83-L84, L327). Sin borde real | Decidir TBD-04 con BHP Data Privacy |
| PRI-02 | Declarar método, alcance, limitaciones, reversibilidad | Por definir (TBD-04) | Falta | Solo la decisión de diseño "el video en vivo también se anonimiza" (`06_decisiones_abiertas.md` L12) | Documento de método (prioridad 2) |
| PRI-03 | Anonimización en el borde | Definido | Parcial | Contrato y ADR 0018 L30 | Implementar en el borde real; firmar el artefacto ya anonimizado |
| PRI-04 | No identificar personas por nombre | Definido | Bien | Tests de privacidad; rechazo de `personId` (`edge-ingest.spec.ts` L141); smoke L87 | Mantener |
| PRI-05 | Uso preventivo, no disciplinario | Definido | Bien | `TowerPrivacyStrip.vue`; PDF y XLSX; marca de agua (ADR 0021) | Llevarlo también al RIOHS (BHP) |
| PRI-06 | Ejecutar DPIA | Definido | Falta | Sin documento | DPIA antes de producción (prioridad 4) |
| PRI-07 | Cumplir GDPR y Ley 21.719 | Definido | Falta | Sin documento de cumplimiento | DPA, registro de tratamientos, procedimiento de derechos. Meta: 15-10-2027 |
| PRI-08 | No compartir con terceros no autorizados | Definido | Parcial | `connect-src 'self'` (`nuxt.config.ts` L144); destinatarios como listas cerradas | Control contractual; inventario de subencargados |
| PRI-09 | No procesar fuera de ambientes BHP | Definido | Falta | US West 2 detectado (ADR 0030 L115) | Aprobación escrita de BHP o región Chile |
| PRI-10 | Señalética de captura | Definido | No aplica al software | Requisito de hardware (HW-60) | Coordinar con BHP |
| SEG-01 | Cumplir estándares BHP Technology | Definido | Sin verificar | Los estándares de BHP no están en el repositorio; bhp.com respondió 403 | Pedir los estándares vigentes a BHP |
| SEG-02 | MFA, RBAC, segregación, mínimo privilegio | Definido | Parcial | RBAC de 3 roles y 12 permisos (`permissions.ts` L3-L41); login de BD sin DDL. MFA no verificado; sin rol auditor | Verificar `acr`/`amr`; crear rol `auditor` |
| SEG-03 | TLS ≥ 1.2 en tránsito, AES-256 en reposo | Definido | Parcial | SQL con TLS verificado; MQTT TLS 1.3 (simulador); HSTS. Valkey sin TLS (dev); RTSP sin TLS; reposo sin IaC | TLS de Valkey y RTSPS; TDE en IaC |
| SEG-04 | Registro auditable de accesos, descargas, cambios, eliminaciones | Definido | Parcial | Auditoría durable solo inserción. Sin lecturas de listas; login y logout fuera de la tabla; sin ledger ni destino central | Ledger, SIEM, auditoría de visualizaciones |
| SEG-05 | TPCRM de BHP | Definido | Falta (organizacional) | Sin evidencia | Preparar evidencia: SBOM, resultados de CI, políticas |
| SEG-06 | Red del punto segmentada | Definido | Parcial (solo simulador) | Redes `site` y `cloud` en `compose.sim.yaml` | Zonas y conductos IEC 62443 con BHP |
| SEG-07 | Declarar componentes out-house | Definido | Parcial | ADR 0030 L111 declara `valkey`, `mqtt`, `media-relay`, `db-migrate`; SBOM en CI | Mantener el SBOM al día y entregarlo a BHP |
| SEG-08 | Entregar en H0 estándares de accesos, privacidad, ciberseguridad e IA | Definido | Falta | Sin documento; plazo H0 antes del 31-12-2026 | Prioridad 2 |

Resultado: de 18 requerimientos, 2 están **Bien** (PRI-04 y PRI-05). 8 están **Parcial**. 6 están **Falta**. 1 no aplica al software (PRI-10). SEG-01 no se puede verificar.

---

## 7. Hoja de ruta

### Inmediato: antes del 2026-12-16

1. Resuelve GHSA-vjh5-4x84-xrqp antes del 2026-12-12.
2. Revisa en `pnpm-lock.yaml` la versión resuelta de Nuxt. Si es ≥ 4.6.4, elimina la excepción de GHSA-f3x9-2chm-73c8.
3. Actualiza las dependencias de GHSA-96x6-fvhx-49hg y GHSA-hf59-9xwc-2g4p antes del 2026-12-16. Si no hay versión corregida, renueva la excepción con un motivo nuevo y ≤ 90 días. No agregues una excepción alta o crítica sin orden explícita del usuario.
4. Agrega CODEOWNERS sobre `.github/`, `pnpm-workspace.yaml`, `renovate.json`, `osv-scanner.toml`, `AGENTS.md`, `CLAUDE.md`, `apps/*/AGENTS.md` y `.claude/**`.
5. Verifica en GitHub el ruleset de `main`: 1 aprobación distinta del autor y CI requerido.
6. Agrega reglas `deny` del harness para la lectura de `.env`.
7. Actualiza Valkey a la última 9.1.x con digest.
8. Empieza el documento de estándares H0 (SEG-08) y el método de anonimización (TBD-04). El plazo H0 vence antes del 31-12-2026.

### Antes de producción

1. Escribe el ADR de ingesta de producción: PKI por punto, mTLS o token ligado al certificado, CRL, registro de dispositivos, claves en TPM.
2. Escribe la IaC de Azure: Entra-only y private endpoint para SQL, TDE, Key Vault con Workload Identity, Valkey con TLS y ACL, NetworkPolicy y `securityContext` en AKS.
3. Cambia `connection.ts` para soportar managed identity.
4. Migra `audit_entry` y `evidence_export` a tablas ledger append-only. Envía los digests a blob inmutable.
5. Envía `logSecurity`, Azure SQL Auditing y Defender for SQL a Log Analytics o Sentinel. Define alertas.
6. Implementa la purga de 60 días con su ADR, su rol y su auditoría.
7. Define PITR, LTR inmutable y bloqueo del servidor lógico. Haz una prueba de restauración contra RTO 48 h y RPO 24 h.
8. Agrega `acr_values` y verificación de `amr`. Agrega back-channel logout y terminación administrativa de sesiones.
9. Crea el rol `auditor` y la segunda aprobación para preservar evidencia y publicar versiones del borde.
10. Fija MediaMTX en una versión posterior a los avisos de 2026 y reduce su superficie.
11. Escribe el plan de respuesta a incidentes con aviso a BHP en horas.
12. Haz el modelo de amenazas de toda la aplicación y un pentest.
13. Firma la DPIA, el DPA y la autorización de subencargados con BHP. Resuelve la residencia de datos (PRI-09).
14. Pasa `harden-runner` a modo `block` y verifica firma y procedencia de imágenes en el despliegue.

### Antes del 15-10-2027 (vigencia de la Ley 21.719)

1. Mantén la DPIA actualizada con cada detección nueva.
2. Implementa el procedimiento de derechos del titular (acceso, oposición, supresión) junto con BHP.
3. Ten el registro de vulneraciones del art. 14 sexies.
4. Prepara la doble notificación: ANCI (Ley 21.663) y Agencia de Protección de Datos (Ley 21.719).
5. Revisa las instrucciones de la Agencia: lista de DPIA, estándares mínimos de seguridad (art. 14 septies) y cláusulas modelo de transferencia.
6. Evalúa ISO/IEC 27001, 27701 y 42001. Un modelo de cumplimiento certificado es una atenuante (art. 51) y una vía de transferencia internacional (art. 27 c).
7. Sigue el proyecto de ley de IA de Chile (boletín 16.821-19) ([parlamento.ai](https://parlamento.ai/cl/bill/16821-19)). Considera también la fecha de la Ley de IA de la UE para alto riesgo del Anexo III: 02-12-2027 ([Cuatrecasas](https://www.cuatrecasas.com/en/latam/intellectual-property/art/digital-omnibus-ai-has-been-published)).

---

## 8. Incertidumbres y verificaciones pendientes

Las afirmaciones de esta sección **no son hechos**. Las notas las marcan como SIN VERIFICAR, de fuente secundaria o contradictoria. Verifícalas antes de usarlas en una decisión.

| Afirmación | Estado | Cómo verificarla |
| --- | --- | --- |
| Ley 21.855 posterga la Ley 21.719 al 15-10-2027 (DO 23-11-2026) | Fuentes secundarias que coinciden ([impulsify.cl](https://impulsify.cl/impulsos/ley-21719-datos-personales-entrada-en-vigencia); [atuzcorp](https://atuzcorp.com/blog/ley-21719-postergacion-octubre-2027/); [Garrigues](https://www.garrigues.com/es_ES/noticia/senado-chileno-aprueba-proyecto-ley-busca-postergar-15-octubre-2027-entrada-vigencia-nueva)). Nadie abrió el PDF del DO | Leer el [PDF del DO 23-11-2026](https://www.diariooficial.interior.gob.cl/publicaciones/2026/11/23/44606/01/2907953.pdf) |
| Minera Escondida, BHP Chile o Spence son OIV | No confirmado. Solo la prensa nombra a Los Pelambres ([Rio Times](https://www.riotimesonline.com/chile-companies-challenge-cyber-infrastructure-status/)) | Buscar por RUT en la Res. Ex. 87/2025 y en la Res. Ex. 187/2026 ([DO 24-07-2026](https://www.diariooficial.interior.gob.cl/publicaciones/2026/07/24/44507/01/2842835.pdf)) |
| "OAuth 2.0 for Browser-Based Applications" es RFC 10017 (BCP 212, agosto 2026) | Solo Datatracker, vía extractor ([Datatracker](https://datatracker.ietf.org/doc/draft-ietf-oauth-browser-based-apps/)) | Confirmar en rfc-editor.org |
| Versiones de MediaMTX que corrigen los avisos de 2026 | Desconocidas; las páginas por aviso devolvieron 404 | Leer cada GHSA en [MediaMTX advisories](https://github.com/bluenviron/mediamtx/security/advisories) |
| tedious 20.3.10 soporta `encrypt: 'strict'` | Confirmado solo para 20.4.3 ([README 20.4.3](https://unpkg.com/tedious@20.4.3/README.md)) | Leer el changelog de tedious o probar en `make test-db` |
| Valkey 9.1.3 está libre de los avisos posteriores (GHSA-3885-pq5f-788j corregido en 9.1.4) | Una sola fuente secundaria ([computingforgeeks](https://computingforgeeks.com/?p=192633)); OSV lista 9.1.1 para los avisos de julio | Revisar [valkey-io/valkey advisories](https://github.com/valkey-io/valkey/security/advisories) |
| Kysely: versión corregida de CVE-2026-44635 y efecto en el dialecto MSSQL | Fuentes contradictorias ([GitLab](https://advisories.gitlab.com/npm/kysely/CVE-2026-44635/); [OSV](https://osv.dev/vulnerability/GHSA-pv5w-4p9q-p3v2)) | Revisar el aviso en GitHub |
| SSRF se integró en A01:2025 | Memoria de entrenamiento, no fuente | Leer la introducción en [OWASP Top 10:2025](https://top10.owasp.org/2025) |
| Estado de la región Azure Chile Central y sus servicios | Sin verificar | Consultar la documentación de regiones de Azure y a BHP |
| Relé de medios como root (ADR 0019 L140) frente a `user: 65534` (`compose.dev.yaml` L35) | Contradicción interna del repositorio | Leer ambos archivos y corregir el ADR |
| `harden-runner` corre en modo audit | Inferencia de las notas | Leer `egress-policy` en cada workflow |
| `Permissions-Policy` por defecto de `nuxt-security` | No verificado | `curl -I` contra `make up` |
| Escape de fórmulas en `tower-report-xlsx.ts` | No revisado | Leer el archivo y agregar un test |
| El tráfico SSE no renueva el timeout de inactividad | No revisado | Leer `stream.get.ts` y `session-store.ts` |
| Estado real del CI (job `web-db`) y de los rulesets | No visible: el CLI `gh` no ve el repositorio | Revisar en la interfaz de GitHub |
| Contenido vigente de los "Minimum Requirements for Suppliers" de BHP | bhp.com respondió 403 ([BHP 2021](https://www.bhp.com/-/media/project/bhp1ip/bhp-com-en/documents/suppliers/211116_minimum-requirements-suppliers(2).pdf)) | Pedir el texto a BHP |
| Anexo III 4(b) de la Ley de IA de la UE cubre el monitoreo de trabajadores | Conocimiento previo, sin fuente | Leer el Anexo III |
| Arts. 154 bis, 5 y 485 del Código del Trabajo y prohibición de cámaras en baños o comedores | Conocimiento previo, sin dictamen leído | Leer el [Código del Trabajo en BCN](https://www.bcn.cl/leychile/navegar?idNorma=207436) y los dictámenes de la DT |
| Miasma termina `harden-runner` | Sin fuente primaria ([Cloudsmith](https://cloudsmith.com/blog/evolution-of-shai-hulud-worms)) | Buscar el aviso primario |

---

## Conclusión

El análisis cambia la pregunta. La pregunta no es "¿el código de GC-HUB es seguro?". El código ya cumple ASVS L2 en autenticación, autorización, validación, CSRF y CSP, y en algunos puntos llega a L3. La pregunta útil es "¿GC-HUB puede demostrar su seguridad después de un incidente en producción?". Hoy la respuesta es no. Faltan tres cosas: una auditoría que el DBA no pueda alterar, logs que lleguen a un sistema separado con alertas, y una identidad por punto en el borde. La Ley 21.719 hace que esta diferencia importe: el responsable debe acreditar sus medidas después del incidente. La postergación al 15-10-2027 da tiempo, pero no cambia el diseño necesario.

La segunda conclusión es que el mayor riesgo legal no es técnico. Es el desvío de finalidad. El diseño "sin datos por persona, uso no disciplinario, una persona decide" es la defensa más fuerte de GC-HUB frente a la doctrina de la DT y frente al art. 8 bis. Pero ese diseño depende de que el borde anonimice de verdad y de que nadie agregue identificación o seguimiento de personas. Por eso, el método de anonimización (TBD-04) y la DPIA no son trámites. Son las piezas que fijan el límite del sistema. Conviene cerrarlas antes que la infraestructura, porque la infraestructura se diseña a partir de ellas.

Este informe no es asesoría legal.

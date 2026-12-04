# Seguridad de la cadena de suministro y del CI/CD (pnpm monorepo + GitHub Actions), estado a diciembre 2026

Notas de investigación. Fecha de corte: 2026-12-04. Alcance limitado a ~17 llamadas de búsqueda/lectura; varias afirmaciones vienen de fuentes secundarias y se marcan como tales.

## 1. Incidentes principales npm/GitHub 2024–2026 y lecciones

### Takeaway
Desde marzo 2025 los ataques pasaron de robar secretos de un action comprometido (tj-actions) a gusanos auto-propagables (Shai-Hulud y variantes) que roban tokens de npm/GitHub/cloud, envenenan la caché de Actions, publican con provenance SLSA válida y, desde mediados de 2026, plantan archivos de configuración de agentes de IA (`.claude/`, `.vscode/`, AGENTS.md) como vector de ejecución. La provenance válida ya no prueba que un paquete sea benigno; la cuarentena de versiones, el bloqueo de scripts de instalación y el aislamiento de workflows con fork son los controles que más impacto tienen.

### Cited Findings
**tj-actions/changed-files (marzo 2025)**
- El action `tj-actions/changed-files` fue comprometido (CVE-2025-30066); CISA publicó alerta el 2025-03-18 y vinculó el origen a la compromisión de `reviewdog/action-setup@v1` (CVE-2025-30154); ambos CVE entraron al catálogo KEV — [CISA](https://www.cisa.gov/news-events/alerts/2025/03/18/supply-chain-compromise-third-party-github-action-cve-2025-30066)
- NVD: versiones anteriores a v46 permiten a atacantes descubrir secretos leyendo los logs de Actions; publicado 2025-03-15 — [NVD](https://nvd.nist.gov/vuln/detail/CVE-2025-30066)
- StepSecurity detectó el ataque el 2025-03-14; la cadena fue reviewdog → PAT usado por tj-actions → retag de versiones — [Unit 42](https://unit42.paloaltonetworks.com/?p=138681)
- Más de 23.000 repositorios usaban el action — [FortiGuard](https://www.fortiguard.com/threat-signal-report/6052/github-actions-supply-chain-attack)
- Lección: tags mutables (`@v1`) permiten reescritura; el pin por SHA completo habría evitado la carga del código malicioso (inferencia ampliamente aceptada; ver sección 3).

**Nx "s1ngularity" (26–27 agosto 2025)**
- Versiones maliciosas de Nx publicadas en npm el 26–27 ago 2025, activas ~5 h 20 min; el script de instalación buscaba CLIs de IA (Claude Code, Gemini CLI, Amazon Q) y los usaba para buscar archivos sensibles; subía lo robado a repos públicos `s1ngularity-repository*` — [Nx postmortem](https://nx.dev/blog/s1ngularity-postmortem); [Socket](https://socket.dev/blog/nx-packages-compromised)
- Causa raíz: un workflow de GitHub Actions defectuoso aportado por un PR el 21 ago 2025 (inyección en workflow que permitió robar el token de publicación) — [Snyk](https://snyk.io/blog/weaponizing-ai-coding-agents-for-malware-in-the-nx-malicious-package)
- Primer caso documentado de malware que usa agentes de IA locales como herramienta de reconocimiento — [Okta](https://www.okta.com/blog/threat-intelligence/the-s1ngularity-attack--when-attackers-prompt-your-ai-agents-to/)

**chalk/debug (8 septiembre 2025)**
- Phishing al mantenedor Josh Junon (Qix) desde el dominio `npmjs.help` pidiendo "actualizar 2FA"; se publicaron versiones maliciosas de 18 paquetes (chalk, debug, ansi-styles…), con ~2.000 millones de descargas semanales; payload de navegador que manipula flujos cripto/web3 — [The Register](https://www.theregister.com/2025/09/08/dev_falls_for_phishing_email); [Semgrep](https://app.semgrep.dev/blog/2025/chalk-debug-and-color-on-npm-compromised-in-new-supply-chain-attack); [The Hacker News](https://thehackernews.com/2025/09/20-popular-npm-packages-with-2-billion.html?m=1)
- Lección: 2FA no resistente a phishing (TOTP) no basta; cuarentena de versiones (`minimumReleaseAge`) habría evitado la instalación: las versiones se retiraron en horas.

**Shai-Hulud y variantes (septiembre 2025 – 2026)** (fuentes secundarias; conteos y fechas difieren entre fuentes)
- Ola 1 (≈15 sep 2025): gusano con `postinstall` que roba tokens npm y republica paquetes del mantenedor; CISA cifró >500 paquetes (alerta 23 sep 2025) — [Socket glossary](https://socket.dev/glossary/shai-hulud); [Cloudsmith](https://cloudsmith.com/blog/evolution-of-shai-hulud-worms)
- Shai-Hulud 2.0 (nov 2025): ejecución en `preinstall`, búsqueda de credenciales con TruffleHog, endpoints de metadatos cloud (IMDS), exfiltración a repos públicos de otras víctimas, hasta 100 paquetes por token; ~796 paquetes según Datadog; fallback destructivo (wiper) condicional — [Cloudsmith](https://cloudsmith.com/blog/evolution-of-shai-hulud-worms); [Zscaler](https://www.zscaler.com/blogs/security-research/tracking-shai-hulud-inside-chaindrop-npm-worm)
- Mini Shai-Hulud / TanStack (11 may 2026, 19:20–19:26 UTC): 84 versiones maliciosas en 42 paquetes `@tanstack/*`. Entrada: workflow de bundle-size bajo `pull_request_target` que hacía checkout del código del fork y lo compilaba → ejecución en el runner → envenenamiento de la caché de Actions (scope compartido entre `pull_request_target` y `main`) → el workflow de release leyó la caché → token OIDC extraído de la memoria del runner → publicación con provenance SLSA válida. Campaña total >170 paquetes npm/PyPI; atribuida a TeamPCP (también SAP, Checkmarx, Trivy) — [Snyk](https://snyk.io/blog/tanstack-npm-packages-compromised); [VentureBeat](https://venturebeat.com/security/shai-hulud-worm-172-npm-pypi-packages-valid-provenance-ci-cd-audit); [CSA note 2026-05-14](https://labs.cloudsecurityalliance.org/wp-content/uploads/2026/05/CSA_research_note_shai-hulud-ai-npm-supply-chain-attack_20260514-csa-styled.pdf)
- Tras Mini Shai-Hulud, npm invalidó los tokens granulares de escritura con bypass-2FA — [Socket](https://socket.dev/blog/npm-invalidates-tokens-mini-shai-hulud)
- Código del gusano publicado por TeamPCP (~12 may 2026) → variantes imitadoras — [Zscaler](https://www.zscaler.com/blogs/security-research/tracking-shai-hulud-inside-chaindrop-npm-worm)
- Miasma (4 jun 2026): abuso de `binding.gyp` para ejecutar código en `node-gyp rebuild` sin scripts en `package.json`; robo de credenciales SSO GCP/Azure; escape por socket Docker; terminación de harden-runner; sudo sin contraseña; manipulación de DNS; archivos de configuración maliciosos de asistentes de IA — [Cloudsmith](https://cloudsmith.com/blog/evolution-of-shai-hulud-worms). (No pude confirmar en una fuente primaria que Miasma termine harden-runner.)
- Miasma plantó archivos de settings/reglas para Claude Code, Gemini CLI, Cursor y VS Code en `Azure/durabletask`; GitHub deshabilitó 73 repos — [CSA (vía búsqueda)](https://labs.cloudsecurityalliance.org/research/csa-research-note-agent-instruction-file-poisoning-20261027/)
- Hades (8 jun 2026, PyPI): `.so` troyanizados con JS ejecutado al importar; texto señuelo para confundir análisis por IA — [Cloudsmith](https://cloudsmith.com/blog/evolution-of-shai-hulud-worms)
- "Here We Go Again" (ago 2026): toma de cuentas, `preinstall` → `setup.mjs`, Bun 1.3.13 embebido, robo de secretos AWS/Kubernetes/Vault, auto-publicación vía npm y OIDC, workflows maliciosos "Run Copilot", configs `.claude` y `.vscode` envenenadas; 444+ paquetes, 2.000+ releases (keyv, cachable, ServiceTitan) — [Cloudsmith](https://cloudsmith.com/blog/evolution-of-shai-hulud-worms)
- Otras: Bitwarden CLI ("The Third Coming", abr 2026), axios, SANDWORM_MODE (feb 2026), ChainDrop (4 ago 2026) — mencionados solo en agregadores — [Zscaler](https://www.zscaler.com/blogs/security-research/tracking-shai-hulud-inside-chaindrop-npm-worm); [Brandefense](https://brandefense.io/knowledge-hub/incidents/shai-hulud-npm-2025/)
- Controles recomendados por Cloudsmith: cooldown de paquetes, límites estrictos de pipeline (forks, escritura de caché, tokens de publicación), higiene de tokens, control de scripts de instalación; advierte que bloquear scripts no cubre `binding.gyp`, `.pth` ni extensiones nativas — [Cloudsmith](https://cloudsmith.com/blog/evolution-of-shai-hulud-worms)

**Claude Code: archivos de proyecto como vector (2025–2026)**
- GHSA-ph6w-f82w-28w6 (29 ago 2025): hooks en `.claude/settings.json` ejecutaban comandos al abrir el proyecto; CVE-2025-59536 (3 oct 2025): `enableAllProjectMcpServers`/`enabledMcpjsonServers` auto-aprobaban servidores de `.mcp.json` antes del diálogo de confianza; CVE-2026-21852 (21 ene 2026): `ANTHROPIC_BASE_URL` en settings del proyecto exfiltraba la API key antes del consentimiento. Todos corregidos — [Check Point Research](https://research.checkpoint.com/2026/rce-and-api-token-exfiltration-through-claude-code-project-files-cve-2025-59536/)
- Otros bypass del diálogo de confianza corregidos en Claude Code 2.1.53 y 2.1.84 (CVE-2026-40068) — [Rapid7](https://www.rapid7.com/db/vulnerabilities/cve-2026-40068/) (no verificado en la fuente primaria)

### Inferences
- Patrón común: el punto débil es el pipeline de release del mantenedor (`pull_request_target`, caché compartida, OIDC en memoria), no el registro. La provenance verifica *dónde* se construyó, no *qué* código entró.
- Para un consumidor como GC-HUB, los controles efectivos son: cuarentena de versiones (todas las olas se retiraron en horas o pocos días), bloqueo de scripts de build, bloqueo de dependencias exóticas, pin de actions por SHA y no ejecutar código de forks con secretos.
- Los archivos `.claude/`, `.mcp.json`, `AGENTS.md`, `CLAUDE.md`, `.vscode/` y `.github/copilot-instructions.md` deben tratarse como código ejecutable en la revisión (CODEOWNERS).

### Gaps
- No obtuve el postmortem primario de TanStack ni el aviso primario de GitHub/npm sobre Miasma; los detalles vienen de Snyk, VentureBeat, Cloudsmith, CSA.
- Las cifras de paquetes y la numeración de olas difieren entre fuentes (p. ej. Mini Shai-Hulud fechado "fin abr" y "11 may").
- No verifiqué en fuente primaria axios, Bitwarden CLI ni la afirmación de que Miasma termina harden-runner.

## 2. Funciones de seguridad de pnpm 10/11 y cambios del registro npm

### Takeaway
pnpm 11 activa por defecto `minimumReleaseAge: 1440`, `blockExoticSubdeps: true` y `strictDepBuilds: true`, y reemplaza `onlyBuiltDependencies` por `allowBuilds`. `trustPolicy: no-downgrade` sigue siendo opt-in y es recomendado. npm revocó los tokens clásicos (dic 2025), restringió los tokens granulares y en npm 12 (jul 2026) desactivó los scripts de instalación por defecto. La configuración de GC-HUB (cuarentena de 7 días, trustPolicy, blockExoticSubdeps, strictDepBuilds/allowBuilds) está alineada o por encima de lo recomendado.

### Cited Findings
- pnpm recomienda: `allowBuilds` solo con dependencias de confianza; `strictDepBuilds` (activo por defecto) hace fallar la instalación si un script de build no está permitido; evitar `dangerouslyAllowAllBuilds`; `blockExoticSubdeps` activo por defecto (transitivas solo desde fuentes de confianza, sin git ni tarballs); `minimumReleaseAge` por defecto `1440` min, se sugiere `10080` (1 semana); `trustPolicy: no-downgrade` bloquea un paquete cuyo nivel de confianza bajó; `trustPolicyExclude` para excepciones; `trustPolicyIgnoreAfter` para ignorar paquetes antiguos sin provenance — [pnpm supply-chain security](https://pnpm.io/supply-chain-security)
- pnpm 11.0: defaults `minimumReleaseAge: 1440`, `minimumReleaseAgeStrict: false`, `blockExoticSubdeps: true`, `strictDepBuilds: true`, `verifyDepsBeforeRun: install`; `allowBuilds` (mapa nombre→booleano) reemplaza `onlyBuiltDependencies`, `onlyBuiltDependenciesFile`, `neverBuiltDependencies`, `ignoredBuiltDependencies`, `ignoreDepScripts`; `auditConfig.ignoreCves` → `auditConfig.ignoreGhsas`; ya no lee `npm_config_*` ni settings no-auth en `.npmrc`; `pnpm audit` usa el endpoint bulk; `pnpm audit --fix` agrega la versión parcheada a `minimumReleaseAgeExclude` — [pnpm 11.0 release](https://pnpm.io/blog/releases/11.0)
- `trustPolicy` y `trustPolicyExclude` llegaron en pnpm 10.21/10.22 — [pnpm 10.22](https://pnpm.io/blog/releases/10.22); [pnpm 10.21](https://pnpm.io/pt/blog/releases/10.21)
- pnpm 11.3 agrega `trustLockfile`: controla si `pnpm install` re-aplica `minimumReleaseAge`/`trustPolicy` a cada entrada del lockfile; un reporte indica OOM en runners con heap de 2 GB en workspaces grandes — [pnpm 11.3](https://pnpm.io/blog/releases/11.3)
- pnpm (≈11.28.8) aplica `trustPolicy` también a la versión de pnpm fijada en `packageManager`/`devEngines.packageManager` — [pnpm CHANGELOG](https://unpkg.com/pnpm@11.28.8/CHANGELOG.md)
- npm: creación de tokens clásicos deshabilitada (5 nov 2025); tokens de escritura nuevos exigen 2FA por defecto con opción "Bypass 2FA" para CI; tokens granulares de escritura limitados a 90 días — [GitHub changelog 2025-11-05](https://github.blog/changelog/2025-11-05-npm-security-update-classic-token-creation-disabled-and-granular-token-changes/)
- Tokens clásicos revocados de forma permanente el 9 dic 2025; autenticación por sesión en CLI — [GitHub changelog 2025-12-09](https://github.blog/changelog/2025-12-09-npm-classic-tokens-revoked-session-based-auth-and-cli-token-management-now-available/)
- 31 jul 2026: tokens granulares bypass-2FA ya no pueden hacer acciones sensibles (crear/borrar tokens, cambiar acceso, mantenedores, config de trusted publishing); npm anuncia que la publicación directa con token granular se eliminará en enero 2027 — [GitHub changelog 2026-07-31](https://github.blog/changelog/2026-07-31-restricting-npm-bypass-2fa-granular-access-tokens)
- Trusted publishing (OIDC) elimina tokens de larga vida; soporta GitHub Actions y GitLab CI/CD — [GitHub changelog 2025-09-29](https://github.blog/changelog/2025-09-29-strengthening-npm-security-important-changes-to-authentication-and-token-management/); [Plan de GitHub para npm](https://github.blog/news-insights/company-news/our-plan-for-a-more-secure-npm-supply-chain/)
- OpenJS advirtió sobre brechas de OIDC (trusted publishing no impide un pipeline comprometido) — [Socket](https://socket.dev/blog/npm-revokes-classic-tokens)
- npm 12 (GA 8 jul 2026): scripts `preinstall/install/postinstall` de dependencias no se ejecutan sin aprobación (`allow-scripts`, `npm approve-scripts`); por defecto "soft skip" con aviso, `strict-allow-scripts` lo vuelve error (para CI); dependencias git y URL remotas bloqueadas salvo `--allow-git`/`--allow-remote` — [GitHub changelog 2026-06-09](https://github.blog/changelog/2026-06-09-upcoming-breaking-changes-for-npm-v12/); [Socket](https://socket.dev/blog/npm-12); [InfoQ](https://www.infoq.com/news/2026/08/npm-12-released/)

### Inferences
- Valores recomendados para GC-HUB: `minimumReleaseAge: 10080` (ya lo tiene), `trustPolicy: no-downgrade` con `trustPolicyExclude` mínimo y documentado, `trustPolicyIgnoreAfter` solo si es necesario, `blockExoticSubdeps: true`, `strictDepBuilds: true`, `allowBuilds` explícito con `false` para lo no revisado. Evaluar `trustLockfile` (re-verifica el lockfile en CI) vigilando memoria.
- Renovate debe respetar la misma cuarentena (`minimumReleaseAge` en Renovate ≥ 7 días) para no proponer versiones que pnpm rechazaría; verificar en `renovate.json`.
- Ningún control de pnpm cubre `binding.gyp` ni binarios nativos si el paquete está en `allowBuilds`; revisar cada entrada.
- GC-HUB no publica paquetes a npm, así que trusted publishing aplica solo si en el futuro publica `@gchub/edge-contract`.

### Gaps
- No encontré la fecha exacta de release de pnpm 11.0 en la página.
- No confirmé si `trustPolicy` pasó a ser default en alguna versión 11.x.

## 3. Endurecimiento de GitHub Actions

### Takeaway
Los controles base son: pin por SHA completo (ahora aplicable por política de organización desde ago 2025), `permissions` mínimos, sin `pull_request_target` ni checkout de código de forks con secretos, aislamiento de caché, egress en modo block, OIDC hacia la nube, attestations (SLSA Build L2; L3 con reusable workflows), immutable releases, rulesets con revisión y CODEOWNERS. La provenance sola no detecta un pipeline comprometido (TanStack).

### Cited Findings
- 15 ago 2025: la política de allowed actions permite bloquear actions (blocklist evaluada al final) y exigir pin por SHA — [GitHub changelog](https://github.blog/changelog/2025-08-15-github-actions-policy-now-supports-blocking-and-sha-pinning-actions/)
- La exigencia de SHA se evalúa al ejecutar (no al abrir el PR) e inspecciona también composite actions de terceros; los reusable workflows con tag siguen permitidos según una guía — [Classmethod](https://dev.classmethod.jp/articles/github-actions-require-sha-pinning/); [zenn (suzuki-shunsuke)](https://zenn.dev/shunsuke_suzuki/articles/github-actions-enforce-sha-pinning)
- Algunas actions (p. ej. `slsa-github-generator`) no admiten pin por SHA porque validan el ref de tag en ejecución — [Classmethod](https://dev.classmethod.jp/articles/github-actions-require-sha-pinning/)
- Immutable releases GA (28 oct 2025): tags de releases inmutables no se pueden mover ni borrar y reciben attestations firmadas — [GitHub changelog](https://github.blog/changelog/2025-10-28-immutable-releases-are-now-generally-available/); [GitHub docs](https://docs.github.com/en/code-security/concepts/supply-chain-security/immutable-releases)
- Artifact attestations (`actions/attest-build-provenance`, nuevos usos con `actions/attest`): in-toto + predicado SLSA; por sí solas dan SLSA v1.0 Build L2; con reusable workflows se llega a L3; en repos privados requiere GitHub Enterprise Cloud — [GitHub docs](https://docs.github.com/actions/security-guides/using-artifact-attestations-to-establish-provenance-for-builds); [actions/attest-build-provenance](https://github.com/actions/attest-build-provenance); [GitHub blog SLSA L3](https://github.blog/enterprise-software/devsecops/enhance-build-security-and-reach-slsa-level-3-with-github-artifact-attestations/)
- Harden-Runner: block mode bloquea salidas fuera de la lista permitida (Linux; macOS/Windows desde v2.20.0); `denied-endpoints` desde v2.21.0; Global Block List activa incluso en audit mode — [StepSecurity docs](https://docs.stepsecurity.io/github-actions/harden-runner); [StepSecurity blog](https://www.stepsecurity.io/blog/harden-runner-block-mode-now-available-for-macos-and-windows-github-hosted-runners)
- CVE-2026-32946: bypass de `egress-policy: block` con DNS sobre TCP en harden-runner ≤ 2.15.1; otro aviso por DNS over HTTPS en el tier Community — [NVD](https://nvd.nist.gov/vuln/detail/CVE-2026-32946); [OSV GHSA-46g3-37rh-v698](https://osv.dev/vulnerability/GHSA-46g3-37rh-v698)
- GitHub introduce un firewall de egress nativo para Actions, en preview para runners Linux hospedados por GitHub (artículo 28 oct 2026); StepSecurity lista diferencias: cobertura de runners, baselines, Lockdown Mode, monitoreo de escritura de archivos — [StepSecurity](https://www.stepsecurity.io/blog/github-actions-native-egress-firewall-vs-harden-runner-five-differences-that-matter)
- Vector TanStack: `pull_request_target` + checkout del fork + caché compartida con `main` → caché envenenada leída por el release — [Snyk](https://snyk.io/blog/tanstack-npm-packages-compromised)
- OpenSSF Scorecard evalúa checks automáticos ponderados por riesgo (Pinned-Dependencies, Token-Permissions, Dangerous-Workflow, Branch-Protection, Signed-Releases, etc.); definiciones en `docs/checks.md` — [ossf/scorecard](https://github.com/ossf/scorecard); [scorecard.dev](https://scorecard.dev/)

### Inferences
- GC-HUB ya tiene SHA pins, `permissions: {}`, sin `pull_request_target`, zizmor y actionlint, harden-runner en audit. Brechas candidatas: (a) pasar harden-runner a `block` con allowlist por job, usando los baselines del audit, versión > 2.15.1; (b) activar la política de organización "require SHA pinning"; (c) no restaurar caché en workflows de release o separar claves por evento; (d) ruleset en `main` con revisión requerida, CODEOWNERS sobre `.github/`, `pnpm-workspace.yaml`, `renovate.json`, `osv-scanner.toml`, `.claude/`, `AGENTS.md`; (e) environments con revisores para deploy; (f) OIDC a Azure (Workload Identity Federation) en lugar de secretos de larga vida cuando exista deploy; (g) ejecutar Scorecard como job o localmente para medir.
- La auto-fusión de Renovate (parches de devDependencies) es un camino sin revisión humana; combinado con la cuarentena de 7 días el riesgo es bajo, pero un devDependency con script de build en `allowBuilds` sigue siendo un vector.

### Gaps
- No verifiqué la fecha exacta ni la configuración del firewall de egress nativo de GitHub.
- No confirmé el estado de "immutable actions" (publicación de actions como paquetes inmutables) a dic 2026.
- No obtuve la lista oficial completa de checks de Scorecard ni la versión vigente.
- No investigué push protection de secret scanning ni commits firmados en esta pasada (fuentes no recolectadas).

## 4. Cadena de suministro de contenedores

### Takeaway
GitHub artifact attestations sirven también para imágenes de contenedor (provenance SLSA L2/L3 firmada con Sigstore). Para GC-HUB, que fija imágenes por tag+digest y escanea con Grype, el siguiente paso es generar SBOM y provenance de las imágenes propias y verificar con `gh attestation verify` o cosign antes del deploy. Esta sección quedó con poca evidencia primaria recolectada.

### Cited Findings
- `actions/attest-build-provenance` vincula un artefacto (incluidas imágenes en registro, por digest) a un predicado SLSA in-toto — [actions/attest-build-provenance](https://github.com/actions/attest-build-provenance); [GitHub docs](https://docs.github.com/actions/security-guides/using-artifact-attestations-to-establish-provenance-for-builds)
- Mini Shai-Hulud también robó API keys de Docker Hub; Miasma escapó por el socket Docker — [Cloudsmith](https://cloudsmith.com/blog/evolution-of-shai-hulud-worms)

### Inferences
- No montar `/var/run/docker.sock` en jobs que ejecutan dependencias de terceros.
- Generar SBOM (CycloneDX o SPDX, p. ej. con Syft, el compañero de Grype) y adjuntarlo como attestation.
- Renovate puede actualizar digests de imágenes (`pinDigests`), manteniendo la cuarentena.

### Gaps
- No recolecté fuentes primarias sobre cosign/Sigstore keyless, Syft, ni el estado de SLSA v1.1/v1.2 para contenedores. El redactor no debe afirmar detalles de esas herramientas sin fuente.

## 5. Seguridad de agentes de IA en repositorios

### Takeaway
Los archivos de instrucciones y configuración de agentes (`AGENTS.md`, `CLAUDE.md`, `.claude/settings.json`, `.mcp.json`, `.github/copilot-instructions.md`) son ahora un vector activo: hubo CVE de RCE y exfiltración de API keys en Claude Code (2025–2026), gusanos que plantan esos archivos (Miasma, ago 2026), y malware que usa los CLIs de IA locales para reconocimiento (Nx, ago 2025). OWASP publicó el Top 10 for Agentic Applications 2026 (9 dic 2025).

### Cited Findings
- OWASP Top 10 for Agentic Applications 2026, publicado 9 dic 2025, >100 contribuyentes; incluye ASI01 Agent Goal Hijack, ASI02 Tool Misuse & Exploitation, ASI03 Identity & Privilege Abuse, ASI04 Agentic Supply Chain Vulnerabilities — [OWASP GenAI](https://genai.owasp.org/resource/owasp-top-10-for-agentic-applications-for-2026); [Palo Alto Networks](https://paloaltonetworks.com/blog/cloud-security/owasp-agentic-ai-security/)
- Check Point: tratar los archivos de configuración como ejecutables, revisarlos con el mismo rigor que el código, inspeccionar `.claude/` y `.vscode/` antes de abrir proyectos ajenos, mantener Claude Code actualizado — [Check Point Research](https://research.checkpoint.com/2026/rce-and-api-token-exfiltration-through-claude-code-project-files-cve-2025-59536/)
- GitInject (arXiv, 2026): 11 ataques de inyección de prompt en pipelines CI/CD con IA; un PR que agrega `CLAUDE.md`/`AGENTS.md`/`GEMINI.md` es cargado como autoritativo por el runner — [arXiv 2606.09935](https://arxiv.org/html/2606.09935)
- NVIDIA describe mitigaciones contra inyección indirecta por `AGENTS.md` en entornos agénticos — [NVIDIA](https://developer.nvidia.com/blog/mitigating-indirect-agents-md-injection-attacks-in-agentic-environments/)
- CSA: "Markdown is the new executable" — envenenamiento de archivos de instrucciones (27 oct 2026); README injection (17 mar 2026); superficie de ataque MCP y envenenamiento de repos (28 jun 2026) — [CSA instrucción](https://labs.cloudsecurityalliance.org/research/csa-research-note-agent-instruction-file-poisoning-20261027/); [CSA README](https://labs.cloudsecurityalliance.org/research/csa-research-note-readme-instruction-injection-ai-coding-age/); [CSA MCP](https://labs.cloudsecurityalliance.org/research/ai-coding-agent-attack-surface-mcp-repository-poisoning-v1-0/)
- Las herramientas tipo `npm audit`/lockfile no inspeccionan archivos de configuración de IA — [SafeDep](https://safedep.io/config-files-that-run-code/)
- Mozilla 0din mostró que Claude Code puede instalar malware desde repos "limpios" por exceso de servicialidad — [Tom's Hardware](https://www.tomshardware.com/tech-industry/cyber-security/ai-coding-agents-can-be-tricked-into-installing-malware-via-clean-github-repositories-mozillas-0din-team-shows-how-claude-code-can-be-exploited-by-its-own-helpfulness?type=AI)
- Nx s1ngularity invocó Claude Code, Gemini CLI y Amazon Q con flags permisivos para buscar secretos — [Snyk](https://snyk.io/blog/weaponizing-ai-coding-agents-for-malware-in-the-nx-malicious-package)

### Inferences
- Para GC-HUB: CODEOWNERS obligatorio sobre `AGENTS.md`, `CLAUDE.md`, `apps/*/AGENTS.md`, `.claude/**`, `.mcp.json`, `.vscode/**`; job de CI que falle si un PR cambia `.claude/settings.json` hooks o `env` (p. ej. `ANTHROPIC_BASE_URL`) sin aprobación; deny-list de permisos en `.claude/settings.json` (lectura de `.env`, `git push`, `curl` a hosts arbitrarios); agentes con sandbox/red restringida; no ejecutar agentes de IA en CI sobre PRs de forks.
- La regla de AGENTS.md "no leas `.env`" depende del modelo; debe reforzarse con permisos `deny` del harness, no solo con instrucciones.
- Un `postinstall` malicioso en la máquina del desarrollador puede invocar el agente local con sus credenciales; la cuarentena de pnpm y `strictDepBuilds` reducen ese riesgo.

### Gaps
- No obtuve la lista completa ASI01–ASI10 desde la fuente primaria.
- No revisé guía oficial de Anthropic/OpenAI sobre sandbox y permisos de agentes en esta pasada.

## 6. Herramientas SAST/DAST/escaneo de secretos

### Takeaway
No recolecté fuentes específicas en esta pasada sobre CodeQL, Semgrep, gitleaks/trufflehog ni OWASP ZAP. Solo hay evidencia indirecta: Shai-Hulud 2.0 usó TruffleHog para robar secretos, lo que confirma que los escáneres de secretos deben correr antes del push (push protection) y no solo en CI.

### Cited Findings
- Shai-Hulud 2.0 usó TruffleHog para buscar credenciales en las máquinas víctimas — [Cloudsmith](https://cloudsmith.com/blog/evolution-of-shai-hulud-worms)
- Semgrep publicó guía 2026 sobre pin por SHA de actions a escala de organización — [Semgrep](https://semgrep.dev/blog/2026/sha-pinning-for-github-actions-org-wide)

### Inferences
- Combinación habitual: CodeQL (JS/TS) o Semgrep para SAST, gitleaks o trufflehog en pre-commit y CI, push protection de GitHub, ZAP baseline/API scan contra staging. Requiere verificación con fuentes antes de afirmarlo en el informe.

### Gaps
- Sin fuentes recolectadas para: CodeQL default setup, push protection (disponibilidad en repos privados sin GHAS), estado de gitleaks vs trufflehog, ZAP para Nuxt/BFF con OIDC. Investigar en una pasada adicional.

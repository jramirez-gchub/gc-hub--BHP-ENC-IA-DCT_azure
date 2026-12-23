# Seguridad del BFF web (Nuxt 4 / Nitro / h3) con OIDC, sesiones en servidor y cookies — estado a diciembre 2026

Alcance: controles para el servidor Nuxt de GC-HUB que actúa como BFF (login OIDC code + PKCE, tokens en Valkey, cookie de sesión HttpOnly SameSite=Lax, RBAC `recurso:acción`, alcance por punto con 404, Zod, rate limit por IP en Valkey, endpoint SSE, un solo origen sin CORS). Fuera de alcance: base de datos, contenedores, CI, IoT.

Nota de fuentes: los requisitos ASVS se leyeron del repositorio oficial `OWASP/ASVS` rama `master`, carpeta `5.0/en/` (archivos por capítulo). Los textos son paráfrasis del extractor; los IDs y niveles son los del archivo fuente.

---

## 1. ¿Qué exige OWASP ASVS 5.0 en L2/L3 para sesiones, OIDC federado, autorización, validación, codificación, cabeceras/CSP, logs, errores, anti-automatización, descargas/exportaciones y SSE/WebSocket?

### Takeaway
ASVS 5.0 reorganiza los capítulos (V1 Encoding, V2 Validation/Business Logic, V3 Web Frontend, V4 API, V5 Files, V6 Authentication, V7 Session, V8 Authorization, V10 OAuth/OIDC, V13 Configuration, V16 Logging/Errors). No fija valores numéricos de timeout: exige documentarlos con análisis de riesgo (7.1.1, 7.3.1, 7.3.2). Para un BFF, los requisitos clave son 10.1.1 (tokens solo en el backend), 10.1.2 (state/nonce/PKCE ligados a la sesión), 10.5.x (validación del ID Token y del logout token), 3.3.x (cookies `__Host-`, HttpOnly, SameSite) y 3.5.x (CSRF).

### Cited Findings

**V7 Session Management** — [0x16-V7-Session-Management.md](https://raw.githubusercontent.com/OWASP/ASVS/master/5.0/en/0x16-V7-Session-Management.md)
- 7.1.1 (L2): documentar el timeout de inactividad y la vida máxima absoluta; justificar desviaciones respecto a NIST SP 800-63B. ASVS dice que no es posible fijar límites universales.
- 7.1.2 (L2): documentar cuántas sesiones concurrentes se permiten por cuenta y qué pasa al llegar al máximo.
- 7.1.3 (L2): documentar los sistemas de sesión federada (SSO) y cómo se coordinan vida, terminación y reautenticación.
- 7.2.1 (L1): verificar el token de sesión solo en un servicio backend confiable.
- 7.2.2 (L1): tokens dinámicos (no claves estáticas).
- 7.2.3 (L1): tokens de referencia únicos, de CSPRNG, con ≥128 bits de entropía.
- 7.2.4 (L1): emitir un token de sesión nuevo en cada autenticación y reautenticación, y terminar el anterior (anti session fixation).
- 7.3.1 (L2): timeout de inactividad que obliga a reautenticar. 7.3.2 (L2): vida máxima absoluta que obliga a reautenticar.
- 7.4.1 (L1): tras logout o expiración, la sesión no se puede usar más. 7.4.2 (L1): terminar todas las sesiones al deshabilitar/borrar la cuenta. 7.4.3 (L2): opción de terminar otras sesiones tras cambio de factor. 7.4.4 (L2): logout visible en toda página autenticada. 7.4.5 (L2): un administrador puede terminar las sesiones de un usuario o de todos.
- 7.5.1 (L2): reautenticación completa antes de cambiar atributos sensibles de cuenta. 7.5.2 (L2): el usuario ve y termina sus sesiones. 7.5.3 (L3): autenticación adicional antes de operaciones muy sensibles.
- 7.6.1 (L2): documentar y aplicar la vida y terminación de sesión entre RP e IdP. 7.6.2 (L2): una sesión nueva solo se crea con acción explícita del usuario.

**V10 OAuth and OIDC** — [0x19-V10-OAuth-and-OIDC.md](https://raw.githubusercontent.com/OWASP/ASVS/master/5.0/en/0x19-V10-OAuth-and-OIDC.md)
- 10.1.1 (L2): con BFF, los access y refresh tokens solo son accesibles para el backend, no para JavaScript del navegador.
- 10.1.2 (L2): el cliente acepta códigos e ID Tokens solo de un flujo iniciado por la misma sesión del user agent; PKCE verifier, `state` y `nonce` impredecibles, por transacción y ligados al cliente y a la sesión.
- 10.2.1 (L2): protección contra request forgery del flujo de código, con PKCE o verificación de `state`.
- 10.2.2 (L2): con varios AS, defensa contra mix-up (exigir y validar `iss` en respuesta de autorización y de token).
- 10.2.3 (L3): pedir solo los scopes necesarios.
- 10.3.1–10.3.4 (L2) (resource server): aceptar solo tokens con su `aud`; autorizar con `sub`/`scope`; identificar usuario con `iss`+`sub`; verificar `acr`/`amr`/`auth_time` si se exige fuerza o recencia. 10.3.5 (L3): tokens sender-constrained (mTLS o DPoP).
- 10.4.x (requisitos del AS/IdP, relevantes para configurar el cliente en el IdP corporativo): 10.4.1 (L1) redirect URI con comparación exacta de string; 10.4.2 (L1) código de un solo uso; 10.4.3 (L1) código válido ≤10 min en L1/L2 y ≤1 min en L3; 10.4.4 (L1) sin implicit ni password grant; 10.4.6 (L2) PKCE obligatorio sin método `plain`; 10.4.8 (L2) refresh token con expiración absoluta; 10.4.10 (L2) clientes confidenciales se autentican en token/PAR/revocación; 10.4.13 (L3) PAR obligatorio; 10.4.14 (L3) solo tokens sender-constrained; 10.4.16 (L3) autenticación de cliente `private_key_jwt` o mTLS.
- 10.5.1 (L2): el RP verifica que `nonce` del ID Token coincide. 10.5.2 (L2): identificar al usuario por `sub` (no reasignable). 10.5.3 (L2): rechazar metadata cuyo `issuer` no coincide exactamente con el configurado. 10.5.4 (L2): `aud` del ID Token = `client_id`. 10.5.5 (L2): en back-channel logout, verificar `typ` = `logout+jwt`, claim `events` correcto, sin `nonce`; expiración corta (~2 min).
- 10.6.1 (L2, OP): solo response modes `code`, `ciba`, `id_token`, `id_token code`.

**V6 Authentication (vía IdP federado)** — [0x15-V6-Authentication.md](https://raw.githubusercontent.com/OWASP/ASVS/master/5.0/en/0x15-V6-Authentication.md)
- 6.1.1 (L1): documentar rate limiting y anti-automatización sin permitir bloqueo malicioso de cuentas. 6.3.1 (L1): controles contra credential stuffing y fuerza bruta.
- 6.3.3 (L2): MFA (o combinación de factores) para acceder; relajarlo exige justificación documentada.
- 6.3.4 (L2): documentar todas las rutas de autenticación; ninguna ruta no documentada.
- 6.8.1 (L2): con varios IdP, identificar al usuario por IdP + ID. 6.8.2 (L2): validar siempre la firma de las aserciones (JWT/SAML). 6.8.4 (L2): si una función exige fuerza/método/recencia, verificarla con `acr`/`amr`/`auth_time`; si el IdP no los entrega, asumir la fuerza mínima.

**V8 Authorization** — [0x17-V8-Authorization.md](https://raw.githubusercontent.com/OWASP/ASVS/master/5.0/en/0x17-V8-Authorization.md)
- 8.1.1 (L1) documentar reglas de acceso a nivel de función y de dato; 8.1.2 (L2) a nivel de campo.
- 8.2.1 (L1) acceso a funciones solo con permiso explícito; 8.2.2 (L1) acceso a cada dato solo con permiso explícito (IDOR/BOLA); 8.2.3 (L2) acceso a campos (BOPLA).
- 8.3.1 (L1) autorizar en una capa de servicio confiable (no en el cliente). 8.3.2 (L3) los cambios en atributos de autorización aplican de inmediato. 8.3.3 (L3) decidir con los permisos del consumidor original, no del intermediario.
- 8.4.1 (L2) controles entre tenants. 8.4.2 (L3) interfaces administrativas con varias capas (verificación continua, postura del dispositivo, riesgo contextual), no solo ubicación de red.

**V2 Validation and Business Logic** — [0x11-V2-Validation-and-Business-Logic.md](https://raw.githubusercontent.com/OWASP/ASVS/master/5.0/en/0x11-V2-Validation-and-Business-Logic.md)
- 2.2.1 (L1 decisiones de seguridad / L2+ toda entrada): validar contra allowlists, patrones, rangos o estructura. 2.2.2 (L1): validar en el servidor. 2.2.3 (L2): validar combinaciones de datos.
- 2.3.1 (L1) orden de los pasos del flujo; 2.3.3 (L2) operaciones transaccionales; 2.3.5 (L3) flujos de alto valor (p. ej. "safety overrides", acceso a datos clasificados) con aprobación de varias personas.
- 2.4.1 (L2): anti-automatización contra scraping, datos basura, agotamiento de cuota, DoS. 2.4.2 (L3): rechazar envíos más rápidos que un humano.

**V1 Encoding and Sanitization** — [0x10-V1-Encoding-and-Sanitization.md](https://raw.githubusercontent.com/OWASP/ASVS/master/5.0/en/0x10-V1-Encoding-and-Sanitization.md)
- 1.1.2 (L2) codificar como último paso antes del intérprete. 1.2.1 (L1) codificación por contexto (HTML, atributos, CSS, cabeceras HTTP). 1.2.2 (L1) codificar datos en URLs y permitir solo protocolos seguros. 1.2.3 (L1) codificar al construir JS/JSON. 1.2.4 (L1) consultas parametrizadas.
- 1.2.10 (L3): exportación CSV según RFC 4180; en hojas de cálculo, anteponer comilla simple a campos que empiezan con `=`, `+`, `-`, `@`, tab o null (formula injection).
- 1.3.1 (L1) sanitizar HTML con librería reconocida; 1.3.2 (L1) evitar `eval()`; 1.3.6 (L2) SSRF con allowlist de protocolo/dominio/ruta/puerto; 1.3.7 (L2) no construir plantillas con entrada no confiable; 1.5.2 (L2) deserialización con allowlist.

**V3 Web Frontend Security (cabeceras, cookies, CSRF)** — [0x12-V3-Web-Frontend-Security.md](https://raw.githubusercontent.com/OWASP/ASVS/master/5.0/en/0x12-V3-Web-Frontend-Security.md)
- 3.2.1 (L1): evitar que respuestas se rendericen en contexto equivocado (Sec-Fetch, CSP `sandbox` o `Content-Disposition: attachment`). 3.2.2 (L1): texto con `textContent`, no como HTML. 3.2.3 (L3): anti DOM clobbering.
- 3.3.1 (L1) `Secure` + prefijo `__Secure-`/`__Host-`; 3.3.2 (L2) `SameSite` según el propósito; 3.3.3 (L2) prefijo `__Host-` salvo cookie compartida; 3.3.4 (L2) `HttpOnly` en cookies de sesión; 3.3.5 (L3) nombre+valor <4096 bytes.
- 3.4.1 (L1) HSTS ≥1 año en toda respuesta, `includeSubDomains` desde L2. 3.4.2 (L1) CORS con origen fijo o allowlist. 3.4.3 (L2) CSP con `object-src 'none'` y `base-uri 'none'` más allowlist/nonce/hash; **L3 exige nonce o hash por respuesta**. 3.4.4 (L2) `nosniff`. 3.4.5 (L2) Referrer-Policy. 3.4.6 (L2) CSP `frame-ancestors` (X-Frame-Options se considera obsoleto). 3.4.7 (L3) CSP con `report-to`/reporting. 3.4.8 (L3) COOP `same-origin` o `same-origin-allow-popups` en documentos.
- 3.5.1 (L1) sin depender de preflight, validar peticiones a funciones sensibles con token anti-CSRF o cabecera no safelisted. 3.5.2 (L1) si se depende del preflight, asegurar que no se puede evitar (validar `Origin`/`Content-Type` o cabecera extra). 3.5.3 (L1) funciones sensibles solo con POST/PUT/PATCH/DELETE, o validar Sec-Fetch-*. 3.5.4 (L2) aplicaciones distintas en hostnames distintos. 3.5.5 (L2) descartar postMessage no confiable. 3.5.6 (L3) sin JSONP. 3.5.7 (L3) sin datos protegidos en respuestas de script. 3.5.8 (L3) recursos autenticados cross-origin solo con Sec-Fetch o CORP restrictivo.
- 3.6.1 (L3) assets externos solo estáticos, versionados y con SRI. 3.7.2 (L2) redirecciones externas solo a dominios en allowlist. 3.7.4 (L3) dominio en la lista de HSTS preload.

**V4 API and Web Service (incluye WebSocket)** — [0x13-V4-API-and-Web-Service.md](https://raw.githubusercontent.com/OWASP/ASVS/master/5.0/en/0x13-V4-API-and-Web-Service.md)
- 4.1.1 (L1) `Content-Type` correcto con charset. 4.1.3 (L2) cabeceras que pone un proxy/LB no las puede sobrescribir el usuario (aplica a `X-Forwarded-For`). 4.1.4 (L3) solo métodos HTTP soportados.
- 4.2.1 (L2) límites de mensaje HTTP correctos (anti request smuggling); 4.2.2–4.2.5 (L3) Content-Length coherente, sin `Transfer-Encoding` en HTTP/2-3, rechazo de CR/LF en cabeceras, longitud de URI/cabeceras salientes.
- 4.4.1 (L1) WSS; 4.4.2 (L2) validar `Origin` en el handshake WebSocket; 4.4.3–4.4.4 (L2) tokens dedicados obtenidos por la sesión HTTPS autenticada. ASVS no tiene sección propia para SSE (ver Gaps).

**V5 File Handling (descargas/exportaciones)** — [0x14-V5-File-Handling.md](https://raw.githubusercontent.com/OWASP/ASVS/master/5.0/en/0x14-V5-File-Handling.md)
- 5.3.2 (L1) rutas de archivo desde datos internos, no del usuario (path traversal). 5.4.1 (L2) ignorar/validar nombres de archivo del usuario y fijar el nombre en `Content-Disposition`. 5.4.2 (L2) codificar el nombre en la cabecera según RFC 6266. 5.1.1 (L2) documentar tipos y tamaños.

**V13 Configuration** — [0x22-V13-Configuration.md](https://raw.githubusercontent.com/OWASP/ASVS/master/5.0/en/0x22-V13-Configuration.md)
- 13.2.4/13.2.5 (L2) allowlist de destinos salientes (SSRF). 13.3.1 (L2) gestor de secretos, sin secretos en código ni artefactos de build (L3: HSM). 13.3.4 (L3) rotación de secretos. 13.4.1 (L1) sin `.git` desplegado. 13.4.2 (L2) sin modo debug en producción. 13.4.4 (L2) sin TRACE. 13.4.5 (L2) sin documentación/monitoreo expuestos. 13.4.6 (L3) sin versiones en banners. 13.1.3 (L3) timeouts cortos y reintentos acotados hacia dependencias.

**V16 Security Logging and Error Handling** — [0x25-V16-Security-Logging-and-Error-Handling.md](https://raw.githubusercontent.com/OWASP/ASVS/master/5.0/en/0x25-V16-Security-Logging-and-Error-Handling.md)
- 16.1.1 (L2) inventario de logs. 16.2.1 (L2) metadatos (cuándo, dónde, quién, qué). 16.2.2 (L2) relojes sincronizados, UTC. 16.2.4 (L2) formato estructurado. 16.2.5 (L2) no registrar credenciales; enmascarar o hashear tokens de sesión.
- 16.3.1 (L2) registrar todo intento de autenticación. 16.3.2 (L2) registrar autorizaciones fallidas; **L3: registrar todas las decisiones de autorización y el acceso a datos sensibles**. 16.3.3 (L2) registrar intentos de saltar validación, lógica y anti-automatización. 16.3.4 (L2) registrar errores inesperados y fallas de controles (p. ej. TLS hacia backend).
- 16.4.1 (L2) codificar para evitar log injection. 16.4.2 (L2) proteger logs. 16.4.3 (L2) enviar logs a un sistema separado.
- 16.5.1 (L2) mensajes de error genéricos sin trazas, SQL, claves ni tokens. 16.5.2 (L2) degradación segura cuando falla un recurso externo. 16.5.3 (L2) fallar cerrado (no procesar tras error de validación). 16.5.4 (L3) handler de último recurso para excepciones no capturadas.

### Inferences
- Para GC-HUB, los valores de timeout son una decisión documentada (ADR), no un número de ASVS. La OWASP Session Management Cheat Sheet da referencias (ver pregunta 7).
- El módulo de decisiones sobre hallazgos y exportación de evidencia es candidato a L3: aplicaría 16.3.2 L3 (registrar todas las decisiones de autorización), 3.4.3 L3 (CSP con nonce por respuesta), 3.4.8 (COOP), 7.5.3 (reautenticación para operaciones muy sensibles) y 2.3.5 (aprobación de varias personas para flujos de alto valor).
- El patrón "404 fuera de alcance" cumple 8.2.2 y además evita enumeración; conviene registrarlo como autorización fallida (16.3.2) aunque se responda 404.
- 1.2.10 (formula injection) aplica si la exportación de evidencia genera CSV/XLSX.

### Gaps
- ASVS 5.0 no tiene una sección específica para Server-Sent Events. Lo más cercano es V4.4 (WebSocket: Origin, sesión) y 2.4.1 (anti-automatización). No encontré requisito ASVS sobre límite de conexiones SSE concurrentes.
- Los textos se leyeron de la rama `master`; no comparé contra el tag `v5.0.0` para detectar cambios posteriores a la publicación (mayo 2025).

---

## 2. OWASP Top 10 2025: lista final, novedades y mapeo al stack

### Takeaway
La lista final 2025 tiene dos categorías nuevas relevantes para este stack: A03 Software Supply Chain Failures y A10 Mishandling of Exceptional Conditions. Broken Access Control sigue en A01.

### Cited Findings
- Lista oficial: A01 Broken Access Control; A02 Security Misconfiguration; A03 Software Supply Chain Failures; A04 Cryptographic Failures; A05 Injection; A06 Insecure Design; A07 Authentication Failures; A08 Software or Data Integrity Failures; A09 Security Logging and Alerting Failures; A10 Mishandling of Exceptional Conditions — [OWASP Top 10:2025](https://top10.owasp.org/2025)
- La página índice no da fecha exacta de publicación ni el detalle de cambios respecto a 2021 — [OWASP Top 10:2025](https://top10.owasp.org/2025)

### Inferences
Mapeo propuesto al stack (inferencia, no texto de OWASP):
- A01 Broken Access Control → `requirePermission` en cada handler, alcance por punto con 404, sin confiar en `routeRules`/middleware de cliente para autorización (ver advisories de Nuxt en pregunta 4), SSRF (si OWASP lo integró en A01, ver Gaps).
- A02 Security Misconfiguration → `nuxt-security` (CSP, HSTS), devtools desactivado en producción, sin source maps públicos, sin `runtimeConfig.public` con secretos, sin caché compartida en rutas con datos de usuario.
- A03 Software Supply Chain Failures → lockfile, `minimumReleaseAge`, actualizaciones rápidas de Nuxt/h3/devtools (hubo 8 advisories en julio 2026 y 4 en mayo 2026).
- A05 Injection → Zod, sin `v-html`, sin `vue.runtimeCompiler` (vector de RCE en islands), `navigateTo(external)` sin datos de usuario.
- A07 Authentication Failures → OIDC con PKCE+state+nonce, rotación de sesión, logout en servidor.
- A09 Logging and Alerting → V16.
- A10 Mishandling of Exceptional Conditions → V16.5 (fallar cerrado, errores genéricos, degradación segura cuando falla Valkey o el IdP; decidir si el rate limiter falla abierto o cerrado si Valkey no responde).

### Gaps
- No leí la introducción de Top 10 2025 (`0x00_2025-Introduction`). Por memoria de entrenamiento (SIN VERIFICAR con fuente en esta sesión): SSRF (A10:2021) se integró en A01:2025, y A03:2025 amplía "Vulnerable and Outdated Components" (A06:2021). El redactor debe confirmar en https://top10.owasp.org/2025 antes de afirmarlo.

---

## 3. OAuth para aplicaciones de navegador (BFF) y RFC 9700: controles exigidos

### Takeaway
El borrador "OAuth 2.0 for Browser-Based Applications" ya es RFC 10017 (BCP 212, agosto 2026) según Datatracker. Para un BFF exige cliente confidencial, cookies `Secure`+`HttpOnly` (recomienda `SameSite=Strict`, `Path=/` y prefijo `__Host-Http-`), una defensa CSRF explícita y que la sesión termine cuando el refresh token deja de ser válido. RFC 9700 (enero 2025) exige PKCE S256, `state`/`nonce` por transacción, defensa de mix-up con `iss` (RFC 9207) y prohíbe ROPC.

### Cited Findings
**RFC 10017 (antes draft-ietf-oauth-browser-based-apps, rev. 27)** — [Datatracker](https://datatracker.ietf.org/doc/draft-ietf-oauth-browser-based-apps/)
- Estado: RFC 10017, Best Current Practice (BCP 212), agosto 2026; última actualización 2026-08-21.
- 6.1.3.1: el BFF es cliente confidencial con credenciales registradas y usa Authorization Code grant; PKCE forma parte del flujo (6.1.1, 6.1.4.2).
- 6.1.3.2: cookies con `Secure` y `HttpOnly` obligatorios; recomienda `SameSite=Strict`, `Path=/`, prefijo `__Host-Http-`, sin atributo `Domain`. El prefijo `__Host-Http-` mitiga session fixation desde subdominios.
- 6.1.3.3: el BFF DEBE implementar defensa CSRF. SameSite solo no basta si hay subdominios hermanos en el mismo site (6.1.3.3.1). Recomienda exigir una cabecera personalizada en cada petición; un despliegue de mismo origen también evita el problema (6.1.3.3.2). Tokens anti-forgery/double-submit son opción (6.1.3.3.3).
- 6.1.3.6: si el BFF hace proxy hacia APIs, allowlist de hosts y rutas destino.
- 6.1.2.2: el BFF se autentica al refrescar; la vida de la sesión debería igualar la vida máxima del refresh token, y la sesión termina cuando el refresh token deja de ser válido.
- 6.1.2.3: tokens en servidor, ligados a la sesión; la sesión en servidor da más control de revocación.
- 6.1.3.7: autenticación de cliente basada en clave y tokens sender-constrained como opciones avanzadas (no obligatorias).
- La sección BFF no menciona la verificación de `Origin` ni Fetch Metadata (según el extractor).

**RFC 9700 — OAuth 2.0 Security BCP (BCP 240, enero 2025)** — [RFC 9700](https://www.rfc-editor.org/rfc/rfc9700.html)
- 2.1.1: PKCE obligatorio para clientes públicos y recomendado para confidenciales; solo método S256. Challenges/nonces por transacción y ligados al cliente y al user agent.
- 2.1.1, 4.5.3.2: prevenir inyección de código con PKCE o `nonce`; validar el `nonce` del ID Token y descartar tokens hasta validarlo.
- 2.1, 4.7.1: prevenir CSRF; `state` de un solo uso ligado al user agent, salvo que PKCE/nonce den la protección y el AS soporte PKCE. Si `state` lleva datos, protegerlo contra manipulación.
- 2.1, 4.1.3: el AS compara redirect URI por igualdad exacta de string.
- 2.1, 4.4.2.1: defensa de mix-up con el parámetro `iss` (RFC 9207) cuando el cliente habla con varios AS; guardar el issuer por petición y abortar si no coincide.
- 2.2.2, 4.14: refresh tokens de clientes públicos sender-constrained o con rotación.
- 2.1.2: evitar implicit (`token`). 2.4: ROPC "MUST NOT be used".
- 2.1, 4.11: sin open redirectors. 4.3.2: sin tokens en query. 2.3: tokens con mínimo privilegio y audiencia restringida.
- 4.2.4: la página que recibe la respuesta de autorización no carga contenido de terceros; usar Referrer-Policy e invalidar `state` tras el primer uso. 4.3.1: response mode form_post evita códigos en el historial.

**ASVS 5.0 V10 (complementa)** — [0x19-V10](https://raw.githubusercontent.com/OWASP/ASVS/master/5.0/en/0x19-V10-OAuth-and-OIDC.md)
- Back-channel logout: 10.5.5 (validar `logout+jwt`, `events`, sin `nonce`, expiración ~2 min). Validar `iss` de metadata (10.5.3), `aud` (10.5.4), `sub` (10.5.2).

### Inferences
- GC-HUB usa `SameSite=Lax`. RFC 10017 recomienda `Strict` y el prefijo `__Host-Http-`. Con Lax, la defensa CSRF debe venir de otra capa (cabecera personalizada, `Origin` o Fetch Metadata). Un solo origen sin CORS cumple 6.1.3.3.2 solo si todas las mutaciones exigen una cabecera no safelisted o `Content-Type: application/json` verificado.
- La cookie de la transacción OIDC (state/nonce/verifier entre `/login` y `/callback`) necesita `SameSite=Lax` (el callback es una navegación cross-site de nivel superior). La cookie de sesión posterior puede ser `Strict` si la UX lo permite (enlaces entrantes desde correo o Teams abrirían sin sesión la primera petición).
- Con un solo IdP, la defensa de mix-up (RFC 9207) es menos crítica, pero validar `iss` en la respuesta si el IdP lo envía cuesta poco.
- Back-channel logout del IdP corporativo: recibir el `logout_token`, validarlo según 10.5.5 y borrar todas las sesiones de ese `sid`/`sub` en Valkey (7.4.1, 7.6.1).

### Gaps
- No leí los últimos 44 000 caracteres de RFC 10017 ni los últimos 42 000 de RFC 9700 (clickjacking 4.16 y secciones posteriores). No verifiqué el número RFC 10017 en rfc-editor.org; proviene solo de Datatracker vía el extractor.
- No consulté OpenID Connect Back-Channel Logout 1.0 directamente; los requisitos citados vienen de ASVS 10.5.5.

---

## 4. Vulnerabilidades conocidas 2024–2026 de Nuxt, Nitro, h3, Vite, nuxt-security y guía de hardening

### Takeaway
2026 tuvo dos olas de advisories de Nuxt (mayo: 4.4.6; julio: 4.5.1 y devtools 3.3.1) y más fixes en octubre–noviembre (4.6.0, 4.6.4). Los patrones repetidos son: confiar en `routeRules`/middleware de ruta como control de autorización, server islands/componentes `.server.vue`, caché (`cache`/`swr`/`isr`) en páginas con datos de usuario, y servidores de desarrollo expuestos. h3 tuvo request smuggling (TE.TE) y path traversal en `serveStatic`. GC-HUB en Nuxt 4.6.4 ya incluye los fixes listados.

### Cited Findings
**Nuxt — julio 2026 (Nuxt 4.5.1 / 3.21.10, @nuxt/devtools 3.3.1)** — [Nuxt blog](https://nuxt.com/blog/v4-5-security); [Vercel](https://vercel.com/changelog/nuxt-july-2026-security-advisory); [Netlify](https://www.netlify.com/changelog/2026-07-27-nuxt-security-vulnerabilities/)
- GHSA-9473-5f9j-94wq (High): RCE en servidor vía props de server islands; un `template` inyectado se compila con el runtime compiler de Vue. Requiere `vue.runtimeCompiler` (desactivado por defecto) y islands cuyos props llegan a resolución dinámica de componentes (`<component :is>`, `h()`, props polimórficos `as`/`asChild` como en reka-ui) — [Nuxt blog](https://nuxt.com/blog/v4-5-security); [GHSA](https://github.com/advisories/GHSA-9473-5f9j-94wq)
- GHSA-48hr-524c-v5w3 (Medium): instanciación de componentes no autorizada vía props de island no declarados (attribute fallthrough). Hardening: declarar props o `inheritAttrs: false` — [Nuxt blog](https://nuxt.com/blog/v4-5-security)
- GHSA-hxvh-4h3w-prp9 (High): bypass de autorización por `routeRules` + `appMiddleware` con claves en mayúsculas (enrutado case-insensitive); regresión del fix de CVE-2026-53721. Actualizar a 4.4.7 no basta — [Nuxt blog](https://nuxt.com/blog/v4-5-security); [Vercel](https://vercel.com/changelog/nuxt-july-2026-security-advisory)
- GHSA-hxcr-hm88-mpq6 y GHSA-9pgf-384g-p7mv (High): DoS de server components (`/__nuxt_island`), sin autenticación — [Nuxt blog](https://nuxt.com/blog/v4-5-security)
- GHSA-wm8w-6qjm-cv43 (High): divulgación entre usuarios de `_payload.json` cacheado en páginas autenticadas con reglas `cache`/`swr`/`isr`; afecta Nuxt ≥4.4.0. Tras actualizar hay que purgar CDN/edge — [Nuxt blog](https://nuxt.com/blog/v4-5-security)
- GHSA-279x-mwfv-vcqv (Critical, solo desarrollo): RCE en Nuxt DevTools por RPC sin autenticación sobre el socket HMR de Vite; alcanzable desde un sitio malicioso visitado mientras corre `nuxt dev` — [Nuxt blog](https://nuxt.com/blog/v4-5-security)
- GHSA-7c4v-fwgw-9rf7 (Low): el dev server con `--host` revela la ruta absoluta del proyecto — [Vercel](https://vercel.com/changelog/nuxt-july-2026-security-advisory)

**Nuxt — mayo 2026 (Nuxt 4.4.6 / 3.21.6)** — [Netlify](https://www.netlify.com/changelog/2026-05-19-nuxt-security-vulnerabilities.md)
- CVE-2026-47200 / GHSA-hg3f-28rg-4jxj: bypass de route middleware vía endpoints de island de páginas `.server.vue` cuando la autenticación depende solo del route middleware. Islands activos por defecto en Nuxt 4.
- CVE-2026-46342 / GHSA-g8wj-3cr3-6w7v: respuesta de island no validada contra los props; XSS si una caché upstream usa solo el path como clave y se renderizan props con sinks HTML.
- CVE-2026-45669 / GHSA-fx6j-w5w5-h468: XSS reflejado con `navigateTo(url, { external: true })` y URL no confiable.
- CVE-2026-45670 / GHSA-6m52-m754-pw2g: dev server con webpack/rspack expone código en LAN (solo desarrollo).

**Nuxt — otoño 2026** — [GHSA-jjm6-p2m9-9w4x](https://github.com/advisories/GHSA-jjm6-p2m9-9w4x); [GHSA-f3x9-2chm-73c8](https://github.com/advisories/GHSA-f3x9-2chm-73c8)
- GHSA-jjm6-p2m9-9w4x (Low, 16 oct 2026): URL `javascript:` con carácter de control ejecuta desde `<NuxtLink>` si no hay `pages/`; fix en 4.6.0. Nuxt 3 llegó a fin de vida el 31 jul 2026 y no recibe este fix.
- GHSA-f3x9-2chm-73c8 (Moderate, 2 nov 2026): `%2F` codificado en la ruta evita `routeRules` en rutas catch-all (fix incompleto de GHSA-6gq8-jgmh-3ffp); fix en 4.6.4.
- Enero 2025: GHSA-4gf7-ff8x-hq99, el dev server (webpack/rspack) permite lectura de código desde un sitio malicioso — [GitHub](https://github.com/nuxt/nuxt/security/advisories/GHSA-4gf7-ff8x-hq99)
- Otros listados por GitLab: CVE-2026-71319 (devtools, RPC sin autenticación) y CVE-2026-119201 (dev server expone appSecret) — [GitLab devtools](https://advisories.gitlab.com/npm/@nuxt/devtools/CVE-2026-71319/); [GitLab vite-builder](https://advisories.gitlab.com/npm/@nuxt/vite-builder/CVE-2026-119201/)

**h3** —
- GHSA-mp2g-9vg9-f4cg (publicado 15 ene 2026): request smuggling TE.TE en h3 v1 ≤1.15.4; la comprobación de `Transfer-Encoding` era sensible a mayúsculas (`ChuNked`). Fix en 1.15.5 — [h3 advisory](https://github.com/h3js/h3/security/advisories/GHSA-mp2g-9vg9-f4cg)
- GHSA-wr4h-v87w-p3r7 / CVE-2026-86253: path traversal con `%2e%2e` en `serveStatic()` (Node); fix en 1.15.6 y 2.0.1-rc.15 — [GitLab](https://advisories.gitlab.com/pkg/npm/h3/GHSA-wr4h-v87w-p3r7/)
- GHSA-72gr-qfp7-vwhw: doble decodificación `%252e%252e` evita `resolveDotSegments()` en `serveStatic`; fix en 1.15.9 — [GitLab](https://advisories.gitlab.com/npm/h3/GHSA-72gr-qfp7-vwhw/)
- `getRequestIP(event, { xForwardedFor: true })` devuelve la **primera** entrada de `X-Forwarded-For`, que controla el cliente; anula listas de IP, rate limits y logs de auditoría. La documentación recomienda configurar `trustProxy` y usar la opción solo si un proxy propio sobrescribe la cabecera. `getRequestHost`/`getRequestURL` con `xForwardedHost` son falsificables y no sirven para checks de CSRF/origen. `assertBodySize(event, limit)` limita el cuerpo (413) — [h3 docs, request utils](https://h3.dev/utils/request) (documentación de h3 v2)

**nuxt-security**
- No encontré advisories GHSA para el paquete `nuxt-security` en 2024–2026 (búsqueda sin resultados específicos) — [búsqueda: GitLab/Tenable/Netlify, sin coincidencias de nuxt-security](https://advisories.gitlab.com/pkg/npm/@nuxt/nitro-server/)

### Inferences
- GC-HUB (Nuxt 4.6.4 según AGENTS.md) ya incluye todos los fixes listados de Nuxt. Hay que verificar en `pnpm-lock.yaml` las versiones resueltas de `h3` (≥1.15.9 si es v1), `@nuxt/devtools` (≥3.3.1) y `@nuxt/nitro-server`.
- La regla de AGENTS.md que prohíbe `.server.vue` y `experimental.componentIslands` elimina la superficie de 5 de los advisories (CVE-2026-47200, CVE-2026-46342, GHSA-9473, GHSA-48hr, DoS de islands). Conviene verificar que el endpoint `/__nuxt_island` responde 404 en producción, porque Nuxt 4 activa islands por defecto según Netlify.
- La regla que prohíbe caché compartida en rutas con datos de usuario neutraliza GHSA-wm8w-6qjm-cv43.
- `routeRules` y el middleware de ruta no son controles de autorización (dos bypass en 2026: GHSA-hxvh y GHSA-f3x9). Esto respalda `requirePermission` en cada handler.
- El rate limit por IP es inseguro si usa `xForwardedFor: true` detrás de un proxy que añade (no sobrescribe) la cabecera. Usar la IP del proxy de confianza más cercano o `trustProxy` con número de saltos fijo; cumple ASVS 4.1.3.
- DevTools: es un riesgo para el puesto del desarrollador (RCE desde un sitio web). `make dev` debería fijar devtools ≥3.3.1 o desactivarlo, y no exponer el dev server con `--host` fuera de Docker.

### Gaps
- No consulté el índice completo de advisories de `nuxt/nuxt`, `nitrojs/nitro`, `vitejs/vite` ni `Baroshem/nuxt-security`. Vite tuvo varios `server.fs.deny` bypass en 2025 (memoria de entrenamiento, SIN VERIFICAR en esta sesión).
- Las fechas de publicación difieren entre fuentes (Hacktron indica ~5 ago 2026 para los de julio) — [Hacktron](https://www.hacktron.ai/security-changelog/nuxt).
- No verifiqué si Nuxt 4.6 usa h3 v1 o v2; la documentación de `getRequestIP` citada es de h3 v2.

---

## 5. CSP para Nuxt SSR, Trusted Types, COOP/COEP/CORP, Permissions-Policy

### Takeaway
nuxt-security soporta CSP estricta con nonce por respuesta y `'strict-dynamic'` en SSR (cabecera), y hashes en SSG. ASVS 3.4.3 L3 exige nonce o hash por respuesta, y 3.4.8 L3 exige COOP. Los estilos suelen requerir `'unsafe-inline'` en `style-src`.

### Cited Findings
- nuxt-security recomienda `script-src 'nonce-{{nonce}}' 'strict-dynamic'`; en SSR la política va en cabecera con nonce; en SSG va en `<meta>` con hashes — [nuxt-security: Strict CSP](https://nuxt-security.vercel.app/advanced/strict-csp)
- Con `'strict-dynamic'` se ignoran las allowlists de dominios; los scripts externos se cargan con `useScript` — [nuxt-security: Strict CSP](https://nuxt-security.vercel.app/advanced/strict-csp)
- `'strict-dynamic'` no aplica a `style-src`; los estilos dinámicos normalmente requieren `'unsafe-inline'` en `style-src` — [nuxt-security: Strict CSP](https://nuxt-security.vercel.app/advanced/strict-csp)
- Volver a `'unsafe-inline'` en `script-src` no es una CSP estricta — [nuxt-security: Strict CSP](https://nuxt-security.vercel.app/advanced/strict-csp)
- CSP por ruta: la navegación del cliente conserva la política de la primera página; se necesita recarga completa — [nuxt-security: Strict CSP](https://nuxt-security.vercel.app/advanced/strict-csp)
- ASVS: 3.4.3 (L2 CSP con `object-src 'none'` y `base-uri 'none'`; L3 nonce/hash por respuesta), 3.4.6 (L2 `frame-ancestors`), 3.4.7 (L3 reporting), 3.4.8 (L3 COOP `same-origin`), 3.5.8 (L3 CORP o Sec-Fetch en recursos autenticados), 3.6.1 (L3 SRI en assets externos) — [ASVS V3](https://raw.githubusercontent.com/OWASP/ASVS/master/5.0/en/0x12-V3-Web-Frontend-Security.md)

### Inferences
- Política objetivo para GC-HUB: `default-src 'self'; script-src 'self' 'nonce-…' 'strict-dynamic'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'; connect-src 'self'` (SSE es mismo origen), más `report-to` para L3.
- Un nonce por respuesta es incompatible con caché HTML compartida; es otra razón para no cachear páginas.
- `Cross-Origin-Opener-Policy: same-origin` y `Cross-Origin-Resource-Policy: same-origin` son de bajo costo en una app de un solo origen. COEP `require-corp` solo si no hay recursos de terceros (Tailwind/Jost se sirven localmente).
- `Permissions-Policy` puede negar cámara, micrófono, geolocalización, etc.

### Gaps
- No encontré en esta sesión documentación de nuxt-security sobre Trusted Types ni guía oficial de ASVS sobre Trusted Types o Permissions-Policy (ASVS V3 no las nombra según el extractor). Recomendar Trusted Types queda SIN FUENTE en estas notas.
- No leí la documentación de nuxt-security de rate limiter, XSS validator y request size limiter.

---

## 6. CSRF con SameSite=Lax más verificación de Origin; Fetch Metadata

### Takeaway
OWASP considera `Sec-Fetch-Site` "the primary signal for CSRF protection", pero exige verificar `Origin` como respaldo obligatorio y trata SameSite como defensa en profundidad. RFC 10017 exige al BFF una defensa CSRF explícita y recomienda una cabecera personalizada en cada petición.

### Cited Findings
- `Sec-Fetch-Site` es la señal principal: rechazar métodos no seguros con `cross-site`, permitir `same-origin`, tratar `same-site` con cuidado; desplegar primero en modo log — [OWASP CSRF Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Cross-Site_Request_Forgery_Prevention_Cheat_Sheet.html)
- Fetch Metadata no es completa: verificar `Origin` es "a mandatory requirement" como respaldo porque navegadores antiguos no envían `Sec-Fetch-*` y los intermediarios pueden quitarlas — [OWASP CSRF Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Cross-Site_Request_Forgery_Prevention_Cheat_Sheet.html)
- Verificación de `Origin`: comparar el origen completo; `Origin` ausente o `null` no prueba mismo origen; confiar en `X-Forwarded-Host` solo desde proxies que lo sobrescriben — [OWASP CSRF Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Cross-Site_Request_Forgery_Prevention_Cheat_Sheet.html)
- SameSite es por dominio registrable (subdominios hermanos son same-site); Lax envía cookies en navegación GET de nivel superior; "does not replace a proper CSRF defense in most deployments" — [OWASP CSRF Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Cross-Site_Request_Forgery_Prevention_Cheat_Sheet.html)
- Login CSRF: ligar el inicio del login a una pre-sesión y crear una sesión nueva al autenticar — [OWASP CSRF Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Cross-Site_Request_Forgery_Prevention_Cheat_Sheet.html)
- Sin GET con efectos — [OWASP CSRF Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Cross-Site_Request_Forgery_Prevention_Cheat_Sheet.html); ASVS 3.5.3 — [ASVS V3](https://raw.githubusercontent.com/OWASP/ASVS/master/5.0/en/0x12-V3-Web-Frontend-Security.md)
- BFF: SameSite insuficiente con subdominios hermanos; cabecera personalizada en cada petición recomendada — [RFC 10017 / Datatracker](https://datatracker.ietf.org/doc/draft-ietf-oauth-browser-based-apps/)
- `getRequestHost` con `xForwardedHost` es falsificable; no usarlo para checks de origen — [h3 docs](https://h3.dev/utils/request)

### Inferences
- Combinación recomendada para GC-HUB: (1) middleware Nitro que rechaza métodos no seguros con `Sec-Fetch-Site: cross-site`; (2) si falta `Sec-Fetch-Site`, exigir `Origin` igual al origen configurado (constante de `runtimeConfig`, no derivado de `Host`); (3) `Content-Type: application/json` obligatorio en mutaciones (fuerza preflight cross-origin, ASVS 3.5.2); (4) SameSite=Lax como capa extra.
- El sitio de BHP probablemente comparte dominio registrable con otras apps internas (subdominios hermanos). En ese caso SameSite no protege entre ellas y la verificación de origen es imprescindible.
- `/api/auth/logout` debe ser POST para evitar logout CSRF.

### Gaps
- Ninguna.

---

## 7. Sesiones: timeouts, rotación al login, revocación, sesiones concurrentes, logout global

### Takeaway
ASVS no fija valores; OWASP Session Management Cheat Sheet sugiere 15–30 min de inactividad en aplicaciones de bajo riesgo (2–5 min en alto valor) y 4–8 h de vida absoluta para aplicaciones de oficina. RFC 10017 añade que la sesión no debe sobrevivir al refresh token.

### Cited Findings
- Idle 2–5 min (alto valor) o 15–30 min (bajo riesgo); absoluto de ejemplo 4–8 h — [OWASP Session Management Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html)
- Regenerar el ID tras autenticación y tras cambios de permisos o rol; destruir el anterior — [OWASP Session Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html); ASVS 7.2.4 — [ASVS V7](https://raw.githubusercontent.com/OWASP/ASVS/master/5.0/en/0x16-V7-Session-Management.md)
- Cookie ejemplo: `__Host-SessionID=…; Secure; HttpOnly; SameSite=Strict; Path=/` — [OWASP Session Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html)
- Logout: invalidar en servidor todos los IDs de la sesión lógica (incluidos rotados); `Clear-Site-Data: "cache", "cookies", "storage"`; `Cache-Control: no-store` en respuestas con datos de sesión — [OWASP Session Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html)
- Sesiones simultáneas: decisión de diseño; permitir ver y terminar sesiones — [OWASP Session Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html); ASVS 7.1.2, 7.4.5, 7.5.2 — [ASVS V7](https://raw.githubusercontent.com/OWASP/ASVS/master/5.0/en/0x16-V7-Session-Management.md)
- Entropía ≥128 bits de CSPRNG — ASVS 7.2.3 — [ASVS V7](https://raw.githubusercontent.com/OWASP/ASVS/master/5.0/en/0x16-V7-Session-Management.md)
- Sesión ≤ vida del refresh token — [RFC 10017 §6.1.2.2](https://datatracker.ietf.org/doc/draft-ietf-oauth-browser-based-apps/)

### Inferences
- Para una torre de control que se mira en turnos, un idle de 30 min con absoluto de 8–12 h (un turno) es defendible si se documenta (7.1.1). El SSE mantiene la conexión viva: el timeout de inactividad debe medir acciones del usuario, no tráfico SSE, o la sesión nunca expira.
- Valkey facilita 7.4.2/7.4.5: un índice `user:{sub} → set de session IDs` permite logout global y terminación administrativa; el mismo índice sirve para el back-channel logout.
- Cambio de rol en el IdP: si el rol se toma solo al login, aplica hasta el siguiente login (8.3.2 L3 pide efecto inmediato). Mitigación: vida absoluta corta o refresco periódico de claims.
- Las conexiones SSE abiertas deben cerrarse al revocar la sesión (7.4.1); si no, siguen recibiendo datos.

### Gaps
- No encontré valores numéricos oficiales en ASVS 5.0 ni consulté NIST SP 800-63B-4 directamente (ASVS remite a él).

---

## 8. Rate limiting y DoS: por usuario vs por IP, confianza en X-Forwarded-For, límites de conexiones SSE

### Takeaway
ASVS 2.4.1 (L2) exige anti-automatización y 6.1.1 exige documentarla sin facilitar bloqueos maliciosos. La IP del cliente solo es confiable si la pone un proxy propio (ASVS 4.1.3); h3 advierte que `xForwardedFor: true` toma la primera entrada, que controla el atacante.

### Cited Findings
- 2.4.1 (L2) anti-automatización contra scraping, cuota, DoS; 2.1.3 (L2) límites por usuario y globales documentados — [ASVS V2](https://raw.githubusercontent.com/OWASP/ASVS/master/5.0/en/0x11-V2-Validation-and-Business-Logic.md)
- 6.1.1 (L1) documentar rate limiting sin permitir lockout malicioso; 6.3.1 (L1) contra fuerza bruta — [ASVS V6](https://raw.githubusercontent.com/OWASP/ASVS/master/5.0/en/0x15-V6-Authentication.md)
- 4.1.3 (L2) el usuario no puede sobrescribir cabeceras de intermediarios — [ASVS V4](https://raw.githubusercontent.com/OWASP/ASVS/master/5.0/en/0x13-V4-API-and-Web-Service.md)
- `getRequestIP` con `xForwardedFor: true` usa la primera entrada (falsificable); usar `trustProxy` — [h3 docs](https://h3.dev/utils/request)
- `assertBodySize` para limitar cuerpos (413) — [h3 docs](https://h3.dev/utils/request)
- DoS no autenticado vía `/__nuxt_island` (cuerpo grande, `v-for` sobre props) — [Nuxt blog](https://nuxt.com/blog/v4-5-security)
- 13.1.2/13.2.6 (L3) documentar y respetar límites de conexión; 16.5.2 (L2) degradación segura si falla un recurso externo — [ASVS V13](https://raw.githubusercontent.com/OWASP/ASVS/master/5.0/en/0x22-V13-Configuration.md); [ASVS V16](https://raw.githubusercontent.com/OWASP/ASVS/master/5.0/en/0x25-V16-Security-Logging-and-Error-Handling.md)

### Inferences
- En una red corporativa muchos usuarios comparten IP de salida (NAT/proxy). Un límite solo por IP puede bloquear a todo un sitio. Combinar: por IP en rutas anónimas (`/login`, `/callback`) y por `sub` de sesión en rutas autenticadas.
- Fixed window permite ráfagas de 2× en el borde de la ventana; sliding window o token bucket reduce eso.
- SSE: limitar conexiones concurrentes por sesión y por usuario (p. ej. contador en Valkey con TTL), timeout máximo de stream que obliga a reconectar y revalidar la sesión, y heartbeat. Navegadores con HTTP/1.1 limitan a 6 conexiones por origen; con HTTP/2 el límite lo pone el servidor.
- Decidir y documentar si el rate limiter falla cerrado o abierto si Valkey no responde (A10:2025, 16.5.3).

### Gaps
- No encontré fuente autoritativa (OWASP/IETF) con cifras concretas de rate limit ni de conexiones SSE por usuario. El dato de 6 conexiones por origen en HTTP/1.1 es memoria de entrenamiento (SIN FUENTE en esta sesión).
- No leí la documentación del rate limiter de nuxt-security.

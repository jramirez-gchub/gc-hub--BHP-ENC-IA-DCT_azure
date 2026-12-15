# 0033. Acceso al ambiente DEV de AKS con oauth2-proxy y Microsoft Entra ID

- Estado: Propuesta. Necesita la validación del dueño del tenant de Entra ID y del clúster.
- Fecha: 2026-12-15
- Relacionado: [0002](0002-autenticacion-bff-oidc.md) (login OIDC del BFF), [0032](0032-ambiente-dev-con-simulacion-en-aks.md) (ambiente DEV en AKS).
- Reemplaza: ADR 0032, punto 7, en la parte de la lista de IP de las personas.

## Contexto

En el ambiente DEV de AKS (ADR 0032), la lista de IP del Ingress y del balanceador UDP era el control principal:

- El IdP de desarrollo (`mock-oauth2-server`) acepta cualquier usuario y cualquier rol.
- `web` corre con `nuxt dev`. El servidor de desarrollo entrega código fuente y errores de build sin login.
- `web` no puede usar la imagen `runtime`: `tower-guard.ts` rechaza la simulación con `NODE_ENV=production` (ADR 0020).

Las IP de las personas cambian. La lista no escala y bloquea a quien trabaja desde otra red. El usuario pidió (2026-12-15) reemplazar la lista de IP con un login de Microsoft Entra ID.

Otros datos:

- Microsoft dejó de dar soporte al NGINX del add-on App Routing en noviembre de 2026. Recomienda migrar a Gateway API (App Routing con Istio). Esa implementación no acepta `EnvoyFilter` ni anotaciones de NGINX.
- oauth2-proxy v7.15.6 (2026-11-05) tiene el proveedor `entra-id` con Workload Identity: no necesita un client secret. v7.15.5 corrigió 2 avisos críticos de omisión de la autenticación.

## Decisión

1. **oauth2-proxy como proxy inverso.** Cada host tiene su propio Deployment: `oauth2-proxy-web` (delante de `web`) y `oauth2-proxy-idp` (delante del IdP de desarrollo). El Ingress envía todo el tráfico de las personas a oauth2-proxy. No se usan las anotaciones `auth-url` de NGINX: el mismo diseño sirve con Gateway API.
2. **Proveedor `entra-id`, tenant propio.** Emisor `https://login.microsoftonline.com/<TENANT_ID>/v2.0` y `entra_id_allowed_tenants` igual a ese tenant. PKCE `S256`.
3. **Sin client secret.** oauth2-proxy usa Workload Identity: credencial federada del App registration para la ServiceAccount `gchub-dev/oauth2-proxy`. El secreto de la cookie (32 bytes aleatorios, base64 URL-safe) está en Key Vault y llega por el driver Secrets Store CSI. El driver lo lee con el mismo App registration, que tiene "Key Vault Secrets User" solo sobre ese secreto. oauth2-proxy no usa la identidad compartida `gchub-dev-secrets`, que lee todo el Key Vault.
4. **Entra ID decide quién entra.** La Enterprise application tiene "Assignment required" = Yes. Una persona asigna usuarios o grupos. oauth2-proxy acepta cualquier dominio de correo del tenant.
5. **Cookie.** Nombre `__Host-gchub-auth`: `Secure`, `HttpOnly`, `SameSite=Lax`, ruta `/`, sin `Domain`. Sin el scope `offline_access`, Entra ID no entrega un refresh token: la sesión termina cuando vence el ID token (cerca de 1 h) y la persona hace login otra vez. En ese login Entra ID comprueba otra vez la asignación. La cookie dura 8 h como máximo.
6. **Nada de la identidad de Entra ID llega a `web`.** oauth2-proxy no envía tokens ni cabeceras de usuario. `web` mantiene su login OIDC con el IdP de desarrollo (ADR 0002) y sus roles.
7. **Rutas de servidor del IdP.** `web` llama al emisor del IdP por su URL pública desde el servidor, sin la cookie de oauth2-proxy. El Ingress `idp-backchannel` envía solo 3 rutas exactas a `idp` (`/gchub/.well-known/openid-configuration`, `/gchub/token`, `/gchub/jwks`), con `whitelist-source-range` = direcciones del clúster (`CLUSTER_CIDRS`). Ninguna persona usa esas rutas.
8. **El controlador NGINX no llega a `web`.** La NetworkPolicy permite al controlador solo oauth2-proxy (4180) e `idp` (8090). `web` acepta tráfico solo de `oauth2-proxy-web`, `link` y `media-relay`.
9. **Video WebRTC abierto.** El puerto UDP 8190 del relé ya no tiene lista de IP. Una sesión de video empieza solo por WHEP en `web`, que está detrás de Entra ID. ICE (credenciales por sesión) y DTLS-SRTP protegen el flujo.
10. **`render.py`.** Se quita `ALLOWED_CIDRS`. Se agrega `ENTRA_CLIENT_ID` (GUID, distinto de `WORKLOAD_CLIENT_ID`). `CLUSTER_CIDRS` es obligatorio. Un marcador antiguo de la lista de IP hace fallar el render.

## Alternativas descartadas

- **Entra ID dentro de `web`, sin oauth2-proxy.** No protege `nuxt dev`: el servidor de desarrollo entrega el código antes del login.
- **Anotaciones `auth-url` de NGINX.** Atan el control a un componente sin soporte y no existen en Gateway API.
- **VPN o Ingress privado.** Costo de VPN Gateway y configuración en cada equipo.
- **Certificado de cliente (mTLS).** Cada persona instala un certificado. No hay bajas centralizadas.

## Consecuencias

- Las personas entran desde cualquier red con su cuenta de Entra ID y MFA, si el tenant lo exige. Las bajas son centrales: se borra la asignación.
- Hay 2 logins: Entra ID (acceso al ambiente) y el IdP de desarrollo (rol dentro de la aplicación). Es aceptable en DEV.
- Se agrega 1 imagen de terceros (`quay.io/oauth2-proxy/oauth2-proxy`, tag y digest fijos) y 2 pods pequeños (10m de CPU y 32 Mi de memoria reservados cada uno).
- El pipeline no escanea las imágenes de terceros de `infra-azure` (igual que `mock-oauth2-server`). La imagen de oauth2-proxy se escaneó con Grype al adoptarla: sin avisos críticos con corrección; quedan avisos medios de la librería estándar de Go 1.26.10.
- El puerto UDP 8190 queda visible en Internet. Un atacante puede enviar paquetes al relé, pero no puede abrir una sesión de video sin pasar por `web`.
- Las rutas de servidor del IdP siguen con una lista de direcciones, solo del clúster. Esa lista depende de `externalTrafficPolicy: Local`: `deploy.sh` se detiene sin ese valor.
- El NGINX de App Routing sigue en uso, sin soporte de Microsoft desde noviembre de 2026. La migración a Gateway API queda pendiente y necesita otro ADR. Al migrar, el Ingress `idp-backchannel` necesita otra forma de limitar el origen.
- Una sola configuración de Entra ID ("Assignment required") decide quién entra: oauth2-proxy acepta cualquier cuenta del tenant. Si alguien la desactiva, entra cualquier cuenta del tenant, invitados incluidos. Mitigación posible: exigir además un grupo (`allowed_groups`).
- Producción no usa oauth2-proxy: usa el target `runtime` y Entra ID directo en `web` (ADR 0002).

# 0002. Autenticación con BFF OIDC y tokens en el servidor

- Estado: Aceptada
- Fecha: 2026-11-11

## Contexto

Un token OAuth en el navegador (`localStorage`) queda expuesto a cualquier XSS. El borrador IETF "OAuth 2.0 for Browser-Based Apps" recomienda el patrón BFF.

## Decisión

1. Nuxt es el cliente OIDC confidencial: Authorization Code + PKCE con `openid-client` 6. El estado, el verificador PKCE y el nonce quedan en Valkey (10 min, un solo uso).
2. Los tokens quedan en Valkey bajo un ID de sesión de 256 bits. La cookie sellada (`nuxt-auth-utils`) solo lleva el ID y datos de presentación.
3. Las sesiones expiran por inactividad (30 min) y de forma absoluta (8 h). El logout borra la sesión del servidor; una cookie copiada deja de servir.
4. Los roles autorizados vienen de la sesión del servidor. Se actualizan en cada renovación de token. Si el IdP rechaza la renovación (`invalid_grant`), la sesión se destruye.
5. (Retirado por ADR 0013: ya no hay servicio de IA.) Para llamar al servicio de IA, Nuxt intercambia el token del usuario por uno con audiencia `gchub-ia` (RFC 8693, token exchange). En Entra ID se usa On-Behalf-Of.
6. Las peticiones que cambian datos exigen `Origin` igual al de la aplicación (CSRF).

## Consecuencias

- En desarrollo se usa `mock-oauth2-server` con un login de prueba. Ese IdP no valida el `subject_token` del intercambio; el IdP corporativo sí.
- En HTTP local la cookie no lleva `Secure` ni prefijo `__Host-` (`NUXT_SESSION_COOKIE_SECURE=false`, `NUXT_SESSION_NAME`). En otros entornos se usan los valores por defecto seguros.

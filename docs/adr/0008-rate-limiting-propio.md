# 0008. Rate limiting propio con Valkey y proxies de confianza

- Estado: Aceptada
- Fecha: 2026-11-11

## Contexto

El rate limiter de `nuxt-security` 2.7 usa el primer valor de `X-Forwarded-For`, que controla el cliente, y guarda los contadores en memoria de cada instancia. Un atacante puede cambiar la cabecera y evitar el límite.

## Decisión

- `security.rateLimiter: false`. El middleware `server/middleware/00.rate-limit.ts` lo reemplaza.
- La IP del cliente sale del socket. `X-Forwarded-For` solo se usa si el socket es un proxy de `NUXT_TRUSTED_PROXIES`; entonces se toma la entrada más a la derecha que no es de confianza.
- Ventana fija de 60 s en Valkey: 20 peticiones para `/auth/*` y 300 para `/api/*` por IP.
- Si Valkey no responde, el límite no bloquea (la sesión falla igual sin Valkey).

## Consecuencias

- En producción hay que declarar las IP del proxy o WAF en `NUXT_TRUSTED_PROXIES`.
- El smoke test verifica que una cabecera falsa no evita el límite.

# 0003. La zona `/app` no usa SSR

- Estado: Aceptada
- Fecha: 2026-11-11

## Contexto

GC-HUB es un sistema interno sin necesidad de SEO. El SSR serializa datos en el HTML (payload) y en 2026 Nuxt tuvo avisos de seguridad de caché envenenada y de server islands.

## Decisión

- `routeRules: { '/app/**': { ssr: false } }`. Las páginas públicas (login) sí usan SSR.
- `experimental.componentIslands: false`. No se usan componentes `.server.vue`.
- No hay caché compartida (`swr`, `isr`, `cache`) en rutas con datos de usuario.

## Consecuencias

- La primera carga de `/app` muestra la UI después de cargar el JavaScript. Para un panel interno es aceptable.
- Nitro sigue sirviendo la API y el BFF.

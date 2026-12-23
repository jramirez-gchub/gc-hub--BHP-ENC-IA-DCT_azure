# 0001. Nuxt 4 para web, BFF y API de datos; servicio Python para IA

- Estado: Modificada por [0013](0013-retiro-postgresql-y-servicio-ia.md): se retiró el servicio Python y PostgreSQL. Nuxt se queda.
- Fecha: 2026-11-11

## Contexto

El equipo decidió usar Nuxt para el frontend y para parte de la API de datos. Las funciones de IA necesitan el ecosistema de Python y procesos en segundo plano.

## Decisión

- `apps/web`: Nuxt 4.6, Vue 3.5, shadcn-nuxt, Tailwind CSS 4, Drizzle ORM. Es la única aplicación pública.
- `services/ia`: Python 3.14, FastAPI, Pydantic 2, SQLAlchemy 2.1 y workers Procrastinate. Solo acepta tráfico desde Nuxt.
- Cada servicio tiene su esquema de PostgreSQL (`app` e `ia`). Ningún servicio escribe en el esquema del otro.
- Nuxt usa un cliente TypeScript generado desde el OpenAPI del servicio de IA (`packages/ia-client`).

## Consecuencias

- Hay dos lenguajes en el servidor. La matriz de permisos existe en los dos y debe mantenerse igual.
- CI compara el OpenAPI del servicio con el cliente generado.
- La propuesta completa está en <https://claude.ai/artifact/FpJJjnRbAqKbBckXokJRDi>.

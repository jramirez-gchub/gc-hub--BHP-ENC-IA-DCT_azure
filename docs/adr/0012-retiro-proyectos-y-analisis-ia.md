# 0012. Retiro de los módulos Proyectos y Análisis IA

- Estado: Aceptada
- Fecha: 2026-11-11
- Reemplaza a: [0007](0007-proyectos-catalogo-compartido.md)
- Nota: el ADR [0013](0013-retiro-postgresql-y-servicio-ia.md) retiró después el servicio de IA, `ai:analyze` y la tabla `app` completa. La sección "Lo que se queda" ya no aplica.

## Contexto

Los módulos Proyectos (`layers/projects`) y Análisis IA (`layers/ai`) eran ejemplos para validar el stack. Ahora la aplicación tiene un solo dominio: la Torre de Control HSS de la Ola 1 (`layers/ola1`). El usuario pidió dejar solo los menús de la Ola 1 y borrar los 2 módulos.

## Decisión

- Se borran `apps/web/layers/projects` y `apps/web/layers/ai`. Se borran sus páginas, sus endpoints y sus tests.
- La migración `0001_remove_projects.sql` elimina la tabla `app.projects`. La tabla solo tenía datos de ejemplo. El esquema `app` se queda para las tablas futuras de la Ola 1.
- Se borra el seed (`scripts/seed.mjs`, `pnpm db:seed`). `make dev` solo aplica las migraciones.
- Los permisos `projects:read`, `projects:write` y `projects:delete` salen de las matrices de TypeScript y de Python.
- `/app` envía a P1 (`/app/ola1`) a todo usuario con `ola1:read`. Si el usuario no tiene ese permiso, `/app` muestra el estado del stack y un aviso.
- El smoke test valida la autenticación, el CSRF y los permisos con los endpoints de la Ola 1.

Lo que se queda:

- El servicio de IA (`services/ia`), su worker y su esquema `ia`. Es la base para las funciones de IA futuras de la Ola 1 (ADR 0001, ADR 0005).
- El permiso `ai:analyze`, porque el endpoint `/jobs` del servicio de IA lo exige.
- El cliente del servicio de IA (`server/utils/ia-client.ts`, `packages/ia-client`). Hoy ninguna pantalla lo usa.

## Consecuencias

- El smoke test ya no prueba el token exchange del BFF hacia el servicio de IA. Ahora prueba que el servicio de IA rechaza peticiones sin token o con un token falso. Cuando la Ola 1 use el servicio de IA, el smoke test debe volver a probar el flujo completo.
- El smoke test ya no prueba la propiedad de los jobs (un job ajeno responde 404). El test `services/ia/tests/test_job_ownership.py` reemplaza esa prueba: comprueba el 404 y el filtro por `owner_sub` en la consulta.
- Hoy ningún handler usa `server/utils/ia-client.ts`. Antes de usarlo en la Ola 1, agrega tests del token exchange y del mapeo de errores.
- Las bases de datos locales existentes pierden la tabla `app.projects` al aplicar la migración.
- Para recuperar los módulos, usa el historial de git después del primer commit. Antes del primer commit no hay historial.

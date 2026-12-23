# 0013. Retiro de PostgreSQL y del servicio de IA

> Nota (2026-11-24, ADR 0025): el primer punto de "Pendiente" está resuelto. El motor es SQL Server (Azure SQL Database en producción), el acceso a datos es Kysely con `tedious`, y los roles y las migraciones están en el [ADR 0025](0025-sql-server-con-kysely-y-almacen-de-lectura.md). El punto de IA sigue pendiente.

- Estado: Aceptada
- Fecha: 2026-11-11
- Reemplaza a: [0005](0005-cola-de-jobs-procrastinate.md), [0009](0009-privilegios-postgresql.md)
- Modifica: [0001](0001-stack-nuxt-y-servicio-ia.md), [0002](0002-autenticacion-bff-oidc.md) (punto 5), [0012](0012-retiro-proyectos-y-analisis-ia.md)

## Contexto

Después del ADR 0012, la aplicación tiene un solo dominio: la Torre de Control HSS de la Ola 1. Los dashboards usan datos simulados en memoria (`fixtures/ola1`, ADR 0011).

- El esquema `app` de PostgreSQL quedó sin tablas.
- El esquema `ia` solo servía al servicio de IA, y ninguna pantalla lo usaba.

El motor de base de datos del proyecto probablemente será SQL Server, pero no está definido. La cola de jobs del servicio de IA (Procrastinate) solo funciona con PostgreSQL.

## Decisión

Se retiran:

- PostgreSQL:
  - El servicio `postgres` de Compose y `infra/postgres/01-init.sh`.
  - El volumen `pgdata`.
  - Las variables de conexión y las contraseñas de `.env.example` y de `scripts/generate-dev-env.mjs`.
- Drizzle ORM en Nuxt: `server/database/`, `drizzle.config.ts`, `server/utils/db.ts` y los paquetes `drizzle-orm`, `drizzle-kit` y `postgres`.
- El servicio de IA completo:
  - `services/ia/`: FastAPI, worker de Procrastinate, Alembic y tests.
  - `packages/ia-client/` y `server/utils/ia-client.ts`, con el token exchange del BFF.
  - El permiso `ai:analyze`.
  - Los jobs de CI, los escaneos y las reglas de AGENTS.md propias de Python.

Se quedan:

- Nuxt como frontend, BFF OIDC y API de datos.
- Valkey para sesiones, tokens OAuth y el límite de peticiones.
- El IdP de desarrollo.
- El modo mock de la Ola 1.
- `/api/health` comprueba solo `web` y `cache` (Valkey).

## Consecuencias

- `make dev` levanta 3 contenedores: `web`, `idp` y `valkey`.
- Las decisiones, la auditoría y los bloqueos PTZ del modo mock siguen en memoria. Se pierden al reiniciar `web`.
- La matriz de permisos existe en un solo archivo (`apps/web/shared/auth/permissions.ts`). El test de paridad con Python ya no existe.
- Las reglas de AGENTS.md sobre bases de datos (5.4) e IA (5.9) se quedan en forma genérica para el futuro.
- `pnpm-lock.yaml` todavía resuelve e instala `drizzle-orm` y `postgres` como peer opcional de `db0` (dependencia de Nitro). Ningún código los importa y la imagen `runtime` no los contiene. `pnpm install` y `pnpm dedupe` no los quitan. Solo una resolución completa del lockfile los quita (por ejemplo, `lockFileMaintenance` de Renovate). Esa resolución también sube `nuxt-auth-utils` de 0.6.0 a 0.6.1.

## Pendiente

- Un ADR nuevo debe definir el motor de base de datos (probablemente SQL Server), el ORM o el driver, los roles y los privilegios, y las migraciones. Ese ADR reemplaza al modo mock como fuente de la Ola 1.
- Si la Ola 1 necesita IA, un ADR nuevo debe definir:
  - Dónde se ejecuta la IA: un servicio aparte o el servidor de Nuxt.
  - La cola de trabajos, compatible con el motor elegido.
  - La autenticación entre servicios.
- Para recuperar el código retirado, usa la copia de seguridad local de la sesión de trabajo. No hay historial de git anterior al primer commit.

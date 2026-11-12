# 0009. Roles de PostgreSQL por servicio y privilegio CREATE para migraciones

- Estado: Reemplazada por [0013](0013-retiro-postgresql-y-servicio-ia.md)
- Fecha: 2026-11-11

## Decisión

| Rol | Uso | Privilegios |
| --- | --- | --- |
| `app_owner` | Migraciones de Nuxt (drizzle-kit) | Dueño del esquema `app`; `CREATE` en la base |
| `app_rw` | Runtime de Nuxt | Solo DML en `app` |
| `ia_owner` | Migraciones Alembic | Dueño del esquema `ia` |
| `ia_rw` | Runtime del servicio de IA y workers | Solo DML y `EXECUTE` en `ia` |

- `drizzle-kit migrate` ejecuta `CREATE SCHEMA IF NOT EXISTS`, y PostgreSQL exige `CREATE` en la base aunque el esquema exista. Solo `app_owner` recibe ese privilegio.
- La migración de Drizzle no crea el esquema `app`; lo crea `infra/postgres/01-init.sh`.
- `PUBLIC` no tiene `CONNECT` ni privilegios en `public`.

## Consecuencias

- Ningún rol de runtime puede cambiar el esquema ni leer el esquema del otro servicio.
- En la nube, estos roles se crean con IaC con la misma matriz.

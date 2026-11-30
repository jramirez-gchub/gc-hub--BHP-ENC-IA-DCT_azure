# 0029. Nombre "Torre de Control HSS": se retira "Ola 1" del sistema

- Estado: Aceptada
- Fecha: 2026-11-30
- Modifica: [0025](0025-sql-server-con-kysely-y-almacen-de-lectura.md) (esquema y rol de la base de datos).

## Contexto

El contrato con BHP organiza el servicio en "Olas". El sistema usaba ese término como nombre del dominio: la interfaz decía "Ola 1", y el código usaba `ola1` en la layer, las rutas, los permisos, el esquema SQL y las variables de entorno.

El producto es la Torre de Control HSS. La etapa del contrato no es un nombre útil para el sistema, y cambia con el tiempo.

## Decisión

1. El texto visible y la documentación usan **"Torre de Control HSS"**.
2. El código usa el identificador **`tower`**:

   | Antes | Ahora |
   | --- | --- |
   | `apps/web/layers/ola1` | `apps/web/layers/tower` |
   | `/api/ola1/...`, `/app/ola1/...` | `/api/tower/...`, `/app/tower/...` |
   | Permisos `ola1:read`, `ola1-config:write`, ... | `tower:read`, `tower-config:write`, ... |
   | `runtimeConfig.ola1`, `NUXT_OLA1_*` | `runtimeConfig.tower`, `NUXT_TOWER_*` |
   | Esquema SQL `ola1`, rol `ola1_app` | Esquema `tower`, rol `tower_app` |
   | `docs/dashboards/ola1` | `docs/dashboards/tower` |
   | Scope de commit `ola1` | `tower` |

3. La migración `0002_tower_schema` mueve las tablas con `ALTER SCHEMA tower TRANSFER`. Las filas, las restricciones y los índices quedan.
   - El rol `ola1_app` pasa a `tower_app` con sus miembros. Si `db-init` ya creó `tower_app`, la migración mueve los miembros y borra `ola1_app`.
   - `TRANSFER` borra los permisos de cada objeto movido. La migración crea otra vez el `GRANT` del esquema y los `DENY` de `audit_entry` y `evidence_export`.
   - Después borra el esquema `ola1`, ya vacío.
4. La migración de la actualización del borde pasa de `0002_ola1_edge_release` a `0003_edge_release`. Ninguna base persistente la tenía aplicada: la rama no estaba fusionada.

## Registros que conservan el nombre antiguo

- `docs/requerimientos/ola1/**`: transcripción del contrato. Usa el término del contrato.
- El texto de los ADR 0001 a 0028. Solo se corrigieron los enlaces a carpetas movidas.
- La migración aplicada `0001_ola1_initial`: su nombre y su SQL no cambian (AGENTS.md 5.4). La migración 0002 nombra `ola1` porque mueve sus tablas.
- Los nombres de ramas, archivos y carpetas que ya no existen (`fixtures/ola1`, `ola1-mock.ts`, `feat/ola1-...`).

## Consecuencias

- Un enlace guardado a `/app/ola1/...` deja de existir. No hay redirección: mantendría el nombre en el código.
- La preferencia de sonido de alertas usa otra clave de `localStorage` y vuelve al valor por defecto.
- Una base que aplicó `0002_ola1_edge_release` (solo una base de prueba de la rama `feat/borde-actualizacion`) no migra: el migrador no conoce ese nombre. Ejecuta `make reset`.
- En Azure SQL Database no hay `db-init`: la migración 0002 renombra el rol, y el usuario de la aplicación queda en `tower_app`.

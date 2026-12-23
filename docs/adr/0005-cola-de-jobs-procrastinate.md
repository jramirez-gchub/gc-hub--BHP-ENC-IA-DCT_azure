# 0005. Cola de jobs con Procrastinate en PostgreSQL

- Estado: Reemplazada por [0013](0013-retiro-postgresql-y-servicio-ia.md)
- Fecha: 2026-11-11

## Decisión

- Procrastinate usa PostgreSQL como cola. No hay otro broker que operar ni asegurar.
- La fila de `ia.jobs` y la tarea se crean en la misma transacción (`task.configure(connection=...)`).
- La creación de jobs toma un bloqueo consultivo por usuario (`pg_advisory_xact_lock`) antes de contar la cuota. Así las peticiones en paralelo no superan la cuota.
- Las tablas de Procrastinate están en el esquema `ia`. La migración Alembic `0001` las crea con `SchemaManager.get_schema()`.

## Consecuencias

- Al actualizar Procrastinate, agrega una revisión Alembic con los SQL de `procrastinate schema --migrations-path`.
- Si el volumen crece mucho o se necesitan flujos largos de varios pasos, evaluar Celery o Temporal en un nuevo ADR.

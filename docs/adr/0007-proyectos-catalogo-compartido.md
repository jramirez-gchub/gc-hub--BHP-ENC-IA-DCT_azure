# 0007. Los proyectos son un catálogo compartido

- Estado: Reemplazada por [0012](0012-retiro-proyectos-y-analisis-ia.md)
- Fecha: 2026-11-11

## Contexto

La revisión de seguridad indicó que los proyectos no se filtran por dueño. AGENTS.md exige comprobar la propiedad salvo que el diseño diga lo contrario.

## Decisión

- Los proyectos son un catálogo de la organización. Todo usuario con `projects:read` ve todos los proyectos.
- Borrar exige `projects:delete` (rol `admin`).
- La API no expone `owner_sub`. La columna queda en la base de datos para auditoría.
- Los jobs de IA sí son privados por usuario: un job ajeno responde 404.

## Consecuencias

- Si un proyecto necesita visibilidad restringida, se crea un ADR nuevo con un modelo de membresía.

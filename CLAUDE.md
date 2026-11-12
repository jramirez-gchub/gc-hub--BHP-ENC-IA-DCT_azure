# CLAUDE.md — GC-HUB

@AGENTS.md

## Reglas adicionales para Claude Code

- Sigue `AGENTS.md`. Si una regla de este archivo contradice `AGENTS.md`, aplica `AGENTS.md`.
- Antes de terminar un cambio que toca autenticación, autorización, validación, base de datos, secretos, CI o IA, usa el subagente `security-reviewer`.
- Antes de informar que un cambio funciona o está terminado, usa el skill `prove-it-validation` (`AGENTS.md` sección 11).
- Usa el plan mode para cambios que tocan más de 5 archivos o más de un servicio.
- No leas archivos `.env`. Usa `.env.example` para conocer las variables.

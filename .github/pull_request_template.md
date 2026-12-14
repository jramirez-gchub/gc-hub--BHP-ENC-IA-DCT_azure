<!-- Título: Conventional Commits en español. Ejemplo: fix(tower): corrige el filtro de turno en P6 -->

## Qué cambia

<!-- 1 a 3 frases. -->

## Por qué

<!-- Motivo, requerimiento o pantalla (P1 a P9). -->

## Verificación

<!-- Bloque de evidencia de AGENTS.md sección 11. En Claude Code, usa el skill prove-it-validation. -->

```text
Afirmación:
Prueba:
Resultado:
Captura:
Veredicto:
```

- [ ] `pnpm lint`
- [ ] `pnpm typecheck`
- [ ] `pnpm test`
- [ ] `make smoke` (si el cambio toca autenticación, permisos o el stack)
- [ ] `make e2e-changed` en el equipo (el CI no ejecuta las pruebas de navegador en un pull request; el comando no ejecuta pruebas si ningún área cambia)
- [ ] Revisión de seguridad de `AGENTS.md` 5.10 (si aplica). Resultado:

## Dependencias nuevas

<!-- "Ninguna", o cada paquete con su justificación (AGENTS.md sección 7). -->

## Capturas

<!-- Solo si cambia la interfaz. Usa datos simulados. No incluyas datos reales ni imágenes de personas. -->

## Documentación

- [ ] Actualicé la documentación y los ADR, o el cambio no los necesita.

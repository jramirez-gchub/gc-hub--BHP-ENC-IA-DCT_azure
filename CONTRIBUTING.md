# Cómo contribuir a GC-HUB

Esta guía explica cómo llevar un cambio desde la idea hasta un pull request que el equipo puede integrar. Aplica a personas y a agentes de programación.

Las reglas obligatorias están en [AGENTS.md](AGENTS.md). Esta guía no las repite: indica dónde está cada regla y agrega las prácticas del equipo.

## 1. Antes de empezar

1. Lee [AGENTS.md](AGENTS.md) y [apps/web/AGENTS.md](apps/web/AGENTS.md).
2. Para una pantalla de la Torre de Control HSS, lee [docs/dashboards/tower](docs/dashboards/tower/README.md) en el orden que indica.
3. Si el cambio toca el trabajo de otra persona del equipo, coordina con esa persona antes de programar.
4. Si el cambio define una interfaz entre componentes, acuerda primero el contrato. Registra el contrato en `docs/` o en un ADR antes del código.
5. Levanta el entorno local con `make dev` (ver [README.md](README.md)).

## 2. Flujo de trabajo

El flujo completo está en `AGENTS.md` sección 4.1. Resumen:

1. Actualiza `main` y crea una rama: `<tipo>/<descripción-en-kebab-case>`. Ejemplo: `feat/tower-p6-filtro-zona`.
2. Haz commits con Conventional Commits en español y en imperativo.
3. Para un endpoint nuevo, agrega su fila de tests (`apps/web/AGENTS.md` sección 8.1).
4. Ejecuta `pnpm lint`, `pnpm typecheck` y `pnpm test`. Si el cambio toca el esquema o la persistencia, ejecuta también `make test-db` (necesita Docker). Si el cambio toca `apps/edge` o el contrato borde–nube, ejecuta también `make edge-test`.
5. Valida el cambio con evidencia (sección 4 de esta guía).
6. Comprueba la "Definición de terminado" de `AGENTS.md` sección 10.
7. Abre un pull request con la plantilla `.github/pull_request_template.md`.
8. Pide la revisión de 1 persona distinta del autor. El pull request necesita el CI en verde y esa aprobación.
9. Fusiona con squash y borra la rama.

## 3. Pull requests pequeños

Un pull request pequeño se revisa en menos tiempo y con más cuidado.

- Haz un pull request por tema. No mezcles una corrección con una función nueva.
- Apunta a menos de 400 líneas de cambios en el código. No cuentan la documentación, los tests, los lockfiles ni los datos simulados generados.
- Si un cambio grande no se puede dividir, avisa al equipo antes de abrir el pull request.
- Si el trabajo tiene varias partes, abre primero el contrato o la documentación, y después el código.
- Separa los cambios de formato o de nombres en su propio pull request.

## 4. Validación con evidencia

Un pull request se integra solo si su evidencia demuestra que el cambio funciona. La regla, la tabla de evidencia por tipo de cambio y el formato están en `AGENTS.md` sección 11.

Agrega el bloque de evidencia en la sección "Verificación" del pull request:

```text
Afirmación: GET /api/tower/points/:id responde 404 a un usuario sin alcance sobre el punto
Prueba:     pnpm --filter web exec vitest run layers/tower/server/tests/handlers-rows -t "points/\[id\]/index"
Resultado:  ✓ tower/points/[id]/index.get.ts > answers 404 for an object out of the point scope, and works inside the scope
Captura:    no aplica
Veredicto:  VERIFICADO
```

Recomendaciones:

- Si usas Claude Code, usa el skill `prove-it-validation` antes de abrir el pull request. El skill aplica la sección 11 paso a paso.
- Ejecuta `make e2e-changed` antes del commit (ver `e2e/README.md`). El comando elige las pruebas de navegador de las áreas cambiadas. Si ningún área cambia, no ejecuta pruebas.
- El CI no ejecuta las pruebas de navegador en un pull request. Copia el resumen de tu ejecución en la evidencia.
- Si agregas un archivo de interfaz, agrega su regla en `e2e/impact-map.json`.
- Si el cambio es visual, adjunta capturas de antes y de después. Escribe debajo de cada captura qué demuestra.
- Si una parte no se pudo verificar, márcala como `SIN VERIFICAR` y explica el motivo. Una evidencia incompleta declarada es mejor que una afirmación sin prueba.

ADVERTENCIA: las capturas solo usan datos simulados. No incluyas datos reales ni imágenes de personas reales (NDA).

## 5. Revisión entre pares

La revisión busca integrar el cambio con calidad. No busca culpables.

Como autor:

1. Explica en "Por qué" el motivo del cambio y el requerimiento o la pantalla relacionada.
2. Revisa tu propio diff antes de pedir la revisión.
3. Responde cada comentario. Si no aplicas una sugerencia, explica el motivo.
4. Para actualizar la rama, haz merge de `main`. No uses force push.

Como revisor:

1. Lee la descripción y la evidencia antes que el código.
2. Si es posible, ejecuta la prueba de la evidencia en tu equipo.
3. Marca el tipo de cada comentario: `bloqueante`, `sugerencia` o `pregunta`.
4. Propón una alternativa concreta en cada comentario bloqueante.
5. Si el cambio toca seguridad, comprueba que la revisión de `AGENTS.md` sección 5.10 está en el pull request.

## 6. Trabajo con agentes de programación

- Los agentes siguen `AGENTS.md`. Claude Code lee además `CLAUDE.md`.
- Claude Code tiene estas ayudas en `.claude/`:

| Ayuda | Tipo | Cuándo usarla |
| --- | --- | --- |
| `security-reviewer` | Subagente | Antes de terminar un cambio de autenticación, autorización, validación, base de datos, secretos, CI, contenedores o IA |
| `prove-it-validation` | Skill | Antes de informar que un cambio funciona o de abrir un pull request |

- Un agente no aprueba ni fusiona un pull request. Una persona lo hace.
- Un agente hace `git push` y abre un pull request solo con una orden explícita de una persona.
- Revisa el trabajo de un agente con el mismo criterio que el trabajo de una persona.

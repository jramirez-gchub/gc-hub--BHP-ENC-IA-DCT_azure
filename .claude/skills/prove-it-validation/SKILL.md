---
name: prove-it-validation
description: >-
  Antes de informar que un cambio de GC-HUB funciona, está terminado, corregido o pasa las pruebas,
  verifícalo con una ejecución real y muestra la evidencia (salida de comandos, tests, diffs y, si el
  cambio es visual, una captura o una grabación). Aplica AGENTS.md sección 11. Úsalo también cuando
  alguien pida "demuéstralo", "verifica que funciona", "muéstrame la evidencia", "prove it" o
  "show me proof". Skill rígido: no omitas la verificación.
---

# Validación con evidencia

Una afirmación de éxito no está terminada hasta que una verificación real la demuestra. "Debería funcionar", "ya lo corregí" y "los tests van a pasar" no son respuestas finales.

La regla está en `AGENTS.md` sección 11. Este skill la aplica paso a paso. Si este archivo contradice `AGENTS.md`, aplica `AGENTS.md`.

## Procedimiento para cada afirmación

1. Escribe la afirmación exacta. Ejemplo: "`POST /api/tower/findings/:id/decision` responde 409 si el hallazgo ya tiene decisión".
2. Elige la prueba más simple que puede demostrar que la afirmación es falsa.
3. Ejecuta la prueba. No predigas ni simules la salida.
4. Copia la salida real. Marca la parte que demuestra la afirmación.
5. Compara la salida con la afirmación. Si no coinciden, la afirmación es falsa. No redondees un resultado parcial a "terminado".

## Comandos del repositorio

| Qué compruebas | Comando |
| --- | --- |
| Lint, tipos y tests | `pnpm lint`, `pnpm typecheck`, `pnpm test` |
| Lo mismo, sin Node en el equipo (`make dev` en marcha) | `docker exec gchub-web-1 pnpm <lint\|typecheck\|test>` |
| Un solo archivo de tests | `pnpm --filter web exec vitest run <ruta>` |
| Stack completo: OIDC, permisos, CSRF, alcance por punto | `make smoke` |
| Datos simulados | Semilla regenerada por el simulador (`fixtures/seed/README.md`) y `git diff fixtures/seed` |

PRECAUCIÓN: el último paso de `make smoke` activa el rate limit. El login queda bloqueado cerca de 1 min.

## Qué evidencia usar

Usa la tabla de `AGENTS.md` sección 11.2. Orden de fuerza, de mayor a menor:

1. Un test automático del comportamiento exacto, en una ejecución real.
2. Un comando cuya salida demuestra la propiedad. Ejemplo: `curl` con el código de estado.
3. Lint, typecheck o build sin errores.
4. La lectura de un archivo que muestra el cambio en su lugar.
5. Un razonamiento sin ejecución. Esto no es evidencia: márcalo como `SIN VERIFICAR`.

Prueba también el caso de error: sin sesión (401), sin permiso (403), punto fuera del alcance (404) y entrada inválida (400).

## Capturas y grabaciones

Usa una captura si el cambio es visual. Usa una grabación corta si el cambio es un flujo con varios pasos.

ADVERTENCIA: usa solo datos simulados (`fixtures/seed` y el mundo simulado). No captures datos reales ni imágenes de personas reales. Los datos están bajo NDA.

1. Levanta el stack con `make dev`.
2. Abre <http://localhost:3100> y entra con un usuario de prueba del IdP local.
3. Captura la pantalla del sistema en marcha. Si cambia una pantalla existente, captura antes y después.
4. Escribe debajo de la captura qué demuestra.
5. Adjunta la captura en el pull request. No hagas commit de imágenes de evidencia.

## Formato del informe

En la respuesta al usuario, escribe cada verificación en texto corto: el comando y su resultado real. No uses el bloque.

En la descripción del pull request, usa este bloque:

```text
Afirmación: <qué debe ser verdadero>
Prueba:     <comando o test que ejecutaste>
Resultado:  <salida real, recortada a las líneas relevantes>
Captura:    <ruta o enlace, o "no aplica">
Veredicto:  VERIFICADO | PARCIAL (qué falta) | SIN VERIFICAR (motivo)
```

Usa `VERIFICADO` solo si la salida, y la captura si aplica, demuestran la afirmación.

## Señales de alerta

| Pensamiento | Respuesta |
| --- | --- |
| "Este cambio es muy simple para probarlo" | Los cambios simples también fallan. Ejecuta la prueba. |
| "Los tests van a pasar" | Entonces ejecutarlos no cuesta nada. Ejecútalos. |
| "No puedo ejecutarlo, así que supongo que funciona" | Márcalo como `SIN VERIFICAR`. |
| "La salida probablemente está bien" | Lee la salida. "Probablemente" no es evidencia. |

## Reglas contra la invención

- No inventes ni parafrasees la salida de un comando. Copia lo que se imprimió.
- Si una prueba no puede ejecutarse (sin entorno, sin credenciales, sin red), escribe el motivo exacto y marca `SIN VERIFICAR`.
- Un test real que puede fallar vale más que tres párrafos que explican por qué el cambio debería funcionar.

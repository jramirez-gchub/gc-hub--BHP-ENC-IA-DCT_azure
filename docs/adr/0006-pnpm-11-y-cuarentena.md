# 0006. pnpm 11 y cuarentena de dependencias de 7 días

- Estado: Aceptada
- Fecha: 2026-11-11

## Contexto

La propuesta indicaba pnpm 12. pnpm 12 es un binario Rust y Corepack 0.34 no lo puede ejecutar. pnpm 11 tiene los mismos controles de cadena de suministro.

## Decisión

- `packageManager: pnpm@11.28.10`. Node se gestiona con `devEngines.runtime` (`^24.15.0`, mínimo de Nuxt 4.6.4).
- `pnpm-workspace.yaml`: `minimumReleaseAge: 10080` (7 días), `trustPolicy: no-downgrade`, `blockExoticSubdeps`, `strictDepBuilds` y `allowBuilds` revisado a mano.
- uv usa `exclude-newer = "7 days"`. Renovate usa `minimumReleaseAge: "7 days"`.

## Consecuencias

- Una versión publicada hace menos de 7 días no se instala. Ejemplo real: Procrastinate 3.11 se publicó el 2026-11-11 y quedó fuera; se usa 3.10.
- Revisar pnpm 12 cuando Corepack lo soporte o cuando se instale de forma independiente.

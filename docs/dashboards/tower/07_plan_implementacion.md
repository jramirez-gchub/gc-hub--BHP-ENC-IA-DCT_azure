# 07. Plan de implementación

> Confidencial. Uso interno bajo el NDA con GC-HUB SpA.

Este archivo dice qué construir, dónde y en qué orden. Sigue también `AGENTS.md` y `apps/web/AGENTS.md`.

Nota (ADR 0020): este plan se escribió con datos de `fixtures/ola1` y modo mock. Esos elementos ya no existen: la aplicación toma todos sus datos del mundo simulado, por un almacén en memoria. Los nombres `ola1-mock.ts` y `fixtures/ola1` de este archivo son historia. El estado vigente está en el [ADR 0020](../../adr/0020-fuente-unica-de-datos-y-almacen.md) y en `apps/web/AGENTS.md` §9.

## 1. Estructura del layer

Crea el layer `apps/web/layers/tower/` con esta estructura (el layer `projects`, que era el modelo, se retiró en ADR 0012):

```text
apps/web/layers/tower/
├─ nuxt.config.ts
├─ app/
│  ├─ pages/app/tower/
│  │  ├─ index.vue                 # P1 Resumen operativo
│  │  ├─ alerts/[[id]].vue         # P2 Alertas y revisión
│  │  ├─ spatial.vue               # P3 Vista espacial
│  │  ├─ points/index.vue          # P4 Flota
│  │  ├─ points/[id].vue           # P5 Punto y cámaras
│  │  ├─ compliance.vue            # P6 Cumplimiento EPP
│  │  ├─ performance.vue           # P7 Desempeño del servicio
│  │  ├─ reports.vue               # P8 Reportes
│  │  └─ config/[tab].vue          # P9 Configuración
│  ├─ components/                  # TowerKpiTile, TowerFindingRow, TowerEvidenceViewer, ...
│  └─ composables/                 # useTowerFilters, useTowerStream, useStaleData
├─ server/
│  ├─ api/tower/                    # Handlers (ver 04_contrato_api.md)
│  └─ utils/
│     ├─ tower-repo.ts              # Acceso a datos reales (base de datos, ADR pendiente)
│     └─ ola1-mock.ts              # Lectura de fixtures/ola1/dataset (solo NUXT_TOWER_MOCK=true)
└─ shared/
   └─ tower.ts                      # Esquemas Zod, enums, etiquetas y tipos DTO
```

## 2. Componentes compartidos del layer

| Componente | Uso | Base shadcn |
| --- | --- | --- |
| `TowerTopBar` | Filtros globales, frescura del dato, marca de simulado | `Tabs`, `Select`, `Badge` |
| `TowerPrivacyStrip` | Franja de privacidad | — |
| `TowerKpiTile` | Tarjeta de KPI con sparkline y estado | `Card`, `Tooltip` |
| `TowerStatusBadge` | Badge de estado con texto | `Badge` |
| `TowerSparkline` | Línea corta en SVG | — |
| `TowerFindingRow` | Fila de hallazgo en feed y tablas | `Table` |
| `TowerEvidenceViewer` | Imagen o clip con cajas y zonas | `Dialog` |
| `TowerDecisionBar` | Botones de decisión humana y diálogos | `Button`, `Dialog`, `Select`, `Textarea` |
| `TowerTrace` | Línea de tiempo de trazabilidad | — |
| `TowerHeatmap`, `TowerLineChart`, `TowerBarChart`, `TowerHistogram` | Gráficos en SVG propio | `Tooltip` |
| `TowerPlanMap` | Plano 2D con zonas, cobertura y eventos | — |
| `TowerPtzPad` | Control PTZ | `Button` |
| `TowerStaleBanner` | Aviso de dato desactualizado | `Alert` |

Componentes shadcn por agregar con `pnpm --filter web ui:add <componente>`: `tabs`, `toggle-group`, `popover`, `calendar`, `switch`, `slider`, `hover-card`, `alert`, `progress`, `scroll-area`. Ya existen: `card`, `table`, `badge`, `select`, `dialog`, `alert-dialog`, `sheet`, `tooltip`, `sonner`, `sidebar`, `breadcrumb`, `button`, `input`, `textarea`, `skeleton`, `avatar`, `separator`, `label`, `dropdown-menu`.

Gráficos: dibuja los gráficos con SVG propio en componentes Vue. No agregues una librería de gráficos sin un ADR (cuarentena de dependencias, ADR 0006).

## 3. Fases

Estado al 11-nov-2026:

| Fase | Estado |
| --- | --- |
| Fase 1 | Implementada en modo mock. Ver [04_contrato_api.md §6](04_contrato_api.md) para los cambios de contrato. |
| Fase 2 | Implementada en modo mock (11-nov-2026): P3, P6, P8 y P9 (zonas y reglas). Ver [04_contrato_api.md §7](04_contrato_api.md). |
| Fase 3 | Implementada en modo mock (11-nov-2026): P7 y P9 (usuarios, modelos y auditoría). Ver [04_contrato_api.md §7](04_contrato_api.md). |

Antes de diseñar cada pantalla de las Fases 2 y 3 se revisó el estado del arte: [08_estado_del_arte.md](08_estado_del_arte.md).

Cada fase termina con tests verdes y una revisión con los datos de `fixtures/ola1`.

### Fase 1: base y operación (para pruebas off-site y readiness del 31-dic-2026)

1. Agrega los permisos de [05_roles_permisos.md](05_roles_permisos.md) en TypeScript y en Python.
2. Crea `shared/tower.ts` con los enums, etiquetas y esquemas Zod de [04_contrato_api.md](04_contrato_api.md).
3. Crea `server/utils/ola1-mock.ts`. Lee `fixtures/ola1/dataset/` y aplica los filtros.
4. Crea los handlers de `summary`, `findings`, `findings/:id`, `findings/:id/decision`, `points`, `points/:id`, `points/:id/telemetry` y `stream`.
5. Crea `TowerTopBar`, `TowerPrivacyStrip`, `TowerKpiTile` y `TowerStaleBanner`.
6. Construye P1, P2, P4 y P5 (sin PTZ real: el handler mock responde `204`).
7. Agrega Torre de Control HSS al menú lateral (`Sidebar`) con los 9 ítems. Oculta P9 a quien no tiene `tower-config:write`.

### Fase 2: análisis y reportes (para SAT y UAT de enero 2027)

1. Crea los handlers de `analytics/compliance`, `spatial`, `reports`, `report-schedules`, `incidents` y `maintenance`.
2. Construye P3, P6 y P8.
3. Construye P9, pestañas `zones` y `rules`. El editor de polígonos guarda borradores y publica versiones.

### Fase 3: desempeño y gobierno (para la primera reunión de desempeño mensual)

1. Crea los handlers de `kpis`, `models`, `users` y `audit`.
2. Construye P7 y las pestañas `users`, `models` y `audit` de P9.
3. Agrega la exportación de datos y evidencia de P7 (DAT-12).

## 4. Criterios de terminado por pantalla

Una pantalla está terminada si cumple todos estos puntos:

1. Muestra los datos de `fixtures/ola1` sin errores en la consola.
2. Cada componente de [03_pantallas.md](03_pantallas.md) existe y cada control hace la acción descrita.
3. Cada estado de la sección "Estados y reglas" de la pantalla tiene un caso de prueba o una historia visual.
4. Las acciones sin permiso no aparecen para `viewer`. El servidor responde `403` si se llaman igual.
5. Funciona en tema claro y oscuro, y en 1280 px de ancho.
6. P1, P2 y P4 funcionan en 390 px de ancho.
7. La marca "Datos simulados" aparece cuando `simulated: true`.
8. El aviso de dato desactualizado aparece si `dataAsOf` tiene más de 30 min.
9. Los textos siguen el estilo de `AGENTS.md` §1.

## 5. Tests mínimos

| Tipo | Qué probar |
| --- | --- |
| Unitario (Vitest) | Esquemas Zod de `shared/tower.ts`: valores válidos, campos extra rechazados, `pageSize` máximo 100. |
| Unitario | Cálculo de cumplimiento, latencia (`publishedOnTime`), disponibilidad y `lowSample`. |
| Handler | 401, 403, 404 y caso correcto para cada handler (regla de `apps/web/AGENTS.md` §8). |
| Handler | `decision`: 400 sin motivo al descartar, 409 si ya existe decisión. |
| Handler | PTZ: 423 si la cámara está bloqueada por otro usuario. |
| Handler | Alcance por punto: un usuario con `pointScope: ['P-01']` no ve hallazgos de P-02. |
| Privacidad | Ninguna respuesta tiene campos por persona. Busca `personId`, `name` de trabajador o `faceId` en las respuestas y falla si aparecen. |
| Auditoría | Ver evidencia, exportar, preservar, PTZ y publicar zonas escriben una entrada. |

## 6. Datos de prueba

1. Usa `fixtures/ola1/api/*.json` como respuesta esperada en los tests de handlers en modo mock.
2. Para regenerar los datos, ejecuta `node scripts/ola1-fixtures/generate.mjs`. El resultado no cambia si no cambias el script.
3. Si cambias la forma de una respuesta, cambia el generador, ejecútalo y actualiza [04_contrato_api.md](04_contrato_api.md) en el mismo commit.

## 7. Fuera de este plan

- Modelo de datos en la base de datos del proyecto: decidido el 2026-11-24. El motor es SQL Server y el acceso es Kysely (ADR 0025). El modelo está en `09_modelo_de_datos.md`. Sigue pendiente la validación contra el modelo común de datos (TBD-13).
- Integración real con el borde (MQTT) y con el VMS. Depende de TBD-12.
- Informes en Power BI. Depende de la decisión de VIS-06.

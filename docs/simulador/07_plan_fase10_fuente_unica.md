# Fase 10: el mundo simulado como única fuente de datos de la aplicación

> Confidencial. Uso interno bajo el NDA con GC-HUB SpA.

Estado: **ejecutado** (2026-11-13). Aprobado por el usuario el 2026-11-13. El resultado está al final de este archivo.

## Contexto

Hoy la aplicación mezcla 2 fuentes:

- **Archivos de ejemplo** (`fixtures/ola1`): 2.673 hallazgos, cumplimiento, flota, KPI, reportes y configuración. Un script con fecha fija los genera.
- **El borde simulado**: solo superpone datos en vivo del punto P-01.

Esto causa los problemas que viste:

- Los recuadros no calzan con la foto: los recuadros son de los archivos de ejemplo y la foto es de otro origen.
- P4, P5, P7, P8 y la base de P3 muestran respuestas fijas. No cambian cuando pasa algo en el mundo.
- Un hallazgo en vivo no cambia el cumplimiento EPP: el denominador (observaciones) no viaja por el contrato.

Objetivo: **todo dato de la aplicación nace en el mundo simulado y entra por la misma vía que usará el mundo real.** Al arrancar, la aplicación ya tiene 1 mes de historial.

Decisiones tuyas (2026-11-13):

| Tema | Decisión |
| --- | --- |
| Puntos | 4 activos (P-01 a P-04) + 6 no activados |
| Indicadores sin origen en el mundo | Mostrar "Sin datos" con el motivo |
| Fotos y clips del historial | Bajo demanda, con caché |
| Historial | Fijo: misma semilla en cada arranque, con fechas relativas a "ahora" |

## Corrección inmediata (antes de la fase)

Causa de los recuadros de hoy: la aplicación calculó los recuadros una sola vez al arrancar (09:56), cuando la carpeta de medios estaba vacía, y las fotos llegaron después (10:36).

- Reinicio el contenedor `web` de tu stack. Con eso los recuadros de los hallazgos de ejemplo calzan.
- Es un alivio temporal: la Fase 10 elimina ese mecanismo completo.

## Arquitectura objetivo

```text
MUNDO SIMULADO (10 puntos)                          APLICACIÓN
┌─────────────────────────────────┐   contrato   ┌──────────────────────────────┐
│ Punto activo x4:                │   (MQTT,     │ Ingesta en vivo ─┐           │
│  mundo + "vida" + 4 cámaras     │──  HTTPS) ──▶│                  ▼           │
│  + observador + borde           │              │            Almacén Torre de Control HSS     │
│ Punto no activado x6: inventario│              │            (en memoria)      │
│                                 │              │                  ▲           │
│ Generador de historial (30 días)│── semilla ──▶│ Carga inicial ───┘           │
│  + episodios (foto, clip,       │  de desarrollo│                              │
│    recuadros del mismo dibujo)  │◀─ evidence.  │ Vistas calculadas P1 a P9    │
└─────────────────────────────────┘    fetch ────│ (ningún archivo fijo)        │
                                                 └──────────────────────────────┘
```

Reglas del diseño:

1. **Un solo camino de datos del borde.** Lo que hoy es archivo fijo pasa a ser un mensaje del contrato o un cálculo de la aplicación.
2. **Tres clases de dato en la aplicación:** lo que envía el borde, lo que crean los usuarios (decisiones, auditoría, configuración) y lo que la aplicación calcula. Nada más.
3. **El historial es una "semilla de desarrollo"**: representa lo que tendría la base de datos después de 1 mes de operación. Entra por un puerto de carga del almacén, no como mensajes atrasados (así no contamina la latencia de KPI-15).
4. **La foto, el clip y los recuadros de un hallazgo salen del mismo dibujo.** No pueden descalzar.
5. **El almacén es la costura para el mundo real:** en la Fase 10 estaba en memoria (ADR 0013). Desde el ADR 0025 es el modelo de lectura y SQL Server es el registro durable. El borde real solo debe cumplir el contrato.

## Etapas

### 10.1 Contrato v0.2 (`packages/edge-contract`)

Mensajes y campos nuevos, todos agregados y sin identificadores de personas (PR-1, PR-6):

| Novedad | Para qué |
| --- | --- |
| `inventory` (retenido): punto (nombre, frente, coordenadas, estado de activación), cámaras (tipo, etiqueta, orientación, alcance), zonas aplicadas, versiones de modelo y reglas | P3, P4, P5, P9. Reemplaza `points.*.json` y `cameras.json` |
| `observations`: conteos por zona y período (observaciones, con EPP, sin casco, sin chaleco, vacío de datos) | Denominador de cumplimiento: P1 (IND-03) y P6 |
| `finding`: posición local en metros y tamaño de grupo | P3 (mapa de calor) y P2 |
| `health` de enlace, energía y borde; `telemetry` con consumo del enlace y uso de almacenamiento | P4, P5 |
| Comando `evidence.fetch` | La aplicación pide al borde la foto o el clip de un hallazgo |

Actualizo esquemas, `asyncapi.yaml`, README y tests. ADR 0020 registra la decisión; ADR 0011 queda reemplazado y ADR 0018 se actualiza.

### 10.2 Simulador: 10 puntos con "vida"

- **Varios puntos:** una unidad por punto (mundo, cámaras, ONVIF, detector, borde con su certificado y su carpeta). Las rutas de video, ONVIF y control ya usan el id de cámara; se agrega el punto. La PKI y las ACL del broker ya soportan varios puntos.
- **Manifiesto de la faena** (`apps/simulator/faena/`): los 10 puntos. Los 4 activos usan frentes distintos (carguío, plataforma, camino de acarreo, acopio). Los 6 no activados solo publican inventario y estado.
- **"Vida" del mundo:** un director con semilla que produce incumplimientos con tasas por hora, turno y condición (el modelo estadístico del script actual, `scripts/ola1-fixtures/generate.mjs`). El ciclo día, atardecer y noche sigue la hora real; hay episodios de polvo.
- **Observador:** cuenta, por zona y período, las observaciones con y sin EPP. Solo agregados.
- **Configuración aplicada:** las zonas y reglas que publica P9 se aplican al mundo y al detector (hoy solo se guardan).
- **Consola:** selector de punto. Las fallas y los guiones actúan sobre el punto elegido.
- **Snapshots:** salen directo del renderizador, sin levantar un codificador por foto.

### 10.3 Historial de 1 mes y evidencia bajo demanda

- **Generador de historial:** produce 30 días hasta "ahora", con semilla fija: hallazgos, observaciones, cortes y salud, telemetría, decisiones de revisión, auditoría e incidencias. Usa los usuarios de prueba del IdP local como revisores. Solo datos: tarda segundos.
- **Episodios:** cada hallazgo guarda una "receta" (tipo, condición, cámara, semilla). El episodio es una escena corta y determinista del mismo mundo.
- **Evidencia bajo demanda:** al abrir un hallazgo, la aplicación envía `evidence.fetch`. El borde dibuja el episodio, sube foto o clip por la vía de subida ya existente y la aplicación lo guarda en caché. Los recuadros son los del mismo dibujo.
- La aplicación muestra "Evidencia en camino" mientras espera (foto: décimas de segundo; clip: 1 a 2 s).

### 10.4 Aplicación: almacén e ingesta

- **Almacén Torre de Control HSS** (`layers/tower/server/store/`): reemplaza la carga de `fixtures/ola1`. Lo llenan la carga inicial (semilla del simulador, por volumen compartido de solo lectura), la ingesta en vivo y las acciones de usuarios.
- **Ingesta** de los mensajes nuevos, para todos los puntos.
- **Hora real:** se elimina el reloj de ejemplo (febrero de 2027). La aplicación usa la hora actual.
- Se eliminan `ola1-media.ts`, `ola1-synthetic-evidence.ts`, `syntheticSource` y `make media`: toda imagen viene del borde.

### 10.5 Aplicación: vistas calculadas

Cada respuesta fija pasa a calcularse desde el almacén:

| Pantalla | Hoy | Después |
| --- | --- | --- |
| P1 Resumen | Calculado + filas fijas | Todo calculado |
| P2 Alertas | Calculado | Igual, con evidencia del borde |
| P3 Vista espacial | Plano, cobertura y calor fijos | Plano y cobertura desde `inventory`; calor desde la posición de los hallazgos. La capa de equipos se oculta si no hay dato |
| P4 Flota, P5 Punto | Archivos fijos + superposición | Desde `inventory`, estado, salud, telemetría y snapshots |
| P6 Cumplimiento | Calculado con datos fijos | Calculado con `observations` del mundo |
| P7 Desempeño | Archivo fijo | KPI-07, 11, 12, 15 y 17 calculados. El resto: "Sin datos" con el motivo |
| P8 Reportes | Archivos fijos | Generados por la aplicación desde el almacén |
| P9 Configuración | Semillas fijas | Zonas iniciales desde `inventory`; reglas por defecto en código; usuarios desde el IdP y sus alcances |

### 10.6 Tests, limpieza y arranque

- **Datos de prueba:** el generador de historial produce un paquete congelado y pequeño (fecha fija, en el repositorio). Los tests de handlers lo usan sin levantar el simulador.
- Migro los tests acoplados a los archivos actuales (estimación: 45 a 60 de la aplicación).
- Elimino `fixtures/ola1`, `scripts/ola1-fixtures` y el paquete de medios.
- `make dev` levanta la aplicación **con** el simulador. No queda modo sin mundo.
- Actualizo README, AGENTS, contrato de API y guía. Documento nuevo `docs/simulador/07_fuente_unica.md`: tabla "dato de pantalla → mensaje del contrato o estado de la aplicación".

### 10.7 Validación completa

1. `pnpm lint`, `pnpm typecheck` y `pnpm test` en los 3 paquetes.
2. Arranque limpio: la aplicación tiene 30 días de historial en menos de 1 min.
3. **Prueba de recuadros:** para una muestra de hallazgos (historial y en vivo), un script pide la foto y los recuadros y comprueba contra la verdad-terreno del simulador que el recuadro cubre a la persona.
4. **Prueba de origen:** un trabajador se quita el casco en P-02 y cambian P1, P2, P3 (posición), P6 (cumplimiento) y P5 de ese punto. Ningún otro punto cambia.
5. `scripts/sim-e2e.sh` ampliado a varios puntos; las 52 comprobaciones de fallas siguen pasando.
6. Revisión visual en Chrome de las 9 pantallas, tema claro y oscuro.
7. Rendimiento: 4 puntos en reposo con menos de 0,5 núcleos; 4 cámaras en vivo con menos de 2 núcleos.
8. Revisión de seguridad (`AGENTS.md` §5.10): toca validación, contrato, ingesta y contenedores.
9. Búsqueda final: ningún handler lee un archivo de datos de ejemplo.

## Archivos principales

| Área | Archivos |
| --- | --- |
| Contrato | `packages/edge-contract/src/{messages,topics}.ts`, `asyncapi.yaml` |
| Simulador | `apps/simulator/src/main.ts`, `runtime/`, `world/` (director), `detector/` (observador), `edge/` (inventario, observaciones, `evidence.fetch`), nuevos `history/` y `episodes/`, `faena/*.json`, `console/` |
| Aplicación | `layers/tower/server/store/` (nuevo), `server/edge/{ingest,live,map}.ts`, `server/utils/tower-{views,kpis,spatial,reports,config,mock}.ts`, handlers de `server/api/tower/**`, `shared/tower*.ts` |
| Infra | `infra/compose*.yaml`, `Makefile`, `scripts/sim-e2e.sh` |
| Docs | ADR 0020, ADR 0011 y 0018, `04_contrato_api.md`, `docs/simulador/` |

Se reutiliza: `shared/tower-compute.ts` y `tower-compliance.ts` (ya calculan desde arreglos), la subida de evidencia con verificación de hash, `src/media-pack` como base de los episodios, y el modelo estadístico de `generate.mjs`.

## Ejecución

- Rama: sigo en `feat/sim-mundo-3d`, con un commit local por etapa. Sin `git push` hasta tu orden.
- Subagentes: Opus para 10.2, 10.3, 10.4 y 10.5 (núcleo y refactor de la aplicación) y para la revisión de seguridad; Sonnet para 10.1, 10.6 y documentación.
- Orden: 10.1 → (10.2 y 10.4 en paralelo) → (10.3 y 10.5 en paralelo) → 10.6 → 10.7.
- Trabajo sin pausas entre etapas. Me detengo solo ante un bloqueo real o un hallazgo de seguridad crítico o alto.

## Límites que quedan declarados

- En la Fase 10 el almacén estaba en memoria: un reinicio borraba las decisiones de los usuarios. Desde el ADR 0025 la base de datos las conserva.
- Los indicadores de gestión (hitos, RTO y RPO, campañas de validación de la IA) quedan en "Sin datos" hasta que exista su fuente real.
- El historial es estadístico (no simula 30 días tick a tick). Los episodios muestran la situación del hallazgo, no una grabación del momento exacto.
- Un solo enlace para los 4 puntos: un corte de enlace afecta a todos. El corte por punto se hace desde el borde de ese punto.
- Para conectar el mundo real faltan: un borde real que cumpla el contrato, la base de datos de producción (Azure SQL Database, ADR 0025), el IdP corporativo y retirar la semilla de desarrollo.

## Resultado

Las etapas 10.1 a 10.6 están hechas. La validación completa (10.7) corrió en una pila Docker limpia el 2026-11-13.

| Etapa | Resultado |
| --- | --- |
| 10.1 Contrato v0.2 | `inventory`, `observations`, campos nuevos del hallazgo y de la telemetría, comando `evidence.fetch` y esquema de la semilla. 332 tests. |
| 10.2 Simulador | 4 puntos con mundo y "vida", 6 sin activar, consola con selector de punto. 0,06 núcleos y 183 MiB en reposo. Arranque de los 10 bordes en 0,9 s. |
| 10.3 Historial y evidencia | Historial de 1 mes con semilla fija (0,4 s). Episodios con foto, clip y recuadros del mismo dibujo. |
| 10.4 y 10.5 Aplicación | Almacén único en memoria. Hora real. P1 a P9 calculadas desde el almacén. P7 calcula 5 KPI y el resto responde "Sin datos" con el motivo. |
| 10.6 Limpieza y arranque | Se eliminaron `fixtures/ola1`, `scripts/ola1-fixtures`, el paquete de medios, `make media` y las variables `NUXT_TOWER_*` de datos de ejemplo. `make dev` levanta la aplicación con el simulador (3 archivos de Compose). Se corrigieron 3 defectos: la extensión del plano de P3, el estilo de los recuadros de equipo y el IND-24. El smoke test y la prueba de extremo a extremo usan el mundo simulado. |

Lo que no cambió respecto del plan:

- Se mantiene `fixtures/seed` (paquete congelado de los tests de la aplicación) y el test del simulador que lo compara con el generador.
- `NUXT_TOWER_MOCK` ya no tiene efecto. El servidor sigue rechazándola en producción.

Detalle de los datos por pantalla: [09_dato_a_origen.md](09_dato_a_origen.md). Guía de uso: [05_guia_de_uso.md](05_guia_de_uso.md).

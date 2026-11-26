# 0020. El mundo simulado como única fuente de datos de la aplicación, con almacén y semilla de desarrollo

> Nota (2026-11-24, ADR 0025): SQL Server es el registro durable. El almacén en memoria pasa a ser el modelo de lectura y se carga desde la base de datos al arrancar. La semilla se importa a la base de datos 1 sola vez, solo en desarrollo. Se retira la recarga de la semilla cada 30 s: un paquete nuevo del simulador ya no reemplaza el almacén. Detalle en el [ADR 0025](0025-sql-server-con-kysely-y-almacen-de-lectura.md).

- Estado: Aceptada (implementada el 2026-11-13)
- Fecha: 2026-11-13
- Alcance: `packages/edge-contract` (contrato v0.2), borde simulado (`apps/simulator`), aplicación (`apps/web/layers/ola1`). Fase 10 del simulador. Plan: `docs/simulador/07_plan_fase10_fuente_unica.md`.

## Contexto

Hoy la aplicación mezcla 2 fuentes de datos:

- Archivos de ejemplo (`fixtures/ola1`): 2.673 hallazgos, cumplimiento, flota, KPI, reportes y configuración. Un script con fecha fija los genera.
- El borde simulado: solo superpone datos en vivo del punto P-01.

Esto causa 3 problemas:

- Los recuadros de un hallazgo no calzan con su foto. Los recuadros vienen de los archivos de ejemplo. La foto viene de otro origen.
- Las pantallas P4, P5, P7, P8 y la base de P3 muestran respuestas fijas. No cambian cuando ocurre algo en el mundo simulado.
- Un hallazgo en vivo no cambia el cumplimiento EPP. El denominador (las observaciones) no viaja por el contrato.

El ADR 0011 definió el modo mock con archivos de ejemplo. El ADR 0018 definió el contrato borde-nube, sin inventario ni observaciones.

## Decisión

### 1. Reglas de diseño

1. Un solo camino de datos del borde. Todo dato que hoy es un archivo fijo pasa a ser un mensaje del contrato o un cálculo de la aplicación.
2. La aplicación tiene 3 clases de dato: lo que envía el borde, lo que crean los usuarios (decisiones, auditoría, configuración) y lo que la aplicación calcula. No hay otra clase.
3. El historial es una semilla de desarrollo. Representa lo que tendría la base de datos después de 1 mes de operación. Entra por un puerto de carga del almacén.
4. La foto, el clip y los recuadros de un hallazgo salen del mismo dibujo. No pueden descalzar.
5. El almacén es la costura hacia el mundo real. Hoy está en memoria (ADR 0013). Después será la base de datos. El borde real solo debe cumplir el contrato.

### 2. Contrato v0.2 (agregados, sin identificadores de personas)

- `inventory` (retenido): punto, cámaras, zonas aplicadas, versiones y plano. Reemplaza `points.*.json` y `cameras.json`.
- `observations`: conteos EPP agregados por zona y período. Es el denominador del cumplimiento (IND-03).
- `finding`: posición local, tamaño de grupo y versiones, como campos opcionales.
- `telemetry`: consumo del enlace, uso de almacenamiento y tiempo de actividad, como campos opcionales.
- Comando `evidence.fetch`: la aplicación pide la foto o el clip de un hallazgo.
- `CONTRACT_VERSION` sigue en 1. El detalle está en el ADR 0018, sección "Cambios de la versión 0.2".

### 3. El almacén como costura

El almacén Ola 1 (`layers/ola1/server/store/`) reemplaza la carga de `fixtures/ola1`. Lo llenan 3 orígenes: la carga inicial, la ingesta en vivo y las acciones de los usuarios. Las vistas de P1 a P9 se calculan desde el almacén.

Cuando exista la base de datos, solo cambia la implementación del almacén. Las vistas y la ingesta no cambian.

### 4. Semilla de desarrollo

- La semilla es una carpeta con `manifest.json` y archivos NDJSON. El simulador la escribe. La aplicación la lee una vez al arrancar.
- Los esquemas viven en `packages/edge-contract/src/seed/`, con límites de tamaño por línea y por archivo. El manifiesto lleva `complete: true` al final.
- La semilla es solo para desarrollo. Se retira con la base de datos real.
- El historial no viaja como mensajes atrasados. Un mensaje atrasado contaminaría la latencia de KPI-15 (`receivedAt − capturedAt`). La semilla entra por el puerto de carga y no pasa por la ingesta.
- Es un historial estadístico con semilla fija: el mismo resultado en cada arranque, con fechas relativas a "ahora".

### 5. Evidencia bajo demanda

- Un hallazgo del historial guarda una receta (tipo, condición, cámara, semilla). No guarda archivos.
- Al abrir el hallazgo, la aplicación envía `evidence.fetch`. El borde dibuja el episodio, sube el archivo por la subida de evidencia existente y responde con tamaño y suma SHA-256. La aplicación guarda el archivo en caché.
- Equivalente en el mundo real: el borde retiene la evidencia en su disco durante el período de retención. La nube la pide cuando un usuario abre el hallazgo. Si la retención venció, el borde responde `gone`.

## Consecuencias

Positivas:

- Toda pantalla muestra datos que nacen en el mundo simulado. Un cambio en el mundo cambia las pantallas que dependen de él.
- Los recuadros calzan con la foto porque salen del mismo dibujo.
- Un borde real solo necesita cumplir el contrato. No necesita los archivos de ejemplo.

Negativas:

- La aplicación depende del simulador para arrancar con datos. `make dev` levanta ambos (3 archivos de Compose: `compose.yaml`, `compose.sim.yaml` y `compose.dev.yaml`). No hay modo de desarrollo sin el mundo, salvo los tests.
- Un indicador sin fuente en el mundo muestra "Sin datos" con el motivo.
- Se migran entre 45 y 60 tests de la aplicación que dependen de los archivos actuales.

Privacidad:

- `observations` lleva solo conteos. No tiene campo para un identificador y rechaza `personId`, `trackId` e `ids`.
- `finding.groupSize` es un número anónimo de personas, no una lista.
- La semilla no tiene identificadores de trabajadores. Los revisores y los actores son usuarios de la aplicación (usuarios de prueba del IdP de desarrollo).
- La evidencia sigue anonimizada en el borde (PR-1, PR-6).

## Lo que falta para el mundo real

- Un borde real que cumpla el contrato.
- La base de datos (ADR 0013 deja el motor sin definir; probablemente SQL Server).
- El IdP corporativo.
- Retirar la semilla de desarrollo.
- Los indicadores de gestión (hitos, RTO y RPO, campañas de validación de la IA) quedan en "Sin datos" hasta que exista su fuente real.
- Un solo enlace sirve a los 4 puntos activos en el simulador. Un corte de enlace afecta a todos. En el mundo real, el corte por punto lo informa el borde de ese punto.
- El almacén sigue en memoria. Un reinicio borra las decisiones de los usuarios y recarga el mismo historial.

## Revisión de seguridad de la Fase 10 (13-nov-2026)

Correcciones:

1. Autorización (media): la aplicación ya no lee un alcance desde el texto de la auditoría de la semilla. La única fuente de la semilla es `scopes.ndjson` (esquema estricto, máximo 100 líneas). Cada punto debe existir en el inventario. El alcance de la semilla solo reduce el alcance por defecto. Un alcance de P9 gana y sobrevive a una recarga. Cada fila de auditoría de la semilla lleva `source: 'seed'`: P9 la muestra como "historial simulado" y la exportación tiene la columna `origen`. Una recarga cierra los streams SSE abiertos.
2. Límites por punto (baja): hallazgos, bloques de observaciones, cortes, zonas, manifiestos en espera e incidentes automáticos tienen un límite por punto. El total es 20 veces ese límite. Una zona anterior sin datos sale del almacén. Una observación solo entra en una zona del inventario actual o de la versión publicada.
3. Evidencia bajo demanda (baja): presupuesto propio para los archivos pedidos, con salida del menos usado. La evidencia en vivo nunca sale. Compose fija la cuota (400 MB) y el presupuesto (200 MB) bajo el tmpfs de 512 MiB. Cada usuario tiene un máximo de 400 pedidos nuevos por día UTC, además de 30 por minuto. Una recarga de la semilla borra la evidencia que el almacén nuevo no usa. La salida de un archivo y la subida del mismo nombre usan un solo bloqueo (hallazgos de una segunda revisión: 1 medio y 2 bajos, corregidos).
4. Carga de la semilla (baja): `O_NOFOLLOW` y `fstat` sobre el mismo descriptor, conteo de bytes durante la lectura, corte de una línea larga sin guardarla, carga por partes que cede el event loop cada 8 ms y recarga archivo por archivo (pico documentado en `04_contrato_api.md` §5.2).
5. Reemplazo de observaciones (baja): un borde reemplaza un período propio solo en las últimas 2 h. Un período más antiguo o de la semilla se rechaza como `stale`. Cada reemplazo y cada rechazo se cuentan y se registran de forma agregada.
6. Usuarios conocidos (informativa): con la lista llena, un usuario nuevo reemplaza al usuario visto hace más tiempo que no es actor de la semilla ni tiene un alcance guardado.
7. Errores funcionales: los recuadros de un archivo pedido se guardan en el registro del hallazgo (también si ya tiene revisión). Un pedido de evidencia lee el almacén en cada paso. El borde simulado sube el archivo después de publicar la respuesta de `evidence.fetch`.

Riesgos residuales aceptados (solo desarrollo):

- Un solo token de subida para todos los puntos. El punto se declara en `X-Point-Id`. La integridad de un archivo depende de la suma SHA-256 de la respuesta MQTT del propio punto (canal con mTLS por punto). Un proceso con el token puede subir un archivo de otro punto solo si conoce su suma esperada.
- Un solo proceso del simulador tiene las 10 llaves de los bordes. Un proceso comprometido actúa como cualquier punto.
- `cfg/zones` y `cfg/rules` no van firmados. Los protege el ACL del broker y el mTLS.
- Las coordenadas de la faena en `apps/simulator/faena/faena.json` son ficticias desde el 2026-11-13 (decisión del usuario): un punto en el océano Pacífico (−30,0000; −100,0000) y desplazamientos pequeños entre puntos. Antes estaban cerca de una zona minera real; los commits anteriores todavía tienen esos valores.

## Relación con otros ADR

- ADR 0011 (modo mock con archivos de ejemplo): quedó reemplazado al terminar la etapa 10.6. El ADR 0011 tiene el estado "Reemplazado".
- ADR 0013 (sin base de datos): el ADR 0025 resuelve su "Pendiente". Hoy hay base de datos (SQL Server) y el almacén en memoria es su modelo de lectura.
- ADR 0018 (protocolo borde-nube): se actualiza con la sección "Cambios de la versión 0.2".

# 0011. Datos simulados y modo mock para los dashboards de la Ola 1

- Estado: Reemplazado por el ADR 0020 (13-nov-2026)
- Fecha: 2026-11-11

> Reemplazado. Desde el ADR 0020 la aplicación no lee `fixtures/ola1` ni la carpeta de medios sintéticos. Todo dato sale de un almacén en memoria que llenan la semilla de desarrollo del simulador (`NUXT_OLA1_SEED_DIR`), la ingesta en vivo del borde simulado y las acciones de los usuarios. La aplicación usa la hora real. `NUXT_OLA1_MOCK` ya no tiene efecto, pero el servidor la sigue rechazando en producción. Los tests usan la semilla congelada `fixtures/seed`. El texto de abajo queda como registro histórico.

## Contexto

Los dashboards de la Ola 1 necesitan datos para construir y probar las pantallas. El borde, el VMS y el modelo común de datos aún no existen (TBD-12, TBD-13). El plan está en `docs/dashboards/ola1/`.

## Decisión

- Un script sin dependencias (`scripts/ola1-fixtures/generate.mjs`) genera datos simulados deterministas en `fixtures/ola1/`.
- `fixtures/ola1/api/` contiene una respuesta por endpoint. Es la referencia de la forma de la respuesta.
- `fixtures/ola1/dataset/` contiene las colecciones completas. Los handlers en modo mock filtran estas colecciones.
- El modo mock se activa con `NUXT_OLA1_MOCK=true`. El servidor falla al iniciar si `NUXT_OLA1_MOCK=true` y `NODE_ENV=production`.
- Toda respuesta incluye `simulated`. La interfaz muestra "Datos simulados" cuando `simulated` es `true`.
- El feed de alertas usa SSE desde el BFF (`/api/ola1/stream`). No usa WebSocket.
- Los gráficos usan SVG propio en componentes Vue. No se agrega una librería de gráficos.

## Consecuencias

- El frontend avanza sin depender del borde ni de la base de datos.
- Un cambio en la forma de una respuesta exige cambiar el generador y el contrato en el mismo commit.
- `fixtures/ola1/dataset/findings.json` pesa unos 3 MB. Si el tamaño crece, genera los datos en CI y no los guardes en git.
- Los datos están bajo NDA. El repositorio debe ser privado.

## Implementación (Fase 1, 11-nov-2026)

- Los handlers leen `fixtures/ola1` una vez por proceso. Las acciones de los usuarios quedan en memoria y se pierden al reiniciar.
- `server/plugins/ola1-guard.ts` detiene el servidor si `NUXT_OLA1_MOCK=true` y `NODE_ENV=production`.
- Solo la etapa `dev` de `apps/web/Dockerfile` copia `fixtures/ola1`. La imagen `runtime` no tiene los fixtures.
- Los videos sintéticos se montan en solo lectura desde `OLA1_SYNTHETIC_MEDIA_DIR`. Nunca entran en una imagen ni en el repositorio. Sin carpeta, la API responde con una imagen SVG de reemplazo.
- El servidor solo entrega archivos con nombres de los fixtures (`[\w-]+.(jpg|mp4)`) y comprueba con `realpath` que el archivo está dentro de la carpeta.
- Las anotaciones de los videos (`.json`) usan otra función (`syntheticSidecarPath`). Solo el servidor las lee para calcular las cajas de evidencia. Ningún endpoint las entrega.

## Implementación (Fases 2 y 3, 11-nov-2026)

- P3, P6, P7, P8 y P9 funcionan en modo mock. Los cambios de contrato están en `docs/dashboards/ola1/04_contrato_api.md` §7.
- P6 calcula el cumplimiento desde `dataset/observation-buckets.json` y `dataset/findings.json` en cada petición. P3 usa los hallazgos para los eventos. P7, P8 y P9 leen los archivos de `fixtures/ola1/api`.
- Estado en memoria nuevo: borradores, versiones y entrega de zonas; reglas de eventos; programación de reportes; reportes a pedido; alcance por punto de los usuarios. Todo se pierde al reiniciar.
- Las zonas tienen una versión publicada y un borrador por punto. P3 lee solo la versión publicada.
- El alcance por punto se cambia en P9 (pestaña Usuarios). En modo mock, el cambio modifica `dataset/users.json` en memoria.
- Los reportes son documentos globales. Solo un usuario con alcance total ve su contenido.
- Las exportaciones usan formatos abiertos sin dependencias nuevas: CSV, JSON y un PDF de una página.
- La hora de las acciones del usuario es la hora simulada (`mockNow()`), no la hora real.

Puntos por decidir:

1. De dónde sale el alcance por punto con el IdP corporativo: un claim del IdP o la tabla de P9. La Fase 3 implementa la tabla de P9 en modo mock.
2. Cambiar el estado de este ADR a "Aceptada".

Decidido en la revisión de seguridad del 11-nov-2026:

- Toda vista de evidencia escribe auditoría, también la miniatura (PR-4).
- Un usuario sin alcance definido no ve puntos. Solo el entorno de desarrollo usa `NUXT_OLA1_MOCK_DEFAULT_SCOPE=all`.
- `escalatedTo` es una lista cerrada de roles. Máximo 5 streams SSE por usuario. Una sesión de vivo por usuario y cámara.
- Las respuestas de `/api/ola1/**` llevan `Cache-Control: no-store`.


# 0021. Exportación de evidencia con marca de agua generada en el navegador

> Nota (2026-11-24, ADR 0025): la secuencia `EXP-<año>-` sale de la tabla `ola1.counter` y cada exportación tiene una fila en `ola1.evidence_export`, en la misma transacción que la auditoría. Un código ya no se repite después de un reinicio. El riesgo residual "La secuencia vuelve a empezar cuando el servidor reinicia" queda cerrado cuando el ADR 0025 esté implementado. Detalle en el [ADR 0025](0025-sql-server-con-kysely-y-almacen-de-lectura.md) y en [`09_modelo_de_datos.md`](../dashboards/tower/09_modelo_de_datos.md).

- Estado: Aceptada
- Fecha: 2026-11-13

## Contexto

P2-7 pide "Exportar evidencia": la persona escribe un motivo y recibe un archivo con marca de agua. La exportación queda en la auditoría (PR-4, PR-5, DAT-05, DAT-06, DAT-11).

Hasta hoy, `POST /api/ola1/findings/:id/export` escribía la auditoría y devolvía la misma URL de la imagen anonimizada. El diálogo prometía una marca de agua que no existía.

- El proyecto no tiene una librería de imágenes. Agregar una al servidor necesita la sección 7 de `AGENTS.md` y binarios nativos.
- La imagen viene del borde bajo demanda (ADR 0020). La persona ya tiene permiso para verla (`ola1:read`) y cada vista escribe auditoría.
- La CSP permite `img-src 'self' data:` y `connect-src 'self'`. No permite `blob:` en `img-src`.

## Decisión

1. El servidor registra la exportación primero. Valida el motivo (5 a 500 caracteres), crea un código de exportación y un código de verificación, y escribe la auditoría `evidence_export` con los 2 códigos, el hallazgo y el motivo. Agrega el paso "Evidencia exportada" a la trazabilidad, con la persona como actor y sin el código (ver "Código de verificación").
2. El código tiene el formato `EXP-<año>-<secuencia>`, con 6 dígitos o más (ejemplo: `EXP-2026-000123`). El año es el año local del sitio (`America/Santiago`). La secuencia empieza en 1 cada año.
3. La secuencia está en el estado de los usuarios (`Ola1State.exportSequence`). Es un contador, no una lista: la entrada de auditoría es el registro de cada exportación.
4. La respuesta trae el código de exportación, el código de verificación, la hora, la etiqueta del rol de la persona (nunca el nombre, PR-1) y el nombre del archivo. El esquema es `evidenceExportResponseSchema` (`layers/ola1/shared/ola1.ts`).
5. El navegador dibuja el archivo con un `canvas`:
   - La imagen fija sale del mismo origen (`GET .../evidence/image`) como bytes. `createImageBitmap(blob)` no marca el canvas como contaminado y no necesita `blob:` en `img-src`.
   - Dibuja los recuadros, la marca de agua diagonal "GC-HUB · USO PREVENTIVO · `<código>` · `<verificación>`" en blanco al 20 % y una franja de 80 px. A la izquierda, la franja tiene el isotipo, el hallazgo y la hora de captura. A la derecha tiene 3 líneas: "Exportación `<código>` · verificación `<verificación>`", "Rol `<rol>` · `<hora de exportación>`" y el texto de uso preventivo. El diseño es `EvidenciaExportada` (1280 × 720 más la franja).
   - La columna derecha usa como máximo la mitad del ancho de los textos. Si una línea es más larga, el canvas la estrecha (`maxWidth`). Así el título del hallazgo siempre tiene la otra mitad.
   - Espera la fuente Jost (`document.fonts.load`) antes de dibujar.
   - Descarga el archivo con `canvas.toBlob` y un enlace `<a download>`. Es una descarga, no una navegación. La CSP no cambia.
6. Si la imagen no está disponible (`202`, `404`, `409`, `410`, `429`, `503`), el navegador no llama al endpoint de exportación y no genera un archivo.
7. El formato del archivo es JPEG con calidad 0.92. La evidencia es una foto JPEG. Un PNG de una foto pesa varias veces más. La calidad 0.92 mantiene legible el texto de la marca de agua.
8. Un clip nunca se exporta. Si el hallazgo tiene un clip, el diálogo dice que solo se exporta la imagen fija.
9. El cálculo de la composición es puro y tiene tests (`layers/ola1/shared/ola1-evidence.ts`). El dibujo en el canvas no tiene tests unitarios.

### Código de verificación (16-nov-2026)

El código de exportación es predecible: `EXP-<año>-<secuencia>`. Antes, la trazabilidad del hallazgo lo mostraba junto al actor, y cualquier usuario con el hallazgo en su alcance la lee. Ese usuario podía dibujar un archivo con el código de otra persona. La auditoría atribuía ese archivo a la otra persona.

1. La trazabilidad dice solo "Evidencia exportada", con la persona como actor (igual que los otros pasos). El código de exportación queda en la auditoría. La auditoría exige `ola1-audit:read` y alcance total.
2. El servidor calcula un código de verificación: HMAC-SHA-256 de `exportId|findingId|sub|exportedAt`. Los 4 campos no tienen ambigüedad: el código de exportación, el UUID y la hora ISO tienen formato fijo sin `|`.
3. La clave es propia de esta función. Sale del secreto de la aplicación (`runtimeConfig.appSecret`, variable `NUXT_APP_SECRET`) con HKDF-SHA-256 (`node:crypto` `hkdfSync`, sal `gchub`, contexto `gchub/evidence-export/v1`). No hay una variable de entorno nueva. Nuxt sella la cookie de sesión con otra clave derivada del mismo secreto. Sin un secreto de 32 caracteres o más, la exportación responde `500` y no escribe nada.
4. El código usa los primeros 50 bits del HMAC en base32 de Crockford: 10 caracteres en grupos de 4, 4 y 2 (ejemplo: `K7Q2-M9TX-4B`). Motivos del largo:
   - Ningún endpoint verifica un código. Una persona sin la clave no puede probar códigos contra el servidor. Solo puede adivinar, con una probabilidad de 1 en 2^50 (cerca de 10^15) por archivo.
   - 10 caracteres sin `I`, `L`, `O` ni `U` se leen en una imagen y se dictan sin error.
5. El código está en la respuesta, en la marca de agua, en la franja del archivo y en la entrada de auditoría (`target.verificationCode`). P9 y el CSV de auditoría lo muestran en la columna del objeto ("verificación `<código>`"). La línea de log `audit` no lo tiene. Ningún log tiene la clave ni el HMAC completo.
6. `verifyExportCode()` (`layers/ola1/server/utils/ola1-export-code.ts`) calcula otra vez el código desde una entrada de auditoría y lo compara en tiempo constante (`timingSafeEqual`). Acepta minúsculas, sin guiones y los alias de Crockford (`I` y `L` = 1, `O` = 0). Un auditor compara el código de un archivo filtrado con la fila de la auditoría.

### Riesgo residual

- Un usuario con `ola1:read` puede obtener la imagen sin marca de agua. Solo la vista `evidence_view_image` queda en la auditoría.
- Un usuario puede dibujar un archivo con aspecto de exportado sin llamar al endpoint de exportación. No puede producir un código de verificación válido para un código de exportación.
- Una persona con un archivo exportado real puede copiar su franja y su marca de agua en otra imagen. Solo el dibujo del archivo en el servidor cierra este riesgo.
- La secuencia vuelve a empezar cuando el servidor reinicia. Un código de exportación puede repetirse. El código de verificación incluye `exportedAt` y `sub`, y distingue las 2 exportaciones.
- La auditoría guarda el código de verificación, y P9 y el CSV de auditoría lo muestran. Una persona con `ola1-audit:read` y alcance total, o una persona con una copia del CSV, puede copiar el código de la exportación de otra persona en un archivo dibujado. El código prueba que la exportación existe en la auditoría, no quién tiene el archivo. Trata el CSV de auditoría como un documento sensible. Si el equipo decide sacar el código de P9 y del CSV, `verifyExportCode()` sigue funcionando: calcula el código desde `exportId`, el hallazgo, `sub` y `at` de la entrada.
- Un cambio del secreto de la aplicación invalida los códigos anteriores: `verifyExportCode()` ya no los acepta. La auditoría de hoy está en memoria y se pierde con el reinicio que aplica el cambio (ADR 0013).

## Alternativas descartadas

- **Marca de agua en el servidor con una librería de imágenes (por ejemplo `sharp`).** Es una dependencia nativa nueva, con scripts de instalación (`allowBuilds`) y con superficie de ataque al decodificar imágenes. La persona ya está autorizada a ver la imagen sin marca.
- **SVG con la imagen incrustada.** Necesita `data:` con la imagen en base64 y un visor de SVG en el equipo de destino. Un SVG es fácil de editar.
- **Agregar `blob:` a `img-src`.** No es necesario con `createImageBitmap`. La regla 5.7 de `AGENTS.md` pide no relajar la CSP.
- **Código aleatorio (UUID).** No es legible por una persona en una imagen ni en una conversación. La secuencia por año sí lo es.
- **Una variable de entorno nueva para la clave del código de verificación.** Es un secreto más que gestionar. HKDF con un contexto propio da una clave independiente desde el secreto que la aplicación ya tiene.
- **HMAC completo (64 caracteres hexadecimales) en el archivo.** No se lee ni se dicta. Sin un endpoint que verifique códigos, 50 bits bastan.

## Consecuencias

- La marca de agua es una marca de trazabilidad. No es DRM: la persona que exporta ya ve la imagen sin marca en P2, y una persona con permiso puede recortar o editar el archivo. La marca une el archivo con la auditoría por el código de exportación y el código de verificación.
- Cada exportación escribe 2 entradas de auditoría: `evidence_view_image` (la descarga de la imagen fija) y `evidence_export` (con el código y el motivo).
- La secuencia está en memoria y se pierde al reiniciar el servidor, igual que la auditoría de la aplicación (ADR 0013). Después de un reinicio, un código puede repetirse en otro archivo. Cuando exista una base de datos, la secuencia y el registro de exportaciones pasan a ella. Actualización: el ADR 0025 los pasó a SQL Server (`ola1.counter` y `ola1.evidence_export`). Un reinicio ya no repite un código.
- Si el navegador falla al dibujar después del registro, la auditoría tiene la exportación sin archivo. El mensaje de error da el código.
- El aviso de éxito muestra el código de exportación y el código de verificación.
- El archivo no sigue el tema de la pantalla: usa los colores del tema oscuro de la marca, como el diseño.
- Una herramienta nueva de exportación de imágenes reutiliza `exportLayout()` y `renderEvidenceExport()`.

# 0021. Exportación de evidencia con marca de agua generada en el navegador

- Estado: Aceptada
- Fecha: 2026-11-13

## Contexto

P2-7 pide "Exportar evidencia": la persona escribe un motivo y recibe un archivo con marca de agua. La exportación queda en la auditoría (PR-4, PR-5, DAT-05, DAT-06, DAT-11).

Hasta hoy, `POST /api/ola1/findings/:id/export` escribía la auditoría y devolvía la misma URL de la imagen anonimizada. El diálogo prometía una marca de agua que no existía.

- El proyecto no tiene una librería de imágenes. Agregar una al servidor necesita la sección 7 de `AGENTS.md` y binarios nativos.
- La imagen viene del borde bajo demanda (ADR 0020). La persona ya tiene permiso para verla (`ola1:read`) y cada vista escribe auditoría.
- La CSP permite `img-src 'self' data:` y `connect-src 'self'`. No permite `blob:` en `img-src`.

## Decisión

1. El servidor registra la exportación primero. Valida el motivo (5 a 500 caracteres), crea un código de exportación y escribe la auditoría `evidence_export` con el código, el hallazgo y el motivo. Agrega el paso "Evidencia exportada · `<código>`" a la trazabilidad.
2. El código tiene el formato `EXP-<año>-<secuencia>`, con 6 dígitos o más (ejemplo: `EXP-2026-000123`). El año es el año local del sitio (`America/Santiago`). La secuencia empieza en 1 cada año.
3. La secuencia está en el estado de los usuarios (`Ola1State.exportSequence`). Es un contador, no una lista: la entrada de auditoría es el registro de cada exportación.
4. La respuesta trae el código, la hora, la etiqueta del rol de la persona (nunca el nombre, PR-1) y el nombre del archivo. El esquema es `evidenceExportResponseSchema` (`layers/ola1/shared/ola1.ts`).
5. El navegador dibuja el archivo con un `canvas`:
   - La imagen fija sale del mismo origen (`GET .../evidence/image`) como bytes. `createImageBitmap(blob)` no marca el canvas como contaminado y no necesita `blob:` en `img-src`.
   - Dibuja los recuadros, la marca de agua diagonal "GC-HUB · USO PREVENTIVO · `<código>`" en blanco al 20 % y una franja de 80 px con el isotipo, el hallazgo, la hora de captura, el código, el rol, la hora de exportación y el texto de uso preventivo. El diseño es `EvidenciaExportada` (1280 × 720 más la franja).
   - Espera la fuente Jost (`document.fonts.load`) antes de dibujar.
   - Descarga el archivo con `canvas.toBlob` y un enlace `<a download>`. Es una descarga, no una navegación. La CSP no cambia.
6. Si la imagen no está disponible (`202`, `404`, `409`, `410`, `429`, `503`), el navegador no llama al endpoint de exportación y no genera un archivo.
7. El formato del archivo es JPEG con calidad 0.92. La evidencia es una foto JPEG. Un PNG de una foto pesa varias veces más. La calidad 0.92 mantiene legible el texto de la marca de agua.
8. Un clip nunca se exporta. Si el hallazgo tiene un clip, el diálogo dice que solo se exporta la imagen fija.
9. El cálculo de la composición es puro y tiene tests (`layers/ola1/shared/ola1-evidence.ts`). El dibujo en el canvas no tiene tests unitarios.

## Alternativas descartadas

- **Marca de agua en el servidor con una librería de imágenes (por ejemplo `sharp`).** Es una dependencia nativa nueva, con scripts de instalación (`allowBuilds`) y con superficie de ataque al decodificar imágenes. La persona ya está autorizada a ver la imagen sin marca.
- **SVG con la imagen incrustada.** Necesita `data:` con la imagen en base64 y un visor de SVG en el equipo de destino. Un SVG es fácil de editar.
- **Agregar `blob:` a `img-src`.** No es necesario con `createImageBitmap`. La regla 5.7 de `AGENTS.md` pide no relajar la CSP.
- **Código aleatorio (UUID).** No es legible por una persona en una imagen ni en una conversación. La secuencia por año sí lo es.

## Consecuencias

- La marca de agua es una marca de trazabilidad. No es DRM: la persona que exporta ya ve la imagen sin marca en P2, y una persona con permiso puede recortar o editar el archivo. La marca une el archivo con la auditoría por el código de exportación.
- Cada exportación escribe 2 entradas de auditoría: `evidence_view_image` (la descarga de la imagen fija) y `evidence_export` (con el código y el motivo).
- La secuencia está en memoria y se pierde al reiniciar el servidor, igual que la auditoría de la aplicación (ADR 0013). Después de un reinicio, un código puede repetirse en otro archivo. Cuando exista una base de datos, la secuencia y el registro de exportaciones pasan a ella.
- Si el navegador falla al dibujar después del registro, la auditoría tiene la exportación sin archivo. El mensaje de error da el código.
- El archivo no sigue el tema de la pantalla: usa los colores del tema oscuro de la marca, como el diseño.
- Una herramienta nueva de exportación de imágenes reutiliza `exportLayout()` y `renderEvidenceExport()`.

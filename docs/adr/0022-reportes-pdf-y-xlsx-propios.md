# 0022. Reportes PDF y XLSX con generadores propios

- Estado: Aceptada
- Fecha: 2026-11-13

## Contexto

P8 (Reportes) ofrece 2 descargas por reporte: PDF y XLSX (P8-2, DAT-11). Hasta hoy:

- `ola1-pdf.ts` escribía un PDF de una página, solo texto, sin ajuste de línea. Un carácter fuera de Latin-1 salía como `?`.
- El botón "Descargar XLSX" entregaba un CSV con extensión `.csv`.
- Los CSV no tenían la marca de orden de bytes (BOM) de UTF-8. Excel mostraba mal los acentos.

El diseño de marca define 2 páginas A4 de ejemplo: encabezado con el isotipo, fila de metadatos, aviso de datos simulados, 4 tarjetas KPI, 7 secciones numeradas y pie con el texto de privacidad y "Página X de Y" en cada página.

Opciones para el PDF:

1. Una librería de PDF, por ejemplo `pdfkit` 0.20, con la fuente Jost incrustada.
2. Extender el generador propio: formas vectoriales, medición y ajuste de texto, y codificación WinAnsi con la fuente estándar Helvetica.

## Decisión

1. El PDF usa un generador propio (`layers/ola1/server/utils/ola1-pdf.ts`), opción 2:
   - PDF 1.4 con flujos de contenido comprimidos con `node:zlib` (FlateDecode).
   - Fuentes estándar Helvetica y Helvetica-Bold con `WinAnsiEncoding`. El código tiene la tabla de anchos de las métricas AFM de Adobe (Core 14) para medir el texto.
   - Ajuste de línea por espacios. Una palabra más ancha que la columna se corta por caracteres. Un espacio duro (U+00A0) mantiene unido "93,1 %".
   - Un carácter fuera de WinAnsi sale sin tilde o como `?`. Todos los caracteres del español (á é í ó ú ñ ü ¿ ¡ º %) están en WinAnsi.
   - Rectángulos con esquinas redondeadas, líneas, líneas discontinuas y trazos Bézier (isotipo de `AppLogo.vue`).
   - Límite de 40 páginas por archivo (`REPORT_PDF_MAX_PAGES`). Una página más lanza un error.
2. La plantilla (`ola1-report-pdf.ts`) dibuja el diseño de marca. El contenido fluye: un bloque que no cabe pasa a una página nueva, una tabla repite su encabezado, un título de sección no queda solo al final de una página.
3. El XLSX usa un generador propio (`ola1-xlsx.ts`): un ZIP con las partes XML de SpreadsheetML (ECMA-376). `node:zlib` da deflate y CRC-32 (`zlib.crc32`, Node 22.2 o superior).
   - Hojas "Resumen", "Hallazgos" y "Por punto". El reporte de disponibilidad agrega "Caídas".
   - Encabezado en negrita y fijo, anchos de columna, números y fechas como tipos reales (fecha en hora local de `America/Santiago`).
   - Todo texto es una cadena compartida escapada para XML. El generador nunca escribe una fórmula. Un texto que empieza con `=`, `+`, `-` o `@` lleva además el estilo `quotePrefix`.
   - Límite de 20 000 hallazgos en la hoja "Hallazgos". Si el período tiene más, una fila final lo indica.
4. Un solo modelo de contenido (`reportContent()` en `ola1-report-content.ts`) da los números de la vista previa, del PDF y del XLSX. El resumen de la lista usa la misma función `periodStats()`. La vista previa lista las mismas secciones, con los mismos nombres y en el mismo orden que el PDF.
5. Las secciones dependen del tipo de reporte:
   - Diario, semanal y mensual: hallazgos por hora (diario) o por día, por punto, por tipo, críticos más recientes, cumplimiento EPP, estado de puntos y cámaras, pendientes.
   - Eventos HSS: hallazgos por día, por punto, por tipo, críticos más recientes, pendientes.
   - Disponibilidad: disponibilidad por punto, caídas del período, incidentes del período.
6. Un reporte "Generar ahora" cubre el período en curso de su tipo hasta la hora del pedido: día (diario), semana (semanal y eventos HSS) o mes (mensual y disponibilidad).
7. Todos los CSV empiezan con el BOM de UTF-8 (`toCsv()`). `downloadText()` del navegador lo agrega otra vez, porque `$fetch` con `responseType: 'text'` lo quita al decodificar.
8. El reporte no tiene datos por persona (PR-1, PR-6): sin nombres de quien revisa, sin nombres de trabajadores, sin textos libres de personas (notas, títulos de incidentes). Un test busca los nombres de la semilla en el PDF y en el XLSX.

## Alternativas descartadas

- `pdfkit` con Jost incrustada. No se instaló ni se probó:
  - Una dependencia nueva cambia `apps/web/package.json` y `pnpm-lock.yaml`. Ese cambio reconstruye el contenedor `web` de `make dev`.
  - `pdfkit` 0.20 trae `fontkit`, `linebreak`, `png-js`, `fflate`, `@noble/ciphers` y `@noble/hashes`. La cadena de suministro crece por funciones que el reporte no usa (imágenes, cifrado, formularios).
  - La fuente de `@fontsource-variable/jost` es un WOFF2 variable. Incrustarla exige leer WOFF2 y elegir una instancia del eje de peso. Eso no está verificado con `fontkit`.
  - El reporte necesita pocas primitivas: texto, rectángulos, líneas y curvas.
- Una librería de hojas de cálculo (por ejemplo `exceljs`). El XLSX necesita 3 o 4 hojas sin fórmulas, sin gráficos y sin estilos complejos. Un ZIP con 10 partes XML es suficiente.
- Generar el PDF en el navegador (como la evidencia, ADR 0021). El archivo debe ser el mismo para la descarga y para una entrega programada futura (correo o SharePoint), sin navegador.

## Consecuencias

- El PDF usa Helvetica, no Jost. Helvetica es más ancha: algunas etiquetas usan un tamaño un poco menor que el diseño (tarjetas KPI y encabezados de tabla). Los colores, el isotipo, la estructura y las cifras tabulares (Helvetica tiene dígitos de ancho fijo) siguen el diseño.
- No hay kerning ni partición de palabras con guion.
- El PDF y el XLSX están solo en español. El campo `language: 'en'` de la programación no cambia el archivo todavía. Traducirlo exige también las etiquetas compartidas (tipos de hallazgo, decisiones, componentes) en inglés.
- La generación es trabajo síncrono del servidor, acotado por los límites: 10 filas de críticos en el PDF, 200 caídas y 200 incidentes, 20 000 hallazgos en el XLSX, 40 páginas.
- La generación no escribe archivos en disco y no hace peticiones salientes.
- El build de producción genera los archivos: el chunk de Nitro solo importa `node:zlib`. No lee archivos de datos en tiempo de ejecución.
- Un cambio de diseño se hace en `ola1-report-pdf.ts`. Un cambio de números se hace en `ola1-report-content.ts` y llega a la vista previa, al PDF y al XLSX.

## Relación con otros ADR

- ADR 0006: cuarentena y reglas de pnpm. Esta decisión no agrega dependencias.
- ADR 0013 y ADR 0025: el contenido se calcula del almacén en memoria en cada descarga. SQL Server es el registro durable de ese estado.
- ADR 0020: almacén y semilla. El reporte lee el almacén, nunca archivos de ejemplo.
- ADR 0021: la exportación de evidencia usa el navegador. El reporte usa el servidor.

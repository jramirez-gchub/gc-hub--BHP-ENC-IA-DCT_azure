# Diseños de los dashboards de la Torre de Control HSS

> Confidencial. Uso interno bajo el NDA con GC-HUB SpA.

Esta carpeta tiene los diseños de referencia de las 9 pantallas. El código de `apps/web/layers/tower` es la fuente vigente: si el diseño y el código son distintos, aplica el código.

## 1. Contenido

| Archivo | Pantallas | Cómo abrirlo |
| --- | --- | --- |
| [torre_control_hss.html](torre_control_hss.html) | P1 a P9 (maquetas del plan) | Abre el archivo en un navegador. |
| [canvas/Main.dc.html](canvas/Main.dc.html) | P3 · Vista espacial | Ver la sección 2. |
| [canvas/P6.dc.html](canvas/P6.dc.html) | P6 · Cumplimiento EPP y conductas | Ver la sección 2. |
| [canvas/P7.dc.html](canvas/P7.dc.html) | P7 · Desempeño del servicio | Ver la sección 2. |
| [canvas/P8.dc.html](canvas/P8.dc.html) | P8 · Reportes | Ver la sección 2. |
| [canvas/P9-zonas.dc.html](canvas/P9-zonas.dc.html) | P9 · Configuración: zonas y polígonos | Ver la sección 2. |
| [canvas/P9-auditoria.dc.html](canvas/P9-auditoria.dc.html) | P9 · Configuración: reglas y auditoría | Ver la sección 2. |
| [canvas/hss.css](canvas/hss.css) | Estilos comunes de los 6 diseños | Editor de texto. |
| [canvas/canvas.json](canvas/canvas.json) | Posición y título de cada diseño en el canvas | Editor de texto. |

## 2. Archivos `.dc.html`

- Son la fuente del canvas de diseño "Torre de Control HSS · Pantallas P3 a P9".
- Canvas (enlace privado): <https://claude.ai/artifact/1SGVuzpoJZEUQV4cHDks6Q>. Pide acceso a su autor.
- PRECAUCIÓN: un navegador no muestra bien estos archivos solos. Usan el script `support.js` del canvas, que no está en el repositorio.
- PRECAUCIÓN: cada archivo pide una hoja de estilos a `fonts.googleapis.com` y ejecuta el `support.js` de su carpeta. No pongas un `support.js` de origen desconocido en `canvas/`.
- Úsalos como especificación: lee el HTML y las clases de `hss.css`.
- `hss.css` usa los mismos tokens de color que `apps/web/app/assets/css/main.css`, en tema oscuro y claro.
- Todos los valores de los diseños son simulados.

## 3. Cambios

1. Si cambias una pantalla, actualiza primero `../03_pantallas.md` y el código.
2. Si cambias un diseño del canvas, copia otra vez el archivo `.dc.html` a `canvas/`.

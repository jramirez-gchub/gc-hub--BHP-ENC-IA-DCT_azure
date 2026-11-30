# 01. Principios y reglas de diseño

> Confidencial. Uso interno bajo el NDA con GC-HUB SpA.

Estas reglas son obligatorias en todas las pantallas. Si una tarea entra en conflicto con una regla, detente y pregunta.

## 1. Privacidad y uso de la información

| N.º | Regla | Requerimientos |
| --- | --- | --- |
| PR-1 | No muestres, cuentes ni ordenes personas. Agrega por punto, zona, turno, hora, tipo de evento y condición. | PRI-05, ALC-22, DET-11 |
| PR-2 | No crees un control para quitar la anonimización. La evidencia llega anonimizada desde el borde. | PRI-01, PRI-03 |
| PR-3 | Muestra la franja de privacidad en todas las pantallas: "Imágenes anonimizadas en el origen · Uso preventivo. No disciplinario. · La IA sugiere. Una persona decide." | PRI-05, IA-13 |
| PR-4 | Registra en auditoría cada vista de evidencia, exportación, descarga, sesión de video en vivo, sesión PTZ y cambio de configuración. | SEG-04, DAT-11 |
| PR-5 | Pide un motivo antes de exportar o preservar evidencia. | DAT-05, DAT-06, DAT-11 |
| PR-6 | No agregues búsqueda por persona, reconocimiento facial ni ranking de trabajadores. Estas funciones no existen en la plataforma. | ALC-22, PRI-04 |

Nota sobre PR-4 y PR-5 (ADR 0021): la evidencia exportada lleva una marca de agua con el código de exportación (`EXP-<año>-<secuencia>`) y una franja con el hallazgo, el rol de quien exporta y el texto "Uso preventivo. No disciplinario.". El navegador la aplica a una imagen que la persona ya está autorizada a ver. Es una marca de trazabilidad, no un control de copia (DRM): el código une el archivo con la entrada `evidence_export` de la auditoría, que tiene el usuario y el motivo. El archivo nunca lleva el nombre de una persona.

## 2. Revisión humana

| N.º | Regla | Requerimientos |
| --- | --- | --- |
| RH-1 | Cada hallazgo tiene un estado de revisión: `pending`, `confirmed`, `dismissed` o `escalated`. | PUB-08, IA-13 |
| RH-2 | La decisión guarda usuario, hora y motivo. Un descarte necesita un motivo de la lista. | PUB-09, DAT-03 |
| RH-3 | Si otro usuario decide primero, la API responde `409`. La interfaz muestra la decisión existente y bloquea los botones. | PUB-09 |
| RH-4 | El texto de la interfaz nunca dice que la IA "decide". Usa "detecta", "sugiere" o "publica". | IA-13 |

## 3. Frescura del dato

| N.º | Regla | Requerimientos |
| --- | --- | --- |
| FD-1 | Cada respuesta de la API incluye `generatedAt` y `dataAsOf`. | VIS-07, KPI-16 |
| FD-2 | Muestra la hora de `dataAsOf` en la barra superior. | VIS-07 |
| FD-3 | Si `now - dataAsOf > 30 min`, muestra un aviso ámbar: "Dato desactualizado. Último cálculo HH:MM." | VIS-07, KPI-16 |
| FD-4 | El feed de alertas usa SSE (`/api/tower/stream`). Los KPI se recalculan cada 30 min como máximo. | PUB-01, VIS-07 |
| FD-5 | Muestra todas las horas en `America/Santiago`. La API entrega UTC. | DAT-02 |

## 4. Estado y color

Usa los tokens del tema en `apps/web/app/assets/css/main.css`. No uses colores fijos en los componentes.

| Estado | Uso | Forma además del color |
| --- | --- | --- |
| Crítico | Hallazgo crítico, KPI que no cumple, punto sin enlace | Badge con texto "Crítico" o "No cumple" |
| Atención | Pendiente, en riesgo, batería baja, por definir | Badge con texto |
| Cumple | KPI que cumple, punto operando, hallazgo confirmado | Badge con texto |
| Sin activar | Punto no activado, descartado | Badge gris con texto |
| Simulado | Marca de datos simulados | Badge con borde punteado |

Reglas:

1. Cada estado lleva texto. No uses solo color.
2. Las series de los gráficos usan dos tonos neutros de la paleta (azul y naranja). No uses rojo ni verde para series.
3. El mapa de calor usa una escala de un solo tono, de claro (bajo) a oscuro (alto).
4. Los gráficos tienen tooltip al pasar el cursor y una tabla equivalente para accesibilidad.

## 5. Estilo de la interfaz

1. Usa los componentes de `apps/web/app/components/ui` (shadcn-nuxt). Agrega los que faltan con `pnpm --filter web ui:add <componente>`.
2. Estilo minimalista: fondo neutro, bordes de 1 px, radio de 10 px en paneles, sin sombras fuertes.
3. Usa números tabulares (`tabular-nums`) en tablas y KPI.
4. Cada pantalla funciona en tema claro y oscuro.
5. Cada pantalla funciona en 1280 px de ancho. P1, P2 y P4 funcionan también en un teléfono (VIS-13).
6. Los textos de la interfaz siguen el estilo de `AGENTS.md` §1: frases cortas y voz activa.
7. Un botón dice exactamente qué hace. Después de la acción, un toast confirma: "Hallazgo confirmado", "Versión publicada".

## 6. Alcance

1. Las vistas funcionan con 1 punto y con 10 puntos sin cambios (ALC-03, ARQ-18).
2. No agregues funciones fuera del alcance de la Torre de Control HSS (ALC-09).
3. Los datos de la Torre de Control HSS usan el modelo común de datos de la Torre de Control (VIS-01, INT-07, TBD-13).

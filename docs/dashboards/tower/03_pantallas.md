# 03. Pantallas y componentes

> Confidencial. Uso interno bajo el NDA con GC-HUB SpA.

Este archivo define cada pantalla. Cada tabla numera los componentes. El número coincide con el marcador violeta de la maqueta en [`diseno/torre_control_hss.html`](diseno/torre_control_hss.html).

Reglas de lectura:

- La columna **Controles y acción** dice qué pasa cuando el usuario usa el control.
- Los ID `TBD-NN` y `DIF-NN` indican un punto abierto. Ver [06_decisiones_abiertas.md](06_decisiones_abiertas.md).
- La línea **Datos** indica el endpoint y el archivo de datos sintéticos. Ver [04_contrato_api.md](04_contrato_api.md).


---

## Controles globales

La barra superior y la franja de privacidad aparecen en todas las pantallas. Los filtros se guardan como parámetros de query en la URL.

| N.º | Componente | Función | Controles y acción | Requerimientos |
| --- | --- | --- | --- | --- |
| 1 | **Ruta de navegación** | Indica la pantalla actual dentro de la Torre de Control. | - **Clic en "Torre de Control"**: vuelve a la vista que integra las tres Olas. | `VIS-01` `INT-07` |
| 2 | **Período** | Define el rango de tiempo de todos los componentes de la pantalla. | - **Turno actual / Hoy / 7 días / 30 días**: aplica el rango y actualiza la URL.<br>- **Personalizado**: abre un calendario con fecha y hora de inicio y fin. Máximo 60 días (retención). | `DET-14` `DAT-04` |
| 3 | **Turno** | Filtra por turno de trabajo. | - **Todos / Día / Noche**: aplica el filtro. Los horarios de turno se configuran en P9. | `DET-14` `DET-12` |
| 4 | **Punto** | Filtra por punto de monitoreo. Muestra solo puntos activados. | - **Selección múltiple**: aplica el filtro a todos los componentes. | `ALC-03` `ARQ-18` |
| 5 | **Frescura del dato** | Muestra la hora del último cálculo y el tiempo al próximo refresco. Si la edad supera 30 min, el punto cambia a ámbar y aparece un aviso. | - **Actualizar**: pide un nuevo cálculo. No reduce el intervalo programado. | `VIS-07` `KPI-16` |
| 6 | **Marca de datos simulados** | Aparece en desarrollo, pruebas y piloto off-site. No aparece en producción. | - Sin acción. | `ARQ-10` |
| 7 | **Idioma** | Cambia el idioma de la interfaz. | - **ES / EN**: cambia textos y formatos de fecha y número. La preferencia queda en el perfil. | `VIS-15` `TBD-15` |
| 8 | **Usuario** | Muestra las iniciales y el rol. | - **Clic**: abre el menú con rol, idioma, ayuda y cerrar sesión. | `VIS-14` `SEG-02` `INT-03` |
| 9 | **Franja de privacidad** | Recuerda las reglas de uso en cada pantalla. No se puede cerrar. | - Sin acción. El enlace "Su acceso queda registrado" abre la política de uso. | `PRI-05` `PRI-10` `IA-13` |

### Íconos de los tipos de evento

Cada tipo de evento tiene 1 ícono fijo, igual en todas las pantallas (`TowerEventTypeIcon.vue`). El ícono acompaña al texto del tipo y nunca lo reemplaza. Su color es neutro: los colores de estado son solo para la severidad y la revisión.

| Tipo de evento | Ícono (Lucide) |
| --- | --- |
| Sin casco | `HardHat` (casco) |
| Sin chaleco reflectante | `Shirt` (prenda) |
| Ingreso a zona restringida | `Fence` (cerco) |
| Persona a menos de 12 m de equipo móvil | `Truck` (camión) |
| Uso de celular en zona prohibida | `PhoneOff` (teléfono tachado) |
| Uso de celular | `Smartphone` (celular) |
| Regla creada en P9 | `TriangleAlert` (ícono genérico) |

El ícono aparece en: alertas críticas de P1, tabla, detalle y filtro Tipo de P2, eventos en el plano de P3, hallazgos recientes de P5, filtro Tipo de P6, y reglas y zonas de P9.

---

## P1 · Resumen operativo

- **Ruta:** `/app/tower`
- **Objetivo:** Responde dos preguntas en 10 s: ¿hay un hallazgo crítico ahora? y ¿el sistema funciona? Es la pantalla de inicio y la vista para el videowall.
- **Usuarios:** Todos los perfiles
- **Refresco:** Feed: inmediato (SSE). KPI: ≤ 30 min. Período por defecto: turno actual.
- **Datos:** `GET /api/tower/summary` · `GET /api/tower/stream` → `api/summary.json`, `api/stream.sample.ndjson`

| N.º | Componente | Función | Controles y acción | Requerimientos |
| --- | --- | --- | --- | --- |
| 1 | **Fila de indicadores** | Muestra 6 indicadores del turno con una tendencia corta. Un borde de color marca el estado que requiere atención. | - **Clic en una tarjeta**: abre la pantalla de detalle con el mismo filtro. Críticos y Pendientes → P2. Cumplimiento → P6. Plazo y disponibilidad → P7. Puntos → P4.<br>- **Pasar el cursor**: muestra la definición del indicador. | `IND-01` `IND-10` `IND-03` `KPI-15` `KPI-11` `KPI-04` |
| 2 | **Mapa de puntos** | Muestra la ubicación y el estado de cada punto. Los puntos sin activar aparecen con borde punteado. | - **Clic en un punto**: abre P5 del punto.<br>- **Pasar el cursor**: muestra estado, frente y última señal. | `ALC-03` `ALC-06` `OPS-02` |
| 3 | **Alertas críticas del turno** | Lista los hallazgos críticos, el más nuevo arriba. Un hallazgo nuevo se marca con borde rojo durante 60 s. Cada fila muestra el plazo de publicación. | - **Clic en una alerta**: abre P2 con la alerta seleccionada.<br>- **Silenciar sonido**: desactiva el aviso sonoro en este navegador.<br>- **Ver todas**: abre P2 con el filtro del turno. | `PUB-01` `PUB-02` `PUB-08` `IND-01` |
| 4 | **Hallazgos por hora** | Barras de críticos y no críticos por hora del turno. Ayuda a ver los cambios de turno. | - **Pasar el cursor**: muestra los valores de la hora.<br>- **Clic en una barra**: abre P2 filtrado por esa hora. | `DET-14` `PUB-03` |
| 5 | **Salud del sistema** | Resume cámaras, enlace, energía, cómputo de borde y plataforma. Muestra solo lo que necesita atención. | - **Abrir flota**: abre P4.<br>- **Clic en una fila**: abre P4 filtrado por el componente. | `OPS-03` `HW-30` `HW-40` `KPI-10` |

Estados y reglas:

- **Dato desactualizado.** Si el último cálculo tiene más de 30 min, aparece un aviso ámbar arriba de los indicadores.
- **Sin hallazgos.** El feed muestra "Sin hallazgos críticos en el turno" y la hora de la última verificación.
- **Punto sin enlace.** El punto aparece en rojo. Sus hallazgos llegan después con la hora real de captura y la marca "fuera de plazo".
- **Modo videowall.** Parámetro ?pantalla=muro: oculta la navegación, agranda el texto y rota P1 → P4 cada 60 s.

---

## P2 · Alertas y revisión humana

- **Ruta:** `/app/tower/alerts` y `/app/tower/alerts/[id]`
- **Objetivo:** El analista revisa cada hallazgo con su evidencia y registra una decisión. La decisión alimenta IND-12 y el reporte diario.
- **Usuarios:** Operador de Torre de Control · Analista HSS (`analyst`)
- **Refresco:** Inmediato al publicar un hallazgo. Período por defecto: hoy, pendientes primero.
- **Datos:** `GET /api/tower/findings` · `GET /api/tower/findings/:id` · `POST /api/tower/findings/:id/decision` → `api/findings.*.json`

| N.º | Componente | Función | Controles y acción | Requerimientos |
| --- | --- | --- | --- | --- |
| 1 | **Filtros y búsqueda** | Filtra la lista por tipo, severidad, estado de revisión, zona y cámara. La búsqueda acepta el ID del hallazgo. | - **Cambiar un filtro**: actualiza la lista y la URL.<br>- **Limpiar filtros**: vuelve al filtro por defecto (Hoy, Pendiente primero). | `PUB-05` `DET-10` |
| 2 | **Lista de hallazgos** | Muestra cada hallazgo con hora de captura, tipo, severidad, ubicación, latencia y estado. La latencia sobre 2 min aparece en rojo. | - **Clic en una fila**: carga el detalle a la derecha.<br>- **Clic en un encabezado**: ordena por esa columna.<br>- **Teclas J / K**: pasa al hallazgo siguiente o anterior. | `PUB-01` `PUB-05` `KPI-15` |
| 3 | **Visor de evidencia** | Muestra la imagen o el clip anonimizado con cajas y zonas. La imagen ya llega anonimizada desde el borde. | - **Clip ±10 s**: reproduce el clip del evento.<br>- **Cuadro anterior / siguiente**: avanza de a un cuadro.<br>- **Cajas / Zonas**: muestra u oculta las capas.<br>- **Ampliar**: abre la imagen en un diálogo grande.<br>- **Acercar / Alejar / Restablecer**: zoom de la imagen ampliada, hasta 800 %. Un clic en la imagen acerca en ese punto; con Mayús, aleja. También con la rueda del mouse y las teclas `+`, `-` y `0`. Arrastrar mueve la imagen.<br>- **Acercar al hallazgo**: centra y amplía el recuadro del hallazgo.<br>- No hay control para quitar la anonimización. | `PUB-04` `PRI-01` `PRI-03` `TBD-04` |
| 4 | **Metadatos** | Muestra tipo, zona, hora de captura y de publicación, condición, confianza, versión del modelo y de las reglas, y coordenadas. | - **Clic en la versión**: abre P9, pestaña Modelos. | `PUB-05` `DAT-02` `IA-11` |
| 5 | **Decisión humana** | Registra la decisión de una persona sobre el hallazgo. La decisión guarda usuario, hora y motivo. | - **Confirmar hallazgo**: estado Confirmada. Cuenta como alerta correcta para IND-12.<br>- **Descartar**: abre un diálogo con motivo obligatorio (falso positivo, duplicado, fuera de zona, otro). Estado Descartada.<br>- **Escalar a HSS BHP**: abre un diálogo con destinatario y nota. Envía un aviso. Estado Escalada.<br>- **Agregar nota**: agrega texto a la trazabilidad. | `PUB-08` `IA-13` `KPI-12` `IND-12` |
| 6 | **Trazabilidad** | Línea de tiempo desde la captura hasta el reporte. Cada paso muestra hora y sistema o usuario. | - **Pasar el cursor por un paso**: muestra el detalle técnico (ID de mensaje, host de borde). | `PUB-09` `DAT-03` |
| 7 | **Exportar y preservar** | Acciones de evidencia con permiso especial. | - **Exportar evidencia**: pide motivo y genera un archivo con marca de agua. Queda en auditoría.<br>- **Preservar evidencia**: pide motivo (incidente, investigación, requerimiento legal). La evidencia no se elimina a los 60 días. | `DAT-05` `DAT-06` `DAT-11` `SEG-04` |

Estados y reglas:

- **Hallazgo duplicado.** Si dos cámaras ven el mismo evento, el sistema los agrupa en una fila con la marca "2 cámaras".
- **Evidencia en cola.** Si la evidencia aún no llega por el enlace, el visor muestra "Evidencia en camino" y los metadatos disponibles.
- **Sin permiso.** Un viewer ve la lista y la evidencia, pero no ve los botones de decisión, exportación ni preservación.
- **Conflicto de decisión.** Si otro usuario decide primero, el detalle muestra su decisión y bloquea los botones.

---

## P3 · Vista espacial

- **Ruta:** `/app/tower/spatial?pointId=`
- **Objetivo:** Muestra dónde ocurren los hallazgos respecto a zonas, cobertura de cámaras y equipos. Es un plano 2D en metros, no un modelo 3D.
- **Usuarios:** Analista HSS · Operación GC-HUB · BHP
- **Refresco:** ≤ 30 min. Eventos: inmediato. Período por defecto: turno actual y punto seleccionado.
- **Datos:** `GET /api/tower/spatial?pointId=` → `api/spatial.P-0N.json`

| N.º | Componente | Función | Controles y acción | Requerimientos |
| --- | --- | --- | --- | --- |
| 1 | **Selector de punto y plano** | Muestra el plano del área del punto con su escala. El plano usa coordenadas reales del carro. | - **Cambiar punto** (filtro global): carga el plano del punto. | `HW-14` `PUB-04` |
| 2 | **Capas** | Activa o desactiva capas del plano. | - **Zonas**: polígonos de monitoreo, restringidos y de exclusión.<br>- **Cobertura**: campo visual de cada cámara.<br>- **Eventos**: un marcador por hallazgo.<br>- **Mapa de calor**: densidad de hallazgos del período.<br>- **Equipos**: posición de equipos detectados (si la regla persona-equipo está activa). | `DET-04` `VIS-08` `DET-07` |
| 3 | **Controles de vista** | Cambian el encuadre del plano. | - **+ / −**: acerca o aleja. También con la rueda del mouse.<br>- **Arrastrar**: mueve el plano.<br>- **Restablecer**: vuelve al encuadre inicial. | `—` |
| 4 | **Línea de tiempo** | Muestra los eventos acumulados hasta la hora elegida. | - **Arrastrar el control**: cambia la hora.<br>- **Reproducir**: avanza 15 min por segundo.<br>- **Día / Noche**: cambia al rango del turno. | `DET-14` `DET-12` |
| 5 | **Eventos en el mapa** | Lista los eventos visibles en el plano. | - **Clic en un evento**: resalta el marcador.<br>- **Revisar**: abre P2 con el hallazgo.<br>- **Clic en un marcador del plano**: selecciona el evento en la lista. | `PUB-04` `PUB-05` |
| 6 | **Leyenda** | Explica colores y trazos. Cada estado usa color y forma. | - Sin acción. | `—` |

---

## P4 · Flota de puntos de monitoreo

- **Ruta:** `/app/tower/points`
- **Objetivo:** Muestra el estado técnico de todos los puntos: cámaras, enlace, energía y cómputo de borde. La tabla tiene siempre 10 filas.
- **Usuarios:** Operación GC-HUB · Torre de Control · BHP
- **Refresco:** Telemetría cada 60 s. KPI ≤ 30 min.
- **Datos:** `GET /api/tower/points` · `GET /api/tower/incidents` · `GET /api/tower/maintenance` → `api/points.list.json`, `api/incidents.json`, `api/maintenance.json`

| N.º | Componente | Función | Controles y acción | Requerimientos |
| --- | --- | --- | --- | --- |
| 1 | **Indicadores de flota** | Muestra puntos operando, disponibilidad agregada, cámaras en línea, imágenes recibidas, incidentes y uso del almacenamiento. | - **Clic en una tarjeta**: filtra la tabla o abre P7. | `KPI-04` `KPI-11` `IND-20` `IND-24` `IND-25` `IND-31` |
| 2 | **Tabla de flota** | Una fila por punto, hasta 10. Muestra estado, cámaras, enlace, batería, autonomía, borde, última señal y disponibilidad del mes. | - **Clic en una fila**: abre P5.<br>- **Clic en un encabezado**: ordena.<br>- **Estado**: filtra por estado.<br>- **Exportar CSV**: descarga la tabla (queda en auditoría). | `OPS-02` `HW-30` `HW-31` `HW-40` `HW-43` `ALC-03` `ALC-04` |
| 3 | **Última imagen de cada punto** | Muestra el último snapshot anonimizado de la cámara principal. Si la imagen tiene más de 5 min, aparece en gris con la hora. | - **Clic en una imagen**: abre P5 con la cámara. | `VIS-02` `DIF-02` `PRI-01` |
| 4 | **Incidentes técnicos** | Lista los incidentes abiertos con plazo de SLA restante. | - **Clic en un incidente**: abre el detalle con causa, responsable y acciones.<br>- **Registrar incidente**: abre un formulario (punto, componente, descripción). | `OPS-11` `OPS-14` `KPI-07` `OPS-04` |
| 5 | **Mantenciones programadas** | Muestra las ventanas de mantención. Las horas en mantención no cuentan como indisponibilidad. | - **Clic**: abre el detalle y el plan preventivo. | `OPS-08` `OPS-09` `OPS-13` `KPI-10` |

Estados y reglas:

- **Punto no activado.** La fila muestra el estado de la orden de BHP. No muestra telemetría.
- **Punto en traslado.** Estado "En traslado". La disponibilidad no cuenta mientras la reubicación está aprobada por BHP.
- **Telemetría ausente.** Si el controlador de energía no informa la batería, la celda muestra "—" con una nota.

---

## P5 · Detalle de punto y cámaras

- **Ruta:** `/app/tower/points/[id]`
- **Objetivo:** Muestra las cámaras de un punto (1 a 8, por rol), el control remoto de una cámara PTZ y la telemetría de 24 h. Desde el [ADR 0024](../../adr/0024-camaras-por-rol.md) un punto tiene cámaras `panoramic` y `ptz`. No hay "cámara superior". El video en vivo es bajo demanda y tiene un límite de 5 min.
- **Usuarios:** Torre de Control · Operación GC-HUB
- **Refresco:** Snapshot cada 30 s. Vivo bajo demanda. Telemetría 24 h cada 5 min.
- **Datos:** `GET /api/tower/points/:id` · `GET /api/tower/points/:id/telemetry` · `POST /api/tower/cameras/:id/ptz/*` → `api/points.detail.P-0N.json`, `api/points.telemetry.P-0N.json`

| N.º | Componente | Función | Controles y acción | Requerimientos |
| --- | --- | --- | --- | --- |
| 1 | **Encabezado del punto** | Muestra estado, fecha de activación, versión del modelo y de las reglas, y coordenadas. | - **Ver zonas del punto**: abre P9 filtrado por el punto.<br>- **Reportar falla**: abre el formulario de incidente con el punto ya elegido. | `HW-13` `IA-11` `OPS-11` |
| 2 | **Cuadrícula de cámaras** | Muestra todas las cámaras del punto: las panorámicas en una fila ancha y las PTZ debajo. Por defecto muestra snapshots cada 30 s. | - **1 × 1 / 2 × 2**: cambia la disposición.<br>- **Snapshot / En vivo**: En vivo abre una sesión de video de 5 min por cámara y muestra el consumo de enlace. Al terminar, vuelve a snapshot.<br>- **Clic en una cámara**: la amplía. | `VIS-02` `VIS-03` `DIF-02` `HW-01` `HW-02` |
| 3 | **Control PTZ** | Permite mover una cámara PTZ para inspección visual. Solo un usuario a la vez por cámara. | - **Selector de PTZ**: elige la cámara que se controla. Por defecto `PTZ-1`.<br>- **Tomar control**: bloquea la cámara elegida para el usuario por 5 min. El estado cambia a "En uso por AN".<br>- **Flechas / HOME**: mueven la cámara o la llevan a la posición de vigilancia.<br>- **Zoom + / −**: zoom óptico.<br>- **Presets**: llevan la cámara a una posición guardada. **Guardar preset** solo para admin.<br>- Al terminar la sesión, la cámara vuelve a vigilancia. El sistema registra cada movimiento. | `VIS-04` `HW-03` `DIF-01` `SEG-04` |
| 4 | **Telemetría 24 h** | Muestra batería, generación solar, latencia del enlace y temperatura del borde. | - **Pasar el cursor**: muestra el valor de la hora. | `HW-31` `HW-33` `HW-43` `HW-23` `OPS-03` |
| 5 | **Hallazgos recientes del punto** | Lista los hallazgos del punto en el período. | - **Ver en Alertas**: abre P2 filtrado por el punto. | `VIS-05` |

Estados y reglas:

- **Cámara PTZ ocupada.** El control muestra "En uso por XX · 03:12" y el botón cambia a "Pedir control".
- **Enlace insuficiente.** Si el ancho de banda no alcanza, el botón En vivo queda inactivo con el motivo.
- **Anonimización del video en vivo.** Por definir (TBD-04). Mientras no hay decisión, el video en vivo se anonimiza igual que los snapshots.

---

## P6 · Analítica de cumplimiento EPP y conductas

- **Ruta:** `/app/tower/compliance`
- **Objetivo:** Muestra tendencias por zona, turno, hora y condición. Compara zonas y turnos. Nunca compara personas.
- **Usuarios:** HSS BHP · Supervisión EPCM · Ejecutivos
- **Refresco:** ≤ 30 min. Período por defecto: 7 días.
- **Datos:** `GET /api/tower/analytics/compliance?period=7d|30d` → `api/analytics.compliance.7d.json`, `api/analytics.compliance.30d.json`

| N.º | Componente | Función | Controles y acción | Requerimientos |
| --- | --- | --- | --- | --- |
| 1 | **Filtros de análisis** | Agregan zona, tipo de EPP o conducta y condición de captura a los filtros globales. | - **Abrir en Power BI**: abre el informe equivalente (si BHP elige Power BI para esta vista).<br>- **Exportar**: descarga los datos agregados en XLSX. | `VIS-06` `DAT-12` |
| 2 | **Indicadores del período** | Muestra cumplimiento EPP, observaciones, incumplimientos, día vs noche, ingresos a zona restringida e interacciones persona-equipo. | - **Clic en una tarjeta**: aplica el filtro al resto de la pantalla. | `IND-03` `IND-04` `IND-05` `IND-06` `IND-08` `IND-09` |
| 3 | **Mapa de calor zona × hora** | Muestra el porcentaje de observaciones con incumplimiento. Un color más oscuro indica más incumplimiento. Las líneas marcan los cambios de turno. | - **Pasar el cursor**: muestra zona, hora y valor.<br>- **Clic en una celda**: abre P2 filtrado por zona y hora. | `DET-14` `VIS-08` |
| 4 | **Cumplimiento diario** | Línea de cumplimiento por día para el turno de día y el de noche, con la referencia de 95 %. | - **Pasar el cursor**: muestra los valores del día. | `DET-12` `DET-14` |
| 5 | **Hallazgos por tipo** | Barras con el total de hallazgos por tipo en el período. | - **Clic en una barra**: filtra la pantalla por ese tipo. | `DET-02` `DET-06` `DET-08` |
| 6 | **Por condición de captura** | Compara hallazgos y descartes por condición: sol, contraluz, polvo y noche. Un descarte alto indica que el modelo o la regla necesita un ajuste. | - **Clic en una fila**: filtra la pantalla por la condición. | `DET-16` `DET-12` `IA-10` `OPS-18` |
| 7 | **Comparación por zona** | Tabla de zonas con cumplimiento, tendencia y conteos. Ordena de menor a mayor cumplimiento. No existe una vista por persona. | - **Clic en una zona**: abre P3 con la zona. | `DET-14` `PRI-05` `ALC-22` |

Estados y reglas:

- **Pocas observaciones.** Si una celda tiene menos de 20 observaciones, aparece con trama y sin porcentaje.
- **Sin ranking de personas.** La pantalla no tiene ningún agregado por persona. Esta regla aplica también a la exportación.

---

## P7 · Desempeño del servicio (KPI contractuales)

- **Ruta:** `/app/tower/performance?month=`
- **Objetivo:** Muestra cada KPI del SoW contra su meta, con evidencia. BHP evalúa. GC-HUB no evalúa su propio desempeño.
- **Usuarios:** BHP evaluador · Project Controls · PM GC-HUB
- **Refresco:** Diario. Cierre mensual.
- **Datos:** `GET /api/tower/kpis?month=` → `api/kpis.2027-01.json`, `api/kpis.2027-02.json`

| N.º | Componente | Función | Controles y acción | Requerimientos |
| --- | --- | --- | --- | --- |
| 1 | **Selector de mes y fuente** | Define el mes de evaluación. Indica que la fuente es la telemetría y que BHP evalúa. | - **Mes**: cambia el período.<br>- **Exportar datos y evidencia**: genera un paquete con datos, fórmulas y evidencia en formato abierto. | `DAT-12` `KPI-01` |
| 2 | **KPI de desempeño** | Tabla de KPI-10 a KPI-17 con valor, meta, estado y tendencia de 6 meses. Estados: Cumple, En riesgo, No cumple, Meta por definir. | - **Ver**: abre la evidencia del KPI (registros de origen). | `KPI-10` `KPI-11` `KPI-12` `KPI-13` `KPI-14` `KPI-15` `KPI-16` `KPI-17` |
| 3 | **Latencia de publicación** | Histograma de segundos entre captura y publicación. La línea marca 2 min. Muestra mediana y p95. | - **Pasar el cursor**: muestra el conteo del rango.<br>- **Clic en una barra**: lista los eventos del rango. | `KPI-15` `PUB-01` `TBD-10` |
| 4 | **Disponibilidad por punto** | Barras por punto contra la meta de 95 %, y la agregada contra 97 %. | - **Clic en una barra**: abre el detalle de caídas del punto. | `KPI-11` `VIS-12` |
| 5 | **Campañas de validación IA** | Lista las campañas con muestra etiquetada, precisión y detección. | - **Clic**: abre el informe de la campaña. | `IA-07` `IA-08` `KPI-12` `KPI-13` `TBD-17` |
| 6 | **KPI de negocio** | Tabla de KPI-01 a KPI-07. | - **Clic**: abre la evidencia del KPI. | `KPI-01` `KPI-02` `KPI-03` `KPI-04` `KPI-05` `KPI-06` `KPI-07` |

Estados y reglas:

- **KPI sin meta.** KPI-14 y los umbrales finales de KPI-12 y KPI-13 muestran "Meta por definir" hasta el acuerdo con BHP.
- **Cierre de mes.** Al cerrar el mes, los valores quedan fijos con fecha de cierre. Un recálculo crea una versión nueva.

---

## P8 · Reportes

- **Ruta:** `/app/tower/reports?type=`
- **Objetivo:** Lista los reportes automáticos y su estado de entrega. Permite ver, descargar y programar reportes.
- **Usuarios:** Todos (lectura) · `admin` (programación)
- **Refresco:** Al generar cada reporte.
- **Datos:** `GET /api/tower/reports` · `GET /api/tower/reports/:id` · `GET/PUT /api/tower/report-schedules` → `api/reports.*.json`, `api/report-schedules.json`

| N.º | Componente | Función | Controles y acción | Requerimientos |
| --- | --- | --- | --- | --- |
| 1 | **Tipos de reporte** | Pestañas por tipo de reporte. | - **Diario**: alertas y eventos del día, críticos y no críticos.<br>- **Semanal / Mensual**: tendencias y KPI.<br>- **Eventos HSS**: eventos con evidencia visual.<br>- **Disponibilidad**: estado de cámaras, caídas, accesos e incidentes.<br>- **Time-lapse**: video por paquete de construcción. | `VIS-09` `VIS-10` `VIS-11` `VIS-12` `PUB-03` |
| 2 | **Reportes generados** | Lista los reportes con hora de generación y estado de entrega. | - **Ver**: abre la vista previa.<br>- **Descargar**: descarga PDF o XLSX. Queda en auditoría. | `KPI-05` `DAT-11` |
| 3 | **Vista previa** | Muestra las secciones del reporte seleccionado. | - **Abrir**: abre el reporte completo. | `VIS-09` `PUB-03` |
| 4 | **Programación** | Define hora, idioma y destinatarios por perfil. | - **Guardar programación**: aplica desde el próximo ciclo.<br>- **Generar ahora**: genera el reporte del período elegido.<br>- **Publicar copia en SharePoint**: carga el reporte en el repositorio maestro de BHP. | `VIS-15` `VIS-17` `INT-05` |

Estados y reglas:

- **Reporte atrasado.** Si el reporte no se genera a la hora, aparece en ámbar y el sistema avisa al admin.
- **Time-lapse por definir.** La pestaña muestra "Por definir (TBD-14)" hasta acordar frecuencia de captura y tamaño.

---

## P9 · Configuración

- **Ruta:** `/app/tower/config/[tab]` (`zones`, `rules`, `users`, `models`, `audit`)
- **Objetivo:** Permite dibujar zonas, definir reglas, administrar alcance de usuarios, ver modelos y revisar la auditoría. Cada cambio crea una versión. El punto aplica solo la versión publicada.
- **Usuarios:** `admin` · Auditoría: `admin`
- **Refresco:** Al guardar o publicar.
- **Datos:** `GET /api/tower/zones` · `GET /api/tower/zones/versions` · `GET /api/tower/event-rules` · `GET /api/tower/models` · `GET /api/tower/users` · `GET /api/tower/audit` → `api/zones.*.json`, `api/event-rules.json`, `api/models.json`, `api/users.json`, `api/audit.json`

| N.º | Componente | Función | Controles y acción | Requerimientos |
| --- | --- | --- | --- | --- |
| 1 | **Pestañas de configuración** | Agrupan las funciones de administración. | - **Zonas y polígonos**: editor de zonas por cámara.<br>- **Reglas de eventos**: tipos de evento, severidad y parámetros.<br>- **Usuarios y roles**: asignación de roles del IdP y alcance por punto.<br>- **Modelos y versiones**: versión activa por punto e historial.<br>- **Auditoría**: registro de accesos, vistas, exportaciones, PTZ y cambios. | `VIS-14` `SEG-02` `SEG-04` `IA-11` `DAT-11` |
| 2 | **Editor de polígonos** | Dibuja zonas sobre la imagen de referencia de la cámara. No requiere trabajo en terreno. | - **Dibujar polígono**: clic agrega un vértice. Doble clic cierra la zona.<br>- **Editar vértices**: arrastrar mueve un vértice.<br>- **Eliminar zona**: pide confirmación en un diálogo. | `DET-04` `DET-05` `HW-13` |
| 3 | **Propiedades de la zona** | Define nombre, tipo, reglas activas y horario de la zona. | - **Interruptores de regla**: activan o desactivan la regla en la zona.<br>- **Tipo de zona**: monitoreo, restringida, exclusión de equipo, límite operacional. | `DET-04` `DET-06` `DET-10` |
| 4 | **Versionado y publicación** | Cada cambio crea una versión. El punto aplica solo la versión publicada. | - **Guardar borrador**: guarda sin aplicar.<br>- **Publicar en el punto**: abre un diálogo con resumen de cambios y motivo. Envía la versión al borde.<br>- **Ver historial**: lista versiones. Permite volver a una versión anterior. | `ARQ-14` `IA-11` `SEG-04` |
| 5 | **Reglas de eventos** | Tabla de tipos de evento con severidad, regla, confianza mínima y estado. La lista de críticos es una propuesta hasta el acuerdo de H0. | - **Clic en una fila**: edita la regla (solo admin).<br>- **Agregar tipo de evento**: crea un caso de uso nuevo en estado borrador. | `DET-09` `DET-10` `DET-15` `TBD-02` `TBD-03` |

Estados y reglas:

- **Cambio sin publicar.** La zona muestra "Borrador" y el punto sigue con la versión publicada.
- **Publicación fallida.** Si el punto no tiene enlace, la versión queda "Pendiente de envío" y se aplica al volver el enlace.

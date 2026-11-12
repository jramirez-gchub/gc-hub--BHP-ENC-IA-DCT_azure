# 08. Estado del arte por pantalla (Fases 2 y 3)

> Confidencial. Uso interno bajo el NDA con GC-HUB SpA.

Este archivo registra los patrones de diseño que se revisaron antes de diseñar P3, P6, P7, P8 y P9.

Alcance y límites:

- La búsqueda usó solo consultas genéricas. No se envió información del proyecto ni del cliente.
- Las fuentes son resúmenes de búsqueda. No se abrieron las páginas. Trata cada patrón como una referencia, no como una especificación.
- La columna "Aplicación" dice cómo se usa el patrón en la pantalla.

---

## P3 · Vista espacial

| Patrón | Fuente | Aplicación |
| --- | --- | --- |
| Botón de capas en la barra del mapa para activar tipos de objeto | Genetec Security Center · <https://techdocs.genetec.com/r/en-US/Security-Center-User-Guide-5.11/Basic-map-commands> | Grupo de capas sobre el plano: Zonas, Cobertura, Eventos, Mapa de calor, Equipos |
| Conos de campo visual por cámara, con ancho y alcance configurados | Milestone Smart Map · <https://doc.milestonesys.com/latest/en-US/standard_features/sf_mobile/mobc_smarmapinxpmobcusage.htm> | Capa Cobertura: un sector por cámara PTZ con `panDeg`, `fovDeg` y `rangeM` |
| Alarma nueva como anillo que pulsa sobre el origen | Milestone · <https://doc.milestonesys.com/2025R1/en-US/feature_flags/ff_map/sc_viewmapsmaplookalarms.htm> | El evento seleccionado tiene un anillo. Sin animación si el usuario pide menos movimiento |
| Barra de tiempo inferior con histograma de eventos | kepler.gl · <https://docs.kepler.gl/docs/user-guides/h-playback> | Línea de tiempo con barras por hora y el control encima |
| Ventana "incremental": inicio fijo y fin que avanza | Foursquare Studio · <https://docs.foursquare.com/studio/docs/maps-time-playback> | La línea de tiempo muestra los eventos acumulados hasta la hora elegida |
| Zonas con forma y tipo distintos, no solo radios | Matrix IntelliZone · <https://matrixteam.com/?p=1550> | Polígonos con color y trazo por tipo: monitoreo (línea), restringida (guiones), exclusión (trama) |
| Marcadores con forma y color, o una letra dentro | City of Austin · <https://medium.com/civiqueso/creating-a-visually-accessible-map-c8831f952525> | Crítico: rombo. No crítico: círculo. Pendiente: relleno. Decidido: borde |
| Leyenda junto al mapa con texto, foco visible y contraste 3:1 | Guía de accesibilidad de mapas · <https://mgifford.github.io/ACCESSIBILITY.md/examples/MAPS_ACCESSIBILITY_BEST_PRACTICES.html> | Leyenda fija bajo el plano. Cada marcador es un botón con `aria-label` |

Riesgos que el diseño evita:

- Una ventana de tiempo móvil hace desaparecer eventos entre cuadros. Se usa la ventana incremental.
- El color solo no distingue severidad ni selección. Se usa forma más color.
- Todas las capas activas a la vez saturan el plano. El mapa de calor y los equipos empiezan apagados.

Sin fuente: selección enlazada entre lista y plano, y estados vacíos. Son decisión propia del diseño.

---

## P6 · Analítica de cumplimiento EPP y conductas

| Patrón | Fuente | Aplicación |
| --- | --- | --- |
| Indicadores cortados por turno, sitio y tipo de peligro, nunca por persona | Reseña de Intenseye (fuente secundaria) · <https://www.voxelai.com/industry-insights/intenseye-review> | Todos los agregados son por zona, turno, hora y condición (PR-1, PR-6) |
| Escala secuencial de un solo tono para una tasa sin signo | Datawrapper · <https://www.datawrapper.de/blog/which-color-scale-to-use-in-data-vis> | Mapa de calor con `--heat-low` a `--heat-high` en 6 pasos según `bins` |
| Revisión para daltonismo y una segunda señal además del color | Datylon · <https://www.datylon.com/blog/data-visualization-for-colorblind-readers> | El valor aparece en la celda al pasar el cursor y en una tabla equivalente |
| Sparkline junto al valor y un indicador de estado en la fila | Stephen Few, vía VizWiz · <https://www.vizwiz.com/2013/12/sparklineindicators.html> | Tabla por zona con cumplimiento, tendencia y conteos |
| La meta como marca de referencia explícita | Stephen Few, bullet graph · <https://www.perceptualedge.com/blog/?p=217> | Línea punteada "ref. 95 %" en el gráfico diario |
| Mostrar n junto a cada porcentaje y marcar denominadores chicos | Guía NCI · <https://healthcaredelivery.cancer.gov/poc/POC_Small-Denominator-Guidlines_2022-08-22.pdf> | Celdas con menos de 20 observaciones: trama y sin porcentaje. La tabla muestra las observaciones |
| Comparar unidades con límites según el tamaño de muestra, no por ranking crudo | Funnel plot · <https://npcqic.org/s/What-does-a-funnel-plot-show-v4.pdf> | La tabla ordena por cumplimiento, pero muestra las observaciones y no usa posiciones (1.º, 2.º) |

Riesgos que el diseño evita:

- Rojo y verde como única señal.
- Porcentajes sobre muestras muy chicas.
- Ranking por tasa cruda. Con pocos datos también hay riesgo de identificar personas.

Sin fuente: marcas de cambio de turno, tasa de descarte por condición y trama para celdas con poca muestra. Son decisión propia del diseño.

---

## P7 · Desempeño del servicio (KPI contractuales)

| Patrón | Fuente | Aplicación |
| --- | --- | --- |
| Estado con ícono, texto y color, nunca solo color (WCAG 1.4.1) | W3C · <https://www.w3.org/WAI/WCAG21/Understanding/use-of-color> | Columna Estado con ícono y texto: Cumple, En riesgo, No cumple, Meta por definir |
| Bullet graph en vez de medidor. Si el eje no parte en cero, usar un punto y no una barra | Stephen Few · <https://www.telerik.com/docs/default-source/blogs-docs/bullet_graph_design_spec-pdf> | Disponibilidad por punto: eje de 90 a 100 %, un punto por valor y una marca de meta |
| Valor, meta y margen restante en cada fila | Datadog SLO · <https://docs.datadoghq.com/dashboards/widgets/slo/> | Tabla de KPI con valor, meta y diferencia contra la meta |
| El estado se calcula sobre la ventana del contrato, no sobre el rango del gráfico | Grafana SLO · <https://grafana.com/docs/plugins/grafana-slo-app/latest/dashboard/> | El estado usa el mes elegido. Los filtros globales de período no aplican en P7 |
| Dos niveles: vista de todos los KPI y detalle por KPI | Nobl9 · <https://docs.nobl9.com/dashboards/> | "Ver" abre un panel lateral con fórmula, fuente y evidencia del KPI |
| Sparkline en la celda para la tendencia de 6 meses, con valores exactos al pasar el cursor | Power BI · <https://learn.microsoft.com/power-bi/create-reports/power-bi-sparklines-tables> | Columna Tendencia con sparkline y `title` con los valores |
| Histograma con un borde exacto en 2 min, y mediana y p95 calculados desde los registros | Mercari Engineering · <https://medium.com/mercari-engineering/have-you-been-using-histogram-metrics-correctly-730c9547a7a9> | Histograma con la línea de 120 s entre dos barras. Mediana y p95 vienen del servidor |
| Precisión y detección siempre con el tamaño de la muestra | Evaluación de modelos · <https://arxiv.org/abs/2401.14893> | Tabla de campañas con muestra, precisión y detección. Sin muestra: "—" |

Riesgos que el diseño evita:

- Estado solo con color y medidores que ocultan la meta.
- Barras con eje cortado que exageran diferencias cerca de 95 a 97 %.
- Percentiles calculados desde las barras del histograma.

Sin fuente: estado "Meta por definir" neutro y cierre de mes con versión. Son decisión propia del diseño.

---

## P8 · Reportes

| Patrón | Fuente | Aplicación |
| --- | --- | --- |
| Estado con ícono, forma, color y texto | Carbon Design System · <https://www.carbondesignsystem.com/patterns/status-indicator-pattern> | Insignias "A tiempo", "Atrasado", "Pendiente", "Por definir" con ícono y texto |
| Historial de ejecuciones con filtro por estado | Looker Schedule History · <https://docs.cloud.google.com/looker/docs/admin-panel-alerts-and-schedules-schedule-history> | Lista de reportes con filtro por estado de entrega |
| "Atrasado" como estado derivado de la hora esperada y la hora real | Looker (misma fuente) | La lista muestra `dueAt` y `generatedAt`. KPI-05 cuenta solo los reportes a tiempo |
| "Enviado" no es "recibido" | Looker · <https://docs.cloud.google.com/looker/docs/delivering-looks-explores> | La entrega se informa por perfil de destinatario, no como un solo "enviado" |
| Formulario de programación con hora y zona horaria explícita | Power BI · <https://learn.microsoft.com/power-bi/collaborate-share/end-user-subscribe> | Panel Programación: hora, zona horaria, idioma y destinatarios |
| Zona horaria de la programación separada de la del contenido | Grafana · <https://grafana.com/docs/grafana/latest/enterprise/reporting> | El panel muestra "America/Santiago" junto a la hora |
| Destinatarios desde datos, no nombres escritos a mano | Power BI · <https://learn.microsoft.com/power-bi/collaborate-share/dynamic-subscriptions> | Destinatarios por perfil (lista cerrada). Nunca nombres de personas (PR-1) |
| Dos acciones separadas: completar y distribuir | Procore · <https://support.procore.com/products/online/user-guide/project-level/daily-log/tutorials/mark-a-daily-log-as-complete> | "Guardar programación" y "Generar ahora" son botones distintos. "Publicar copia en SharePoint" es un interruptor |

Riesgos que el diseño evita:

- Insignias de estado solo con color.
- Contar "generado" como "entregado" en el KPI de 95 %.
- Zonas horarias ambiguas.

Sin fuente: lista con vista previa lateral, auditoría de descargas, estado "por definir" de una pestaña y avance de "generar ahora". Son decisión propia del diseño.

---

## P9 · Configuración

| Patrón | Fuente | Aplicación |
| --- | --- | --- |
| Dibujar sobre la imagen de la cámara: clic agrega un punto y clic en el primero cierra | Frigate NVR · <https://docs.frigate.video/configuration/zones> | Editor de polígonos: clic agrega un vértice. Doble clic o clic en el primer vértice cierra |
| Coordenadas normalizadas | Frigate NVR · <https://docs.frigate.video/configuration/masks> | El contrato guarda metros desde el punto. El editor convierte a la vista |
| Arrastrar un vértice, clic en un borde para insertar y Supr para borrar | CVAT · <https://docs.cvat.ai/docs/annotation/manual-annotation/shapes/annotation-with-polygons/edit-polygon/> | Vértices con asas grandes, punto medio para insertar y tecla Supr |
| Teclado: Enter termina, Esc cancela | CVAT · <https://docs.cvat.ai/docs/manual/advanced/shortcuts> | Enter cierra el polígono. Esc cancela el dibujo. Flechas mueven el vértice |
| Áreas con tipo y límite de vértices | Axis Object Analytics · <https://help.axis.com/axis-object-analytics> | Tipo de zona en una lista. Máximo 12 vértices por zona |
| Revisar antes de aplicar, con una lista de cambios pendientes | LaunchDarkly · <https://launchdarkly.com/docs/home/releases/approvals> | Diálogo "Publicar en el punto" con resumen de cambios y motivo obligatorio |
| Historial por versión con comparar y restaurar | GitHub rulesets · <https://github.blog/changelog/2023-10-12-repository-rules-public-beta-history-import-export/> | Historial de versiones con "Volver a esta versión" |
| Instantánea al publicar | Contentful · <https://contentful.com/help/versions> | Cada publicación crea una versión inmutable |
| Filtros de auditoría por fecha, campo y resultado | Okta · <https://help.okta.com/en-us/Content/Topics/Reports/syslog-filters.htm> | Pestaña Auditoría con filtros por acción, usuario y resultado |
| Exportar el conjunto filtrado | GitHub audit log · <https://docs.github.com/en/enterprise-cloud@latest/admin/monitoring-activity-in-your-enterprise/reviewing-audit-logs-for-your-enterprise/exporting-audit-log-activity-for-your-enterprise> | "Exportar CSV" descarga las filas filtradas con las mismas columnas |

Riesgos que el diseño evita:

- "Guardado", "publicado" y "entregado al punto" son estados distintos y se muestran por separado.
- La exportación tiene las mismas columnas que la tabla.

Sin fuente: color y trama por tipo de zona, tamaño de las asas y estado "pendiente de envío". Son decisión propia del diseño.

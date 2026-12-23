# 06. Decisiones abiertas que cambian el diseño

> Confidencial. Uso interno bajo el NDA con GC-HUB SpA.

Estos puntos vienen de `docs/requerimientos/ola1/10_por_definir_y_diferencias.md`. El diseño usa la opción por defecto. Si la decisión cambia, ajusta las pantallas y los archivos indicados.

| ID | Tema | Opción por defecto en este diseño | Si la decisión cambia | Pantallas | Archivos afectados |
| --- | --- | --- | --- | --- | --- |
| DIF-02 | Video continuo o solo eventos | Snapshots cada 30 s. Video en vivo bajo demanda, máximo 5 min por sesión. | Con video continuo, la cuadrícula muestra vivo por defecto y P4 muestra el consumo del enlace. | P4, P5, P8 | `points.detail.*.json` (`live`) |
| TBD-02 | Lista de eventos críticos | 6 tipos: 5 críticos y 1 no crítico, según los videos sintéticos. | Cambia `event-rules` y los filtros de P2. Las pantallas no cambian. | P1, P2, P9 | `event-rules.json`, `event-types.json` |
| TBD-03 | Conductas inseguras y persona-equipo | Distancia de 12 m con equipo en movimiento. Celular en zona prohibida. | Cambia `params` de la regla y el texto de IND-06 e IND-07. | P3, P6, P9 | `event-rules.json` |
| TBD-04 | Anonimización del video en vivo | El video en vivo también se anonimiza. | Si BHP permite video sin anonimizar, agrega un permiso nuevo y un registro reforzado. | P5 | `05_roles_permisos.md` |
| TBD-05 | Autonomía de energía | Banco de 5 280 Wh y consumo de 149 W. La autonomía se calcula con estos valores. | Cambia `batteryWh` y `loadW`. | P4, P5 | `points.*.json` (`energy`) |
| TBD-10 | Medición de la latencia | Hora de captura en el borde y hora de publicación en la plataforma, con reloj sincronizado (NTP). Un evento en cola local cuenta con su hora real. | Cambia la fórmula de KPI-15 y el histograma de P7. | P1, P2, P7 | `kpis.*.json` (`latency`) |
| TBD-14 | Time-lapse | Pestaña visible con estado "Por definir". | Agrega frecuencia de captura y el reproductor de video. | P8 | `reports.list.json` |
| TBD-15 | Idioma | Interfaz en ES y EN. Reportes en ES, con EN a pedido. | Agrega el idioma por reporte en la programación. | Todas, P8 | `report-schedules.json` |
| TBD-17 | Validación de la IA | Campañas con muestra etiquetada. La precisión operativa (revisión humana) es solo una señal. | Cambia la tabla de campañas de P7. | P7 | `kpis.*.json` (`campaigns`) |
| TBD-18 | Valores de SLA | Propuesta: respuesta 60 min, resolución 8 h. | Cambia `sla` de los incidentes y KPI-07. | P4, P7 | `incidents.json` |
| TBD-01 | EPP pequeño | Fuera del primer alcance. KPI-14 muestra "Meta por definir". | Agrega tipos en P9 y filas en P6 y P7. | P6, P7, P9 | `event-rules.json`, `kpis.*.json` |
| VIS-06 | Power BI o web para la analítica | P6 y P7 en la web. El botón "Abrir en Power BI" enlaza al informe equivalente. | Si BHP exige Power BI, P6 y P7 se construyen en Power BI y la web los incrusta. Registra un ADR. | P6, P7 | `docs/adr/` |

# 07. Indicadores (KPI) y criterios de aceptación

> Confidencial. Uso interno bajo el NDA con GC-HUB SpA.

Este archivo cubre dos grupos:

- **KPI**: indicadores con los que BHP mide la Ola 1.
- **ACE**: criterios de aceptación de entregables y pruebas.

## 1. Reglas generales

- Los KPI de desempeño (§3) rigen desde el inicio de la operación piloto (SoW p.42, §13.2).
- BHP, o quien BHP designe, evalúa el desempeño. GC-HUB no evalúa su propio desempeño (SoW p.6, §6.3).
- GC-HUB entrega toda la información, la evidencia y los accesos para la evaluación (SoW p.6, §6.3).
- BHP evalúa los KPI junto con la evidencia de uso efectivo y valor (SoW p.42, §13).

## 2. Indicadores de negocio

| ID | Indicador | Fórmula | Meta | Frecuencia | Fuente | Estado |
|---|---|---|---|---|---|---|
| KPI-01 | Cumplimiento de entregables | Entregables aceptados / comprometidos × 100 | 100 % en plazo | Por fase y mensual | SoW p.42, §13.1 | Definido |
| KPI-02 | Cumplimiento de hitos de fase (SAT, UAT, FWP, Exit Plan) | Hitos cumplidos en fecha / planificados × 100 | 100 % | Por hito y mensual | SoW p.42, §13.1 | Definido |
| KPI-03 | Cumplimiento de controles de monitoreo visual (privacidad, anonimización, uso no disciplinario, RRLL/HSS) | Controles conformes / requeridos × 100 | 100 % | Mensual y por auditoría | SoW p.42, §13.1 | Definido |
| KPI-04 | Cobertura de puntos de monitoreo | Puntos operativos / comprometidos × 100 | 100 % | Por fase | SoW p.42, §13.1 | Definido |
| KPI-05 | Reportes en plazo (diarios, semanales, mensuales y videos) | Reportes en plazo / comprometidos × 100 | ≥ 95 % | Semanal y mensual | SoW p.42, §13.1 | Definido |
| KPI-06 | Recuperación ante incidentes | Tiempo real vs. RTO; datos perdidos vs. RPO | RTO 48 h; RPO 24 h | Por incidente | SoW p.29, §9.4; p.42 | Definido |
| KPI-07 | Cumplimiento de SLA de soporte | Incidentes resueltos en SLA / total × 100 | ≥ 95 % | Mensual | SoW p.42, §13.1 | Definido |

## 3. Indicadores de desempeño de la solución

| ID | Indicador | Fórmula | Meta | Frecuencia | Fuente | Estado |
|---|---|---|---|---|---|---|
| KPI-10 | Disponibilidad de plataforma (plataforma, dashboards y servicios, sin mantenciones planificadas) | Tiempo disponible / comprometido × 100 | ≥ 95 % | Mensual | SoW p.42, §13.2 | Definido |
| KPI-11 | Disponibilidad de puntos de captura | Horas operativas / comprometidas × 100, por punto | ≥ 95 % por punto; ≥ 97 % agregado | Mensual | SoW p.43, §13.2 | Definido |
| KPI-12 | Precisión de alertas | Alertas correctas / alertas emitidas × 100 | 90 % (preliminar, piso) | Por campaña de validación | SoW p.43, §13.2 | Por definir (TBD-17) |
| KPI-13 | Detección de cascos y chalecos | Incumplimientos detectados / incumplimientos reales × 100 | 85 % (± 3 %) (preliminar, piso) | Por campaña de validación | SoW p.43, §13.2 | Por definir (TBD-17) |
| KPI-14 | Detección de otros elementos pequeños de EPP | Por definir | Por definir | Por campaña de validación | SoW p.43, §13.2 | Por definir (TBD-01) |
| KPI-15 | Latencia de hallazgos críticos | Eventos publicados en plazo / total de eventos × 100 | ≥ 95 % en 0 a 2 min desde la captura | Mensual | SoW p.43, §13.2 | Por definir (TBD-10) |
| KPI-16 | Dashboards | Disponibilidad y tasa de refresco | ≥ 95 % disponible; refresco 30 min | Mensual | SoW p.43, §13.2 | Definido |
| KPI-17 | Calidad y completitud de evidencia | Evidencias válidas y trazables / generadas × 100 | ≥ 95 % | Mensual | SoW p.43, §13.2 | Definido |

Notas:

- BHP mide KPI-12 y KPI-13 con una muestra etiquetada (SoW p.43). El SoW no define el tamaño de la muestra ni quién etiqueta (TBD-17).
- Los umbrales de 90 % y 85 % son el piso. La confiabilidad acordada después del ajuste fino no puede ser menor (SoW p.15; p.43).
- La telemetría de la solución es la fuente de dato de KPI-15. El sistema debe registrar la hora de captura y la hora de publicación de cada evento.

## 4. Criterios de aceptación (ACE)

| ID | Criterio | Origen | Fuente | Estado |
|---|---|---|---|---|
| ACE-01 | BHP acepta cada entregable con criterios objetivos, trazables y acordados antes. La aceptación considera utilidad práctica, no solo la entrega del documento. | SoW | p.23, §7.7 | Definido |
| ACE-02 | Cada entregable tiene trazabilidad a los requerimientos funcionales, técnicos, HSS, privacidad, ciberseguridad y datos. | SoW | p.23, §7.7 | Definido |
| ACE-03 | Cada entregable tiene evidencia de pruebas, revisión o demostración, y un registro de observaciones y aprobación formal. | SoW | p.23–24, §7.7 | Definido |
| ACE-04 | La aceptación de Visión Inteligente incluye evidencia de funcionamiento de cámaras y validación de visualización, disponibilidad, cobertura, calidad de imagen, trazabilidad y almacenamiento. | SoW | p.24, §7.7 | Definido |
| ACE-05 | La aceptación incluye validación de dashboard, cuadrícula cloud, reportes, videos, alertas y evidencia georreferenciada. | SoW | p.24, §7.7 | Definido |
| ACE-06 | La aceptación incluye cumplimiento de privacidad, anonimización, uso no disciplinario y restricciones laborales. | SoW | p.24, §7.7 | Definido |
| ACE-07 | La aceptación incluye evidencia de que la solución no interfiere con construcción, operación, HSS o logística. | SoW | p.24, §7.7 | Definido |
| ACE-08 | El contratista ejecuta la SAT bajo supervisión de GC-HUB. La SAT valida instalación, configuración, integración, conectividad, visualización, analítica, reportes, alertas, almacenamiento, seguridad y trazabilidad. | SoW | p.15–16, §7.5.2 | Definido |
| ACE-09 | La UAT se ejecuta con usuarios de BHP. La UAT valida usabilidad, utilidad y adopción en condiciones reales. | SoW | p.16, §7.5.2 | Definido |
| ACE-10 | La aceptación de cada punto queda en un acta. | KOM | L.14 | Definido |
| ACE-11 | GC-HUB mantiene una matriz de cumplimiento de requerimientos de la Ola 1, con trazabilidad entre requerimientos funcionales y no funcionales. | SoW | p.22, §7.5.5 | Definido |

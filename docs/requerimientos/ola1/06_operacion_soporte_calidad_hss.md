# 06. Operación, soporte, calidad y HSS

> Confidencial. Uso interno bajo el NDA con GC-HUB SpA.

Este archivo cubre tres grupos:

- **OPS**: operación, soporte, mantenimiento y equipo.
- **CAL**: gestión de calidad.
- **HSS**: seguridad del trabajo de GC-HUB en terreno.

---

## 1. Operación y soporte (OPS)

| ID | Requerimiento | Origen | Fuente | Estado |
|---|---|---|---|---|
| OPS-01 | GC-HUB opera los puntos de monitoreo en los frentes habilitados. | SoW | p.16, §7.5.2 | Definido |
| OPS-02 | GC-HUB monitorea la disponibilidad, la estabilidad, la precisión de detección y la calidad de imagen de cada punto. | SoW | p.16, §7.5.2 | Definido |
| OPS-03 | GC-HUB monitorea de forma proactiva la salud de cámaras, enlaces, plataforma, dashboards, analítica y almacenamiento. | SoW | p.29, §9.4; p.30, §9.5 | Definido |
| OPS-04 | GC-HUB define SLA por componente, con tiempos de respuesta y de resolución. | SoW | p.29, §9.4 | Por definir (TBD-18) |
| OPS-05 | GC-HUB tiene un modelo de soporte con flujo de escalamiento, responsables y tiempos. BHP valida el modelo en H0. | SoW | p.12, §7.5.1; p.30, §9.5 | Definido |
| OPS-06 | GC-HUB da soporte lógico: fallas de plataforma, modelos de IA, analítica, integraciones, dashboards y configuraciones. | SoW | p.30, §9.5 | Definido |
| OPS-07 | GC-HUB hace mantenimiento correctivo en sitio de las fallas de hardware. | SoW | p.30, §9.5 | Definido |
| OPS-08 | GC-HUB entrega un plan de mantenimiento preventivo antes de la operación piloto. El plan define frecuencia por componente, tareas, calendario y criterios de verificación. BHP aprueba el plan. | SoW | p.15, §7.5.2; p.30, §9.5 | Definido |
| OPS-09 | GC-HUB ejecuta el mantenimiento preventivo: inspección, limpieza, calibración, ajuste y reemplazo planificado. GC-HUB registra la evidencia por componente. | SoW | p.16, §7.5.2 | Definido |
| OPS-10 | Cuando BHP pide una reubicación, GC-HUB supervisa al contratista, recalibra las cámaras y revalida cobertura, campo visual y desempeño. | SoW | p.30, §9.5 | Definido |
| OPS-11 | GC-HUB gestiona incidentes, brechas, restricciones y acciones correctivas. GC-HUB los registra. | SoW | p.16, §7.5.2 | Definido |
| OPS-12 | GC-HUB hace ajustes menores de configuración y de reglas para estabilizar la operación. | SoW | p.16, §7.5.2 | Definido |
| OPS-13 | GC-HUB comunica las ventanas de mantención y las indisponibilidades programadas. | SoW | p.30, §9.4 | Definido |
| OPS-14 | GC-HUB reporta disponibilidad, incidentes, tiempos de respuesta, causas raíz y acciones correctivas. | SoW | p.30, §9.4 | Definido |
| OPS-15 | GC-HUB documenta procesos actuales y procesos objetivo: SIPOC, flujogramas, matrices RACI, procedimientos y reglas de uso. | SoW | p.12, §7.5.1; p.30–31, §9.5.1 | Definido |
| OPS-16 | GC-HUB entrega manuales de usuario, guías rápidas y protocolos de soporte. | SoW | p.30, §9.5 | Definido |
| OPS-17 | GC-HUB capacita a los usuarios clave de BHP y EPCM y transfiere el conocimiento. | SoW | p.4, §6.1; p.23, §7.6; p.30 | Definido |
| OPS-18 | GC-HUB captura aprendizajes y recomienda mejoras de reglas y modelos. | SoW | p.16, §7.5.2 | Definido |
| OPS-19 | El equipo de terreno trabaja en turno 4x3 durante la instalación y 5x2 durante la operación. | SoW | p.36; p.38, §11.1 | Definido |
| OPS-20 | El equipo mínimo es de 9 FTE: Project Manager, Líder Técnico, Arquitecto de Solución, Desarrollador Fullstack, Especialista IA y Power BI, Supervisor de Terreno, Especialista HSS y 2 Técnicos de Terreno. | SoW+KOM | p.38, §11; KOM L.11 | Definido |
| OPS-21 | Los roles de diseño tienen acreditación para visitas a faena. | SoW | p.38, §11 | Definido |
| OPS-22 | GC-HUB coordina con BHP, EPCM y contratistas para no interferir con construcción, tránsito o seguridad. | SoW | p.25, §8.3; p.30, §9.5 | Definido |
| OPS-23 | GC-HUB mantiene un plan de continuidad del servicio: soporte, recuperación, respaldo y escalamiento. | SoW | p.23, §7.6 | Definido |
| OPS-24 | GC-HUB mantiene el Exit Plan de la Ola 1. La transición dura 90 días como máximo, sin bajar el nivel de servicio. | SoW | p.32, §9.9 | Definido |
| OPS-25 | Las rutinas de coordinación siguen el estándar CPMF de BHP: reunión de inicio, riesgo y pre-movilización, Good-to-Go y reunión de desempeño mensual. | SoW+KOM | p.25–26, §8.4; KOM L.13 | Definido |

---

## 2. Calidad (CAL)

| ID | Requerimiento | Origen | Fuente | Estado |
|---|---|---|---|---|
| CAL-01 | GC-HUB implementa un sistema de calidad alineado con ISO 9001 y con el estándar MAM-PRJ00-TD-GDL-00024. | SoW | p.34, §9.12 | Definido |
| CAL-02 | GC-HUB entrega el Plan de Calidad antes de los trabajos de campo de LNTP 1. BHP aprueba el plan. | SoW | p.13, §7.5.1; p.34, §9.12.1 | Definido |
| CAL-03 | GC-HUB entrega el PIE de la instalación de LNTP 1, con puntos de verificación (witness) y puntos de espera (hold) acordados con BHP. | SoW | p.13, §7.5.1; p.17 | Definido |
| CAL-04 | GC-HUB aplica el PIE en la instalación, el comisionamiento y la configuración. GC-HUB registra la evidencia. | SoW | p.17, §7.5.2; p.34, §9.12.2 | Definido |
| CAL-05 | GC-HUB mantiene un sistema y un LOG de no conformidades, con causa raíz y acción correctiva. | SoW | p.13; p.34, §9.12.3 | Definido |
| CAL-06 | GC-HUB paga el re-trabajo atribuible a sus equipos, procedimientos o supervisión. | SoW | p.17; p.34, §9.12.3 | Definido |
| CAL-07 | GC-HUB ejecuta una auditoría de calidad de la instalación y puesta en marcha de la Ola 1 (referencia: 25 % del avance). | SoW | p.17; p.23, §7.6; p.34, §9.12.4 | Definido |
| CAL-08 | GC-HUB entrega el reporte de calidad de la instalación y puesta en marcha de la Ola 1. | SoW | p.17, §7.5.2 | Definido |
| CAL-09 | El Jefe de Calidad reporta al Project Manager. No reporta a la línea técnica. | KOM | L.12 | Definido |
| CAL-10 | GC-HUB verifica y certifica cada instalación contra protocolo. Propuesta: 75 protocolos de comisionamiento en el alcance base y 40 por cada punto activado. | KOM | L.14 | Definido |

---

## 3. HSS del trabajo en terreno (HSS)

| ID | Requerimiento | Origen | Fuente | Estado |
|---|---|---|---|---|
| HSS-01 | GC-HUB entrega los procedimientos de seguridad antes de iniciar trabajos en faena. | SoW | p.33, §9.10 | Definido |
| HSS-02 | GC-HUB gestiona permisos de trabajo, análisis de riesgos, inducciones y acreditaciones. Un retraso en la acreditación no justifica un retraso del servicio. | SoW | p.33, §9.10; p.41, §12.2.7 | Definido |
| HSS-03 | El personal de GC-HUB en terreno trabaja bajo supervisión directa de personal BHP. | SoW | p.33, §9.10 | Definido |
| HSS-04 | GC-HUB controla los riesgos de fatalidad del servicio: izaje, caída de altura, ruta, energía eléctrica, equipo móvil, caída de objetos, drones, riesgo psicosocial y volcamiento. | SoW+KOM | p.43, §15.1; KOM L.15 | Definido |
| HSS-05 | GC-HUB reporta incidentes, casi incidentes y condiciones inseguras. | SoW | p.33, §9.10 | Definido |
| HSS-06 | El personal de GC-HUB usa EPP completo según estándar BHP. | SoW | p.41, §12.2.4 | Definido |
| HSS-07 | GC-HUB tiene un Especialista HSS dedicado y usa procedimientos de trabajo seguro y MIPER. | KOM | L.15 | Definido |

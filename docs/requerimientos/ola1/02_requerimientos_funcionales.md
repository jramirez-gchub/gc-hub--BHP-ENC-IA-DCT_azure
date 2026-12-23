# 02. Requerimientos funcionales

> Confidencial. Uso interno bajo el NDA con GC-HUB SpA.

Este archivo cubre tres grupos:

- **DET**: qué debe detectar la IA.
- **PUB**: cómo se publican los hallazgos y las alertas.
- **VIS**: qué muestra la Torre de Control y qué reportes genera.

---

## 1. Detección (DET)

| ID | Requerimiento | Origen | Fuente | Estado |
|---|---|---|---|---|
| DET-01 | La IA detecta el uso y el no uso de EPP. | SoW | p.4, §6.2.1; p.36 | Definido |
| DET-02 | La IA detecta casco y chaleco reflectante. Estos dos elementos tienen meta de detección (ver KPI-05). | SoW | p.43, §13.2 | Definido |
| DET-03 | La IA detecta "otros elementos pequeños" de EPP. BHP y GC-HUB definen la lista y la meta. | SoW | p.43, §13.2 | Por definir (TBD-01) |
| DET-04 | El usuario define polígonos para delimitar zonas de monitoreo, áreas críticas, zonas restringidas y límites operacionales. | SoW | p.4, §6.2.1 | Definido |
| DET-05 | El usuario configura polígonos y geocercas por software. No se necesita intervención en terreno. | KOM | L.25 | Definido |
| DET-06 | El sistema genera una alerta cuando una persona o un vehículo transgrede un límite. | SoW | p.4, §6.2.1 | Definido |
| DET-07 | El sistema identifica la interacción de personas y vehículos en zonas críticas. | SoW | p.4, §6.2.1 | Por definir (TBD-03) |
| DET-08 | La IA detecta conductas inseguras visibles. Ejemplos del SoW: uso de celular en zonas no permitidas, exposición a condiciones de riesgo y vandalismo. | SoW | p.4, §6.2.1 | Por definir (TBD-03) |
| DET-09 | El sistema permite agregar nuevos casos de uso de forma progresiva, según las prioridades de BHP. | SoW | p.4–5, §6.2.1 | Definido |
| DET-10 | El sistema clasifica cada hallazgo como crítico o no crítico. BHP y GC-HUB acuerdan la lista de eventos críticos en H0. | SoW | p.5, §6.2.1 | Por definir (TBD-02) |
| DET-11 | La analítica es no nominativa. El sistema no identifica a la persona. | SoW | p.3, §5.2; p.5 | Definido |
| DET-12 | El sistema opera de día y de noche cuando el frente trabaja de noche. GC-HUB declara la luz mínima, el desempeño nocturno y la necesidad de iluminación adicional. | SoW | p.35–36, §9.13 | Por definir (TBD-07) |
| DET-13 | La inferencia IA se ejecuta en el borde. La detección no depende del enlace. | KOM | L.26 | Definido |
| DET-14 | El sistema genera alertas preventivas y análisis de tendencias HSS por zona, turno y actividad. | SoW | p.3, §5.2 | Definido |
| DET-15 | GC-HUB propone el set de eventos, las reglas de detección, la precisión esperada, las limitaciones y las condiciones de funcionamiento. | SoW | p.36, §9.13 | Por definir (TBD-02) |
| DET-16 | La detección funciona en las condiciones de faena: polvo, sol fuerte, sombras duras, contraluz y viento. | SoW | p.34–35, §9.13 | Definido |

Notas:

- La resolución a distancia limita la detección de casco. Con un campo visual de 60° y 1280 px, un casco a 100 m mide unos 3 px (ver `Ola1_Videos_Sinteticos/README.md`, §2.4). Valide la cobertura real en H0 (TBD-06).
- Los elementos pequeños (lentes, protección auditiva, guantes) no se ven bien a más de 15–20 m.

---

## 2. Publicación de hallazgos y alertas (PUB)

| ID | Requerimiento | Origen | Fuente | Estado |
|---|---|---|---|---|
| PUB-01 | El sistema publica en la plataforma al menos el 95 % de los hallazgos críticos en 0 a 2 minutos desde la captura. | SoW | p.3, §5.2; p.5, §6.2.1; p.16; p.43 | Definido |
| PUB-02 | El sistema publica los hallazgos críticos de forma automática. No depende de una persona que mire las cámaras. | SoW | p.5, §6.2.1 | Definido |
| PUB-03 | El reporte diario incluye los hallazgos no críticos. | SoW | p.5, §6.2.1 | Definido |
| PUB-04 | Cada hallazgo tiene evidencia visual asociada (imagen o clip). La evidencia es georreferenciada y trazable. | SoW | p.4, §6.1; p.16, §7.5.2 | Definido |
| PUB-05 | Cada hallazgo tiene metadatos: tipo de evento, zona, fecha y hora, condición observada, alerta y variables operacionales. | SoW | p.5, §6.2.3 | Definido |
| PUB-06 | GC-HUB explica cómo asegura el plazo de publicación, con sus restricciones e impacto en la infraestructura. | SoW | p.36, §9.13 | Por definir (TBD-10) |
| PUB-07 | En régimen normal, el enlace transmite eventos, metadatos y evidencia configurada. El video se transmite bajo demanda. | KOM | L.26 | Diferencia (DIF-02) |
| PUB-08 | La alerta es un insumo para la decisión humana. La IA no toma decisiones HSS ni disciplinarias. | SoW | p.25, §8.3; p.30, §9.4 | Definido |
| PUB-09 | El sistema registra la trazabilidad de cada alerta: dato fuente, procesamiento, resultado, alerta y acciones derivadas. | SoW | p.33, §9.11 | Definido |

---

## 3. Torre de Control, visualización y reportes (VIS)

| ID | Requerimiento | Origen | Fuente | Estado |
|---|---|---|---|---|
| VIS-01 | La Torre de Control integra de forma nativa los resultados de la Ola 1 con las otras Olas. Evite silos de información. | SoW | p.5, §6.2.3; p.22, §7.5.5 | Definido |
| VIS-02 | La plataforma muestra una cuadrícula configurable de cámaras en la nube. | SoW | p.5, §6.2.3; p.16 | Diferencia (DIF-02) |
| VIS-03 | La plataforma transmite y muestra imágenes y video de las cámaras de los frentes. | SoW | p.4, §5.2 | Diferencia (DIF-02) |
| VIS-04 | El usuario autorizado controla la cámara superior a distancia (PTZ y zoom) para inspección visual bajo demanda. | SoW | p.35, §9.13 | Definido |
| VIS-05 | La plataforma muestra eventos, evidencia y reportes de condiciones HSS. | SoW | p.4, §6.2.1 | Definido |
| VIS-06 | La plataforma tiene dashboards operacionales y ejecutivos en Power BI, con KPI HSS por frente de trabajo. | SoW | p.4, §5.2; p.5, §6.2.3 | Definido |
| VIS-07 | Los dashboards se actualizan cada 30 minutos como máximo. | SoW+KOM | p.43, §13.2; KOM L.10 | Definido |
| VIS-08 | La plataforma tiene visualizaciones analíticas: mapas de calor, tendencias y comparaciones por zona o caso de uso. | SoW | p.5, §6.2.3 | Definido |
| VIS-09 | El sistema genera reportes automáticos diarios, semanales y mensuales. El reporte diario incluye las alertas y los eventos de seguridad y productividad. | SoW | p.4; p.16; p.36, §9.13 | Definido |
| VIS-10 | El sistema genera reportes en formato video. Incluye un time-lapse por paquete de construcción y uno general del proyecto. | SoW | p.4, §5.2; p.5, §6.2.3 | Por definir (TBD-14) |
| VIS-11 | El sistema genera un reporte periódico de eventos HSS con evidencia visual. | SoW | p.16, §7.5.2 | Definido |
| VIS-12 | El sistema genera un reporte de disponibilidad de cámaras: estado, caídas, calidad de transmisión, accesos, incidencias y acciones correctivas. | SoW | p.22, §7.5.5 | Definido |
| VIS-13 | El usuario accede desde oficinas BHP, dispositivos móviles y estaciones de trabajo, según su perfil. | SoW | p.37, §9.13 | Definido |
| VIS-14 | La plataforma tiene usuarios, perfiles y niveles de visualización configurados para la Ola 1. | SoW | p.15–16, §7.5.2; p.29, §9.3 | Definido |
| VIS-15 | Los reportes, dashboards y el soporte están disponibles en español y en inglés cuando BHP lo pide. | SoW | p.37, §9.13 | Por definir (TBD-15) |
| VIS-16 | La plataforma entrega datos estructurados e interoperables, listos para una integración futura con Gestión Inteligente. | SoW | p.5, §6.2.3; p.29, §9.3 | Definido |
| VIS-17 | El repositorio maestro de documentos es SharePoint. La documentación de ingeniería de la Ola 1 se carga también en Aconex. | SoW+KOM | p.27, §9.1; KOM L.10 | Definido |

Nota: el SoW pide también "inspecciones visuales 3D bajo demanda sobre áreas críticas" (p.4, §5.2). El SoW no asigna esta capacidad a una Ola. Probablemente usa drones (Ola 2). Confirme con BHP (TBD-16).

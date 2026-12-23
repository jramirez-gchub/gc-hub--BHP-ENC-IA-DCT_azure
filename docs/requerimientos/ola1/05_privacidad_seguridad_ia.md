# 05. Privacidad, ciberseguridad e IA

> Confidencial. Uso interno bajo el NDA con GC-HUB SpA.

Este archivo cubre tres grupos:

- **PRI**: privacidad y uso de la información.
- **SEG**: ciberseguridad.
- **IA**: reglas para los modelos de inteligencia artificial.

---

## 1. Privacidad (PRI)

| ID | Requerimiento | Origen | Fuente | Estado |
|---|---|---|---|---|
| PRI-01 | El sistema anonimiza las imágenes de forma irreversible en el origen. El sistema no identifica personas. | SoW | p.4, §5.2 | Por definir (TBD-04) |
| PRI-02 | GC-HUB declara el método, el alcance, las limitaciones y si la anonimización es reversible o irreversible. | SoW | p.36, §9.13 | Por definir (TBD-04) |
| PRI-03 | La anonimización se aplica en el borde. | KOM | L.15; L.26 | Definido |
| PRI-04 | El sistema no identifica personas por nombre, salvo definición formal y aprobada de BHP. | SoW | p.7, §6.4.2 | Definido |
| PRI-05 | La información se usa solo con fines preventivos, operacionales y de mejora continua. No se usa con fines disciplinarios ni para evaluar a una persona. | SoW | p.4, §5.2; p.7; p.27; p.33 | Definido |
| PRI-06 | GC-HUB ejecuta una DPIA (evaluación de impacto en privacidad). | SoW | p.4, §5.2; p.27, §9.1 | Definido |
| PRI-07 | El tratamiento de datos cumple el GDPR (Reglamento UE 2016/679) y la Ley chilena N° 21.719. GC-HUB acredita el cumplimiento en diseño, implementación y operación. | SoW | p.27, §9.1 | Definido |
| PRI-08 | GC-HUB no comparte información del proyecto con terceros no autorizados. | SoW | p.7, §6.4.2 | Definido |
| PRI-09 | GC-HUB no procesa ni guarda información fuera de los ambientes que BHP autoriza. | SoW | p.7, §6.4.2; p.27, §9.1 | Definido |
| PRI-10 | El punto tiene señalética informativa de captura de imágenes (ver HW-60). | SoW | p.15, §7.5.2 | Definido |

---

## 2. Ciberseguridad (SEG)

| ID | Requerimiento | Origen | Fuente | Estado |
|---|---|---|---|---|
| SEG-01 | La solución cumple los estándares de BHP Technology para IA, visión computacional, datos y plataformas digitales. | SoW | p.27, §9.1 | Definido |
| SEG-02 | El acceso usa MFA, control por roles (RBAC), segregación de perfiles y mínimo privilegio. | SoW | p.27, §9.1 | Definido |
| SEG-03 | Los datos se cifran en tránsito (TLS 1.2 o superior) y en reposo (AES-256). | SoW | p.27, §9.1 | Definido |
| SEG-04 | El sistema tiene un registro auditable de accesos, consultas, descargas, modificaciones, eliminaciones, alertas y eventos. | SoW | p.27, §9.1 | Definido |
| SEG-05 | GC-HUB, sus subcontratistas y sus servicios cloud pasan el proceso TPCRM de BHP. | SoW | p.27, §9.1 | Definido |
| SEG-06 | La red del punto está segmentada y separada de las otras zonas de red (ver HW-44). | SoW | p.28, §9.2 | Definido |
| SEG-07 | Los componentes out-house se declaran y BHP los aprueba. Cumplen los controles de ciberseguridad, privacidad y uso responsable de IA. | SoW | p.28, §9.1; p.28, §9.2.1 | Definido |
| SEG-08 | GC-HUB entrega en H0 los estándares de accesos, privacidad, ciberseguridad e IA. | SoW+KOM | p.12, §7.5.1; KOM L.21 | Definido |

---

## 3. Inteligencia artificial (IA)

| ID | Requerimiento | Origen | Fuente | Estado |
|---|---|---|---|---|
| IA-01 | GC-HUB usa solo modelos de IA que BHP valida o aprueba. | SoW | p.7, §6.4.2; p.27, §9.1 | Definido |
| IA-02 | GC-HUB somete la solución a un AI Risk Assessment antes y después del diseño. | SoW | p.27, §9.1 | Definido |
| IA-03 | Se aceptan modelos propios, de código abierto o comerciales. GC-HUB declara el enfoque, el tipo de modelo, la licencia, la validación, la explicabilidad y las restricciones de uso. | SoW | p.36, §9.13 | Por definir (TBD-12) |
| IA-04 | BHP no entrega datos históricos para entrenar. GC-HUB declara si usa modelos preentrenados, datos genéricos o datos del piloto. | SoW | p.36, §9.13 | Definido |
| IA-05 | Prohibido el entrenamiento cross-cliente. GC-HUB no usa datos, imágenes, etiquetas ni resultados del proyecto para modelos de otros clientes. | SoW | p.28, §9.1; p.32, §9.8 | Definido |
| IA-06 | En el primer mes de operación piloto, GC-HUB hace el ajuste fino (fine-tuning) de los modelos con datos reales del terreno. | SoW | p.15, §7.5.2 | Definido |
| IA-07 | Al final del ajuste fino, GC-HUB compara la precisión con un benchmark de mercado. GC-HUB entrega un informe y propone la confiabilidad mínima. BHP confirma los umbrales. | SoW | p.15–16, §7.5.2 | Por definir (TBD-17) |
| IA-08 | La confiabilidad acordada no puede ser menor que 90 % de precisión y 85 % de detección de cascos y chalecos. | SoW | p.15; p.43, §13.2 | Definido |
| IA-09 | GC-HUB documenta modelos, configuraciones, reglas y parámetros: propósito, alcance, fuentes, restricciones, criterios de uso y condiciones de actualización. | SoW | p.23, §7.6 | Definido |
| IA-10 | Una célula única de desarrollo mejora los modelos y las reglas para todas las Olas: reentrenamiento, ajuste, nuevos casos de uso, evaluación y ciclo de vida. | SoW | p.15, §7.5.2; p.30, §9.5 | Definido |
| IA-11 | GC-HUB controla las versiones de los modelos y de las reglas analíticas (ver ARQ-14). | SoW | p.28, §9.2; p.33, §9.11 | Definido |
| IA-12 | Los modelos ajustados para ENC son transferibles a BHP según el contrato. | SoW | p.32, §9.8 | Definido |
| IA-13 | Los resultados de IA son insumos para decisiones humanas. No son decisiones automáticas ni vinculantes. | SoW | p.25, §8.3; p.30, §9.4 | Definido |

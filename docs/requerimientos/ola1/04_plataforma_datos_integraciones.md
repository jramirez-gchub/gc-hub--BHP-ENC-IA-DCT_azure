# 04. Plataforma, datos e integraciones

> Confidencial. Uso interno bajo el NDA con GC-HUB SpA.

Este archivo cubre tres grupos:

- **ARQ**: arquitectura de la plataforma.
- **DAT**: datos, retención y trazabilidad.
- **INT**: integraciones con sistemas de BHP y terceros.

---

## 1. Arquitectura (ARQ)

| ID | Requerimiento | Origen | Fuente | Estado |
|---|---|---|---|---|
| ARQ-01 | La arquitectura es modular. Puede agregar, cambiar o escalar componentes sin afectar al resto. | SoW | p.28, §9.2 | Definido |
| ARQ-02 | La arquitectura separa las capas de captura, conectividad, procesamiento, almacenamiento, analítica, visualización, reportes y administración. | SoW+KOM | p.28, §9.2; KOM L.26 | Definido |
| ARQ-03 | La tenencia (tenancy), los datos, las configuraciones y los accesos de la plataforma son propiedad de BHP y están bajo su control durante todo el servicio. | SoW+KOM | p.22, §7.5.5; KOM L.10; L.31 | Definido |
| ARQ-04 | GC-HUB opera la plataforma con accesos administrativos y de desarrollo que BHP delega. No hay un tenant transitorio de GC-HUB. | KOM | L.31 | Definido |
| ARQ-05 | La nube puede ser AWS o Azure. BHP valida la opción. | SoW | p.36, §9.13 | Por definir (TBD-12) |
| ARQ-06 | GC-HUB declara la ubicación de los servidores. Todo procesamiento fuera de Chile necesita aprobación previa de BHP. | SoW | p.4, §4.2; p.27–28, §9.1; p.37 | Definido |
| ARQ-07 | Propuesta: los datos residen en Chile. | KOM | L.26 | Definido |
| ARQ-08 | BHP aprueba antes de usar: cuadrícula cloud, dashboards, repositorios, APIs, almacenamiento, procesamiento, modelos de IA y reportes. GC-HUB informa ubicación de datos, accesos, retención, respaldo y dependencias. | SoW | p.29, §9.2.1 | Definido |
| ARQ-09 | GC-HUB, BHP y EPCM revisan y acuerdan la selección del software en H0. | SoW | p.13, §7.5.1; p.28, §9.2.1 | Por definir (TBD-12) |
| ARQ-10 | La plataforma tiene ambientes separados de desarrollo, pruebas, piloto y producción. | SoW | p.28, §9.2 | Definido |
| ARQ-11 | La plataforma tiene un registro central y auditable de eventos, métricas, salud de integraciones, fallas, cambios y eventos de seguridad (observabilidad). | SoW | p.28, §9.2 | Definido |
| ARQ-12 | Los componentes críticos tienen tolerancia a fallas, respaldo y recuperación. Evite puntos únicos de falla. | SoW | p.28, §9.2 | Definido |
| ARQ-13 | GC-HUB gestiona secretos, certificados, tokens y llaves de forma segura. | SoW | p.28, §9.2 | Definido |
| ARQ-14 | GC-HUB controla formalmente los cambios de arquitectura, versiones, modelos, reglas y conectores. | SoW | p.28, §9.2 | Definido |
| ARQ-15 | GC-HUB declara las dependencias críticas: terceros, open source, librerías, modelos base, servicios cloud y conectividad. | SoW | p.28, §9.2; p.32, §9.8 | Definido |
| ARQ-16 | Evite diseños cerrados o muy dependientes de componentes propietarios. | SoW | p.28, §9.2 | Definido |
| ARQ-17 | La solución opera de forma autónoma (stand-alone). No depende de infraestructura de BHP no confirmada. GC-HUB declara qué componentes dependen de BHP. | SoW | p.37, §9.13 | Definido |
| ARQ-18 | La plataforma escala en cámaras, puntos, usuarios, casos de uso y volumen de datos sin rediseño estructural. | SoW | p.31, §9.7 | Definido |
| ARQ-19 | La plataforma usa interfaces abiertas: MQTT, HTTPS, TLS 1.2+ y API REST. | SoW | p.28, §9.2; p.36 | Definido |
| ARQ-20 | Los objetivos de recuperación son RTO de 48 horas y RPO de 24 horas. | SoW | p.29, §9.4 | Definido |

---

## 2. Datos (DAT)

| ID | Requerimiento | Origen | Fuente | Estado |
|---|---|---|---|---|
| DAT-01 | El sistema usa un modelo común de datos para información visual, georreferenciada, operacional, eventos, alertas, evidencia, reportes y videos. | SoW | p.28, §9.2; p.29, §9.3 | Por definir (TBD-13) |
| DAT-02 | Cada dato registra origen, fecha, hora, ubicación, usuario, sistema fuente, versión y estado. | SoW | p.33, §9.11 | Definido |
| DAT-03 | El sistema mantiene la trazabilidad entre dato fuente, procesamiento, resultado analítico, alerta, reporte y visualización. | SoW | p.33, §9.11; p.22, §7.5.5 | Definido |
| DAT-04 | El sistema guarda videos e imágenes por 60 días. Este plazo define el tamaño del almacenamiento. BHP puede fijar otro plazo por escrito. | SoW+KOM | p.27, §9.1; p.36; KOM L.26 | Definido |
| DAT-05 | El sistema preserva la evidencia ante incidentes, investigaciones autorizadas, requerimientos legales o solicitudes de BHP. Esta evidencia no se elimina a los 60 días. | SoW | p.27, §9.1; p.33, §9.11 | Definido |
| DAT-06 | El sistema elimina datos con reglas auditables. Nadie elimina o modifica evidencia sin trazabilidad y autorización. | SoW | p.4, §5.2; p.7, §6.4.2 | Definido |
| DAT-07 | GC-HUB define criterios de calidad, completitud, oportunidad y consistencia de los datos. | SoW | p.33, §9.11 | Definido |
| DAT-08 | El sistema gestiona errores, datos incompletos, duplicados, baja calidad e interrupciones. | SoW | p.33, §9.11 | Definido |
| DAT-09 | Todos los datos, imágenes, videos, alertas, reportes, configuraciones y modelos ajustados para ENC son propiedad de BHP. | SoW | p.31–32, §9.8 | Definido |
| DAT-10 | GC-HUB entrega los activos digitales en formatos abiertos y documentados, con índice verificable. No los retiene por controversias comerciales. | SoW | p.32, §9.9 | Definido |
| DAT-11 | El sistema registra el uso de la información: accesos, consultas, exportaciones, descargas y eliminaciones. | SoW | p.27, §9.1; p.33, §9.11 | Definido |
| DAT-12 | GC-HUB entrega a BHP la información de desempeño en formatos y frecuencias que permiten a BHP evaluar de forma independiente. | SoW | p.6, §6.3 | Definido |

---

## 3. Integraciones (INT)

| ID | Requerimiento | Origen | Fuente | Estado |
|---|---|---|---|---|
| INT-01 | La solución se integra solo con fuentes y sistemas que BHP autoriza. No asuma integraciones automáticas con sistemas BHP. | SoW | p.15, §7.5.2; p.28, §9.2; p.37 | Definido |
| INT-02 | Las integraciones usan APIs y mecanismos que BHP Technology aprueba. | SoW | p.28, §9.2 | Definido |
| INT-03 | La autenticación usa la identidad corporativa de BHP cuando aplica: Active Directory / Azure AD, SSO, MFA y federación. | SoW | p.28, §9.2; p.36 | Por definir (TBD-12) |
| INT-04 | GC-HUB carga la documentación de ingeniería de la Ola 1 en Aconex con la cuenta que BHP habilita. No hay integración sistema a sistema con Aconex. | SoW | p.12–13, §7.5.1; p.15; p.40 | Definido |
| INT-05 | SharePoint de BHP es el repositorio maestro de documentos y versiones. | SoW | p.27, §9.1 | Definido |
| INT-06 | GC-HUB documenta las integraciones: técnica, funcional y operativa. | SoW | p.29, §9.3 | Definido |
| INT-07 | La Ola 1 comparte la Torre de Control con las Olas 2 y 3. Los datos de la Ola 1 usan el mismo modelo común de datos. | SoW | p.22, §7.5.5; p.29, §9.3 | Definido |

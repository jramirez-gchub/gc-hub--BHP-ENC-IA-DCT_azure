# 10. Puntos por definir y diferencias

> Confidencial. Uso interno bajo el NDA con GC-HUB SpA.

Este archivo lista lo que falta para cerrar los requerimientos.

- **TBD**: falta un dato o un acuerdo.
- **DIF**: la propuesta de GC-HUB (KOM) no coincide con el SoW. El SoW manda.

Cada punto indica quién decide y cuándo. "H0" significa antes del 31-dic-2026.

---

## 1. Puntos por definir (TBD)

| ID | Tema | Qué falta | Quién decide | Cuándo | Requerimientos afectados |
|---|---|---|---|---|---|
| TBD-01 | EPP pequeño | El SoW dice "otros elementos pequeños, por definir" (p.43). Proponga una lista y una meta. Base posible: lentes, protección auditiva, guantes, respirador (SoW p.41). Estos elementos no se ven a más de 15–20 m. | BHP + GC-HUB | H0 | DET-03, KPI-14 |
| TBD-02 | Eventos críticos | BHP y GC-HUB acuerdan la lista de eventos críticos en H0 (p.5). No hay borrador. Proponga la lista con severidad y regla de detección. | BHP + GC-HUB | H0 | DET-10, DET-15, PUB-01 |
| TBD-03 | Conductas inseguras e interacción persona-vehículo | El SoW da ejemplos (p.4). Falta definir qué eventos entran al piloto, con qué regla (distancia, tiempo, zona) y con qué meta. | BHP + GC-HUB | H0 | DET-07, DET-08 |
| TBD-04 | Anonimización | El SoW pide anonimización irreversible en origen (p.4). El KOM dice "anonimización" en el borde, sin decir si es irreversible (L.26). Falta definir también si el video en vivo de la cámara superior se anonimiza. | GC-HUB propone; BHP Data Privacy aprueba | H0 (estándares, 4-dic) | PRI-01, PRI-02 |
| TBD-05 | Autonomía de energía | El SoW pide un valor declarado (p.35). El KOM da un banco de ≈ 5,3 kWh y un consumo de 3,58 kWh/día (L.27). Cálculo propio: el banco cubre unos 1,5 días sin sol, antes de descontar la profundidad de descarga. Defina la autonomía en días y valide que cubre la ventana de mantenimiento. | GC-HUB | H0 (ingeniería eléctrica, 27-nov) | HW-31, HW-33, HW-34 |
| TBD-06 | Cobertura y distancia de detección | El SoW usa 100 x 100 m por zona (p.35). El KOM dice "radio útil según altura y polvo" sin un número (L.25). Con 60° de campo visual, un casco a 100 m mide unos 3 px. Defina la distancia máxima de detección y el uso del zoom óptico. | GC-HUB | H0 (emplazamiento, 20-nov) | HW-14, DET-02 |
| TBD-07 | Operación nocturna | El SoW pide operar de noche y declarar la luz mínima (p.35–36). El KOM no trata la noche. Defina la luz mínima, el uso de IR y la necesidad de torres de iluminación. | GC-HUB | H0 | DET-12 |
| TBD-08 | Dimensiones del carro | El dibujo dice "altura por definir", "largo por confirmar" y "ancho por confirmar en H0" (L.24). El SoW pide 6 m solo para monoposte (p.35). | GC-HUB | H0 (estructuras, 27-nov) | HW-11, HW-12 |
| TBD-09 | Ancho de banda del enlace | El SoW pide ancho de banda, latencia, disponibilidad y respaldo (p.12). El KOM no da valores. El valor depende de DIF-02. | GC-HUB | H0 (energía y conectividad, 27-nov) | HW-42 |
| TBD-10 | Medición de la latencia | La detección no depende del enlace (L.26). Pero la publicación sí depende del enlace. Defina cómo se mide la meta de 0 a 2 minutos cuando el enlace falla. Defina dónde se registra la hora de captura. | BHP + GC-HUB | H0 | PUB-01, PUB-06, KPI-15 |
| TBD-11 | Capacidad del cómputo de borde | El KOM indica un módulo "CM5 / EDGE" de 5 W (L.27). Valide que procesa 3 cámaras con IA, anonimización y reglas dentro de la latencia exigida. | GC-HUB | H0 (BOM, 27-nov; FAT, 18-dic) | HW-20, HW-23 |
| TBD-12 | Software, nube, modelos e identidad | Falta elegir proveedor cloud (AWS o Azure), VMS, modelo de IA y su licencia, y mecanismo de identidad (Azure AD / SSO). GC-HUB, BHP y EPCM acuerdan la selección. Nota (2026-11-24): el equipo de GC-HUB eligió Azure SQL Database como destino de producción de la base de datos (`docs/adr/0025`). Esta nota no registra una aprobación de BHP. | GC-HUB + BHP + EPCM | H0 (registro de software, 20-nov) | ARQ-05, ARQ-09, IA-03, INT-03 |
| TBD-13 | Modelo común de datos | El SoW pide un modelo común para las tres Olas (p.28–29). No existe un borrador. Nota (2026-11-24): hay un borrador de respuesta en `docs/dashboards/ola1/09_modelo_de_datos.md` (modelo de la base de datos de la Ola 1). Falta la validación de BHP. | GC-HUB | H0 (arquitectura, 27-nov) | DAT-01, INT-07 |
| TBD-14 | Reportes en video (time-lapse) | El SoW pide time-lapse por paquete de construcción (p.4). Un time-lapse necesita imágenes periódicas en la nube. Defina la frecuencia de captura y el tamaño de datos. | GC-HUB + BHP | H0 | VIS-10 |
| TBD-15 | Idioma | El SoW pide español e inglés "cuando sea requerido" (p.37). Defina qué reportes y dashboards necesitan inglés. | BHP | H0 | VIS-15 |
| TBD-16 | Inspección visual 3D | El SoW pide "inspecciones visuales 3D bajo demanda" (p.4). El SoW no asigna esta capacidad a una Ola. Confirme si es parte de la Ola 1. | BHP | H0 | VIS-04 |
| TBD-17 | Validación de la IA | El SoW no define el tamaño de la muestra, quién etiqueta, cuántas campañas hay ni qué benchmark se usa (p.15; p.43). | BHP + GC-HUB | Antes de la operación piloto | IA-07, KPI-12, KPI-13 |
| TBD-18 | Valores de SLA | El SoW pide SLA por componente (p.29). No da los tiempos de respuesta ni de resolución. | GC-HUB propone; BHP aprueba | H0 (modelo de soporte, 4-dic) | OPS-04, KPI-07 |

---

## 2. Diferencias entre el SoW y el KOM (DIF)

| ID | Tema | SoW | KOM | Acción recomendada |
|---|---|---|---|---|
| DIF-01 | Cámara superior | 1 cámara PTZ con control remoto y zoom óptico (p.13; p.35). | El dibujo muestra 3 PTZ + 1 cámara 360° (L.24, L.26). El texto de L.24 dice "cuatro cámaras PTZ y unidad de inspección superior". El balance de L.27 dice "4 × PTZ". | Use 4 cámaras PTZ (3 IA + 1 superior PTZ). Corrija el dibujo y el texto del KOM. Decisión del 2026-11-17 ([ADR 0024](../../adr/0024-camaras-por-rol.md), Propuesta): el punto real tiene 2 cámaras panorámicas de 180° y de 2 a 3 PTZ. No hay cámara superior. El contrato usa roles `panoramic` y `ptz`, de 1 a 8 cámaras por punto. |
| DIF-02 | Video a la nube | Cuadrícula cloud de cámaras, transmisión de video, time-lapse y 60 días de retención (p.4; p.5; p.27). | Solo eventos y metadatos en régimen normal. Video bajo demanda. "No video continuo" (L.26). | Defina dónde se guardan los 60 días de video (borde o nube). Defina qué muestra la cuadrícula cloud (vivo bajo demanda o snapshots). Valide el ancho de banda (TBD-09). |
| DIF-03 | Operación nocturna | Obligatoria cuando el frente trabaja de noche (p.35–36). | No se menciona. | Agregue supuestos de iluminación al diseño (TBD-07). |
| DIF-04 | LiDAR 360° | No se pide. | LiDAR OS1-32 en la captura (L.26; L.27). | Justifique el uso o elimínelo. BHP aprueba todo componente no declarado (p.7). |
| DIF-05 | Respaldo del enlace | Sin tecnología definida. GC-HUB asegura la conectividad (p.31). | L.26 dice "5G de respaldo". L.27 dice "respaldo celular donde exista cobertura". | Confirme la cobertura celular en cada ubicación. Use un solo texto. |
| DIF-06 | Plazo para puntos nuevos | No fija plazo (p.14). | 2 semanas con aviso firme; 6 semanas sin aviso (L.7). | Acuerde el plazo con BHP por escrito. |
| DIF-07 | Costo de reubicación | La recalibración y la revalidación son parte del soporte (p.30). | Cada traslado se valoriza como evento. Lote de recalibración por punto (L.7). | Confirme qué parte se cobra aparte según las Bases de Medición y Pago. |

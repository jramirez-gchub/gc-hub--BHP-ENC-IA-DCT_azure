# Requerimientos de la Ola 1 — Monitoreo de condiciones HSS

Proyecto: ENC AI Delivery — Visión Inteligente (RFQ 12014).
Cliente: BHP, Minera Escondida. Proveedor: GC-HUB.
Versión: 0.1 (borrador para revisión). Fecha: 11-nov-2026.

> Confidencial. Uso interno bajo el NDA con GC-HUB SpA.
> No publique este contenido en un repositorio público.

---

## 1. Propósito

Este conjunto de documentos lista los requerimientos de la Ola 1.
La Ola 1 es el monitoreo de condiciones HSS con cámaras e IA.
Los documentos sirven de base para el desarrollo y para la matriz de cumplimiento que pide BHP (SoW p.22, §7.5.5).

## 2. Contenido

| Archivo | Contenido | Prefijos de ID |
|---|---|---|
| [01_alcance_y_contexto.md](01_alcance_y_contexto.md) | Objetivo, alcance, fuera de alcance, actores y glosario | ALC |
| [02_requerimientos_funcionales.md](02_requerimientos_funcionales.md) | Detección, publicación de hallazgos, Torre de Control y reportes | DET, PUB, VIS |
| [03_punto_de_monitoreo.md](03_punto_de_monitoreo.md) | Hardware, energía, enlace y activación de puntos | HW |
| [04_plataforma_datos_integraciones.md](04_plataforma_datos_integraciones.md) | Arquitectura, datos, trazabilidad e integraciones | ARQ, DAT, INT |
| [05_privacidad_seguridad_ia.md](05_privacidad_seguridad_ia.md) | Privacidad, ciberseguridad y reglas de IA | PRI, SEG, IA |
| [06_operacion_soporte_calidad_hss.md](06_operacion_soporte_calidad_hss.md) | Operación, soporte, mantenimiento, calidad, HSS y equipo | OPS, CAL, HSS |
| [07_kpi_y_aceptacion.md](07_kpi_y_aceptacion.md) | Indicadores y criterios de aceptación | KPI, ACE |
| [08_entregables_y_plazos.md](08_entregables_y_plazos.md) | Entregables de H0 y LNTP 1, hitos y fechas | ENT |
| [09_responsabilidades.md](09_responsabilidades.md) | Matriz de responsabilidades (quién hace qué) | — |
| [10_por_definir_y_diferencias.md](10_por_definir_y_diferencias.md) | Puntos por definir y diferencias entre SoW y KOM | TBD, DIF |
| [matriz_trazabilidad.csv](matriz_trazabilidad.csv) | Todos los requerimientos en una tabla | Todos |
| [generar_matriz.py](generar_matriz.py) | Script que genera la matriz desde los archivos .md | — |

## 3. Estado actual

| Concepto | Cantidad |
|---|---|
| Requerimientos y criterios (sin entregables) | 242 |
| Requerimientos definidos | 195 |
| Requerimientos por definir | 29 |
| Requerimientos con diferencia entre SoW y KOM | 7 |
| Exclusiones de alcance | 11 |
| Entregables (H0, LNTP 1 y transversales) | 74 |
| Puntos abiertos (TBD + DIF) | 25 |

Decisiones más urgentes (ver archivo 10):

1. **DIF-01**: tipo de cámara superior (PTZ según SoW, 360° según KOM).
2. **DIF-02**: video continuo a la nube o solo eventos. Afecta enlace, almacenamiento de 60 días, cuadrícula cloud y time-lapse.
3. **TBD-02**: lista de eventos críticos. BHP y GC-HUB la acuerdan en H0.
4. **TBD-05**: autonomía de energía. El banco propuesto cubre unos 1,5 días sin sol.
5. **TBD-11**: capacidad del cómputo de borde para 3 cámaras con IA.

## 4. Fuentes

| Código | Documento | Cita |
|---|---|---|
| SoW | "2.0 Alcance del Servicio – SoW rev.-03" (BHP, 45 páginas) | Página (p.) y sección (§) |
| KOM | "KOM GC-HUB · ENC AI Delivery — Visión Inteligente (ampliada)" (GC-HUB, 31 láminas) | Lámina (L.) |

Reglas de prioridad entre fuentes:

- El SoW es el documento contractual. El SoW manda sobre el KOM.
- El KOM es la propuesta de GC-HUB. Un requerimiento que viene solo del KOM es una decisión de diseño de GC-HUB.
- Los anexos corporativos de otros sitios BHP (por ejemplo, WAIO CCTV Specification) son solo referencia. El SoW manda sobre ellos (SoW p.28–29, §9.2.1).

## 5. Convenciones

### 5.1 Identificador

Cada requerimiento tiene un ID con el formato `PREFIJO-NN`. Ejemplo: `DET-01`.
No cambie un ID después de publicarlo. Si elimina un requerimiento, marque el estado "Eliminado".

### 5.2 Columnas de las tablas

| Columna | Significado |
|---|---|
| ID | Identificador único. |
| Requerimiento | Qué debe hacer o cumplir la solución o el servicio. |
| Origen | **SoW**: obligación contractual. **KOM**: propuesta de GC-HUB. **SoW+KOM**: ambos documentos. |
| Fuente | Página o lámina de la fuente. |
| Estado | **Definido**: el texto es suficiente para diseñar. **Por definir**: falta un dato o un acuerdo (ver archivo 10). **Diferencia**: el KOM no coincide con el SoW (ver archivo 10). |

### 5.3 Estilo

El texto aplica las reglas de inglés técnico simplificado (ASD-STE100), adaptadas al español.
Las oraciones son cortas. Cada oración tiene una idea. El texto usa voz activa y un término por concepto.

## 6. Material relacionado en el proyecto

- `Resumen/Resumen_ENC_AI_Delivery_STE.md`: resumen general del servicio.
- `Resumen/Ola1_Deteccion_EPP_STE.md`: análisis detallado de la detección de EPP.
- `Ola1_Videos_Sinteticos/`: 10 videos sintéticos con eventos esperados. Use estos videos para probar las interfaces y las alertas. No los use para entrenar el modelo final.

## 7. Cómo mover estos archivos a un repositorio

1. Copie la carpeta completa a `docs/requerimientos/ola1/` en el repositorio.
2. Mantenga los nombres de archivo. Los enlaces entre archivos son relativos.
3. Use un repositorio privado. El contenido está bajo NDA.
4. Después de cambiar una tabla, ejecute `python3 generar_matriz.py`. El script actualiza `matriz_trazabilidad.csv`.

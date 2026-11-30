# Dashboards de control HSS · Torre de Control HSS

> Confidencial. Uso interno bajo el NDA con GC-HUB SpA.

Versión: 0.1 (propuesta para revisión). Fecha: 11-nov-2026.

Esta carpeta es el plan para construir los dashboards de la Torre de Control HSS.
Un agente de programación debe poder construir las pantallas solo con esta carpeta, el simulador (`docs/simulador/`) y las reglas de `AGENTS.md`.

Nota (ADR 0020): esta carpeta se escribió cuando los datos salían de `fixtures/ola1`. Esa carpeta y el modo mock ya no existen. Hoy todo dato nace en el mundo simulado. Las secciones que hablan de archivos de ejemplo son historia. Para el estado vigente, lee el [ADR 0020](../../adr/0020-fuente-unica-de-datos-y-almacen.md), [`04_contrato_api.md`](04_contrato_api.md) §5 y §8, y [`docs/simulador/09_dato_a_origen.md`](../../simulador/09_dato_a_origen.md).

## 1. Orden de lectura

Lee los archivos en este orden:

| N.º | Archivo | Contenido |
| --- | --- | --- |
| 1 | [01_principios.md](01_principios.md) | Reglas de diseño obligatorias: privacidad, revisión humana, frescura del dato y estilo. |
| 2 | [02_indicadores.md](02_indicadores.md) | Catálogo de 44 indicadores con fórmula, meta, frecuencia y pantalla. |
| 3 | [03_pantallas.md](03_pantallas.md) | Las 9 pantallas. Cada componente con su función y la acción de cada control. |
| 4 | [04_contrato_api.md](04_contrato_api.md) | Endpoints del BFF, parámetros y forma exacta de cada respuesta JSON. |
| 5 | [05_roles_permisos.md](05_roles_permisos.md) | Permisos nuevos y matriz por rol. |
| 6 | [06_decisiones_abiertas.md](06_decisiones_abiertas.md) | Puntos por definir que cambian el diseño. Opción por defecto de cada uno. |
| 7 | [07_plan_implementacion.md](07_plan_implementacion.md) | Fases, estructura del layer `tower`, orden de trabajo y criterios de terminado. |
| 8 | [08_estado_del_arte.md](08_estado_del_arte.md) | Patrones de diseño revisados para P3, P6, P7, P8 y P9, con su fuente y su aplicación. |
| 9 | [09_modelo_de_datos.md](09_modelo_de_datos.md) | Tablas de SQL Server del esquema `tower` (ADR 0025). Borrador de respuesta a TBD-13. |
| — | [diseno/torre_control_hss.html](diseno/torre_control_hss.html) | Maquetas navegables de las 9 pantallas. Abre el archivo en un navegador. |
| — | [diseno/canvas/](diseno/README.md) | Fuente de los diseños de P3 y P6 a P9 (6 diseños, tema oscuro y claro). |

## 2. Datos sintéticos

- Fuente: el mundo simulado de `apps/simulator` (10 puntos, 4 con vida). Historial de 1 mes por una semilla de desarrollo y datos en vivo por el contrato de borde (ADR 0020).
- Semilla congelada de los tests de la aplicación: [`fixtures/seed/`](../../../fixtures/seed/README.md).
- Mapa de cada dato de pantalla a su origen: [`docs/simulador/09_dato_a_origen.md`](../../simulador/09_dato_a_origen.md).
- Todos los valores son simulados. La interfaz muestra la marca "Datos simulados" fuera de producción.

## 3. Fuentes

- Requerimientos de la Torre de Control HSS: [`docs/requerimientos/ola1/`](../../requerimientos/ola1/README.md). Cada componente cita sus ID de requerimiento.
- Videos sintéticos de prueba: carpeta del proyecto `Ola1_Videos_Sinteticos/` (fuera del repositorio). Desde el ADR 0020 la aplicación no los usa: las imágenes salen del borde simulado.

## 4. Convenciones de esta carpeta

- El texto usa Español Técnico Simplificado (ver `AGENTS.md` §1).
- Los identificadores de código, las rutas y los campos JSON están en inglés.
- Los textos de la interfaz están en español.
- Las rutas de página empiezan con `/app/tower`. Las rutas de API empiezan con `/api/tower`.
- Los nombres de pantalla `P1` a `P9` son estables. Úsalos en commits, issues y tests.

## 5. Cambios a este plan

1. Si una decisión abierta cambia, actualiza [06_decisiones_abiertas.md](06_decisiones_abiertas.md) y la pantalla afectada.
2. Si cambia la forma de una respuesta, actualiza [04_contrato_api.md](04_contrato_api.md) y el generador. Ejecuta el generador otra vez.
3. Si la decisión es de arquitectura o de seguridad, registra un ADR en `docs/adr/`.

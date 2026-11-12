# Dashboards de control HSS · Ola 1

> Confidencial. Uso interno bajo el NDA con GC-HUB SpA.

Versión: 0.1 (propuesta para revisión). Fecha: 11-nov-2026.

Esta carpeta es el plan para construir los dashboards de la Ola 1 en la Torre de Control.
Un agente de programación debe poder construir las pantallas solo con esta carpeta, `fixtures/ola1/` y las reglas de `AGENTS.md`.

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
| 7 | [07_plan_implementacion.md](07_plan_implementacion.md) | Fases, estructura del layer `ola1`, orden de trabajo y criterios de terminado. |
| 8 | [08_estado_del_arte.md](08_estado_del_arte.md) | Patrones de diseño revisados para P3, P6, P7, P8 y P9, con su fuente y su aplicación. |
| — | [diseno/torre_control_hss.html](diseno/torre_control_hss.html) | Maquetas navegables de las 9 pantallas. Abre el archivo en un navegador. |
| — | [diseno/canvas/](diseno/README.md) | Fuente de los diseños de P3 y P6 a P9 (6 diseños, tema oscuro y claro). |

## 2. Datos sintéticos

- Carpeta: [`fixtures/ola1/`](../../../fixtures/ola1/README.md).
- Generador: `node scripts/ola1-fixtures/generate.mjs`. El resultado es determinista (semilla fija).
- `fixtures/ola1/api/`: una respuesta JSON por endpoint, tal como la entrega la API.
- `fixtures/ola1/dataset/`: colecciones completas (30 días, 4 puntos). El modo mock filtra estas colecciones.
- Todos los valores son simulados. La interfaz muestra la marca "Datos simulados" fuera de producción.

## 3. Fuentes

- Requerimientos de la Ola 1: [`docs/requerimientos/ola1/`](../../requerimientos/ola1/README.md). Cada componente cita sus ID de requerimiento.
- Videos sintéticos de prueba: carpeta del proyecto `Ola1_Videos_Sinteticos/` (fuera del repositorio). Los hallazgos de `fixtures/ola1` apuntan a estos videos en `evidence.syntheticSource`.

## 4. Convenciones de esta carpeta

- El texto usa Español Técnico Simplificado (ver `AGENTS.md` §1).
- Los identificadores de código, las rutas y los campos JSON están en inglés.
- Los textos de la interfaz están en español.
- Las rutas de página empiezan con `/app/ola1`. Las rutas de API empiezan con `/api/ola1`.
- Los nombres de pantalla `P1` a `P9` son estables. Úsalos en commits, issues y tests.

## 5. Cambios a este plan

1. Si una decisión abierta cambia, actualiza [06_decisiones_abiertas.md](06_decisiones_abiertas.md) y la pantalla afectada.
2. Si cambia la forma de una respuesta, actualiza [04_contrato_api.md](04_contrato_api.md) y el generador. Ejecuta el generador otra vez.
3. Si la decisión es de arquitectura o de seguridad, registra un ADR en `docs/adr/`.

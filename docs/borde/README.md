# Borde real: `hss-edge` y `camera-lab`

Esta carpeta documenta el borde real del punto de monitoreo y su integración con GC-HUB. La decisión está en el [ADR 0033](../adr/0033-borde-real-hss-edge-sobre-camera-lab.md).

Estado al 2026-12-12: Propuesta. La etapa 3 funciona en desarrollo con el doble de `visionkit` y la cámara virtual del simulador ([documento 5](05_integracion-camera-lab-con-doble.md)). Nada de esta carpeta está probado con cámaras reales ni con `visionkit` real.

## Las 3 piezas

| Pieza | Qué es | Dónde vive |
| --- | --- | --- |
| `camera-lab` | Banco local en Python: conecta las cámaras, detecta personas y EPP, aplica zonas y guarda eventos con foto | Repositorio `gc-hub--camera-lab`, aparte |
| `visionkit` | SDK de modelos que `camera-lab` usa para anonimizar y detectar | Repositorio privado, aparte. El equipo no lo tiene |
| `hss-edge` | Proceso que habla con la nube por el contrato borde–nube. Lee el banco de `camera-lab` (fuente `camera-lab`, etapa 3) | Este repositorio, `apps/edge` (desde la etapa 2) |

En desarrollo, un doble de `visionkit` reemplaza al paquete real. El doble no ve la imagen: lee el código de cuadro del video simulado y toma del simulador las personas, el EPP, el celular y la posición de la cabeza de ese cuadro. Oculta las cabezas con esos datos.

## Documentos

1. [`01_camera-lab.md`](01_camera-lab.md): qué es `camera-lab` y qué hace.
2. [`02_mapa-camera-lab-a-contrato.md`](02_mapa-camera-lab-a-contrato.md): cómo se convierte la salida de `camera-lab` en mensajes del contrato, y qué falta.
3. [`03_visionkit-supuestos-y-preguntas.md`](03_visionkit-supuestos-y-preguntas.md): qué es `visionkit`, qué supone el equipo y qué preguntar.
4. [`04_experimento-2026-12-11.md`](04_experimento-2026-12-11.md): la prueba que demostró que la integración avanza sin `visionkit`.
5. [`05_integracion-camera-lab-con-doble.md`](05_integracion-camera-lab-con-doble.md): cómo levantar la cadena completa en desarrollo (`make edge CAMERA_LAB_DIR=<ruta>`, `make edge-e2e`), qué demuestra y qué no.
6. [`06_hss-edge-contra-aks-dev.md`](06_hss-edge-contra-aks-dev.md): cómo conectar un `hss-edge` de la oficina con el ambiente DEV de AKS (ADR 0035). Solo video de banco de prueba, sin personas reales.
7. [`07_api-de-entrada.md`](07_api-de-entrada.md): borrador v1 de la API de entrada de `hss-edge` ([ADR 0036](../adr/0036-api-de-entrada-del-borde.md)). La percepción envía sus datos a `hss-edge`. Cómo probarla con el mundo simulado (`make edge SOURCE=api`) y la propuesta del mapa de calor de movimiento.

## Reglas de esta carpeta

- Si un documento y el código no coinciden, vale el código.
- Un dato sin confirmar lleva la marca `SUPUESTO` o "Sin verificar".
- ADVERTENCIA: usa el doble de `visionkit` solo con datos simulados. El doble no es un anonimizador: oculta solo las cabezas que informa el simulador.
- No copies código ni texto largo de `camera-lab` ni de `visionkit` a este repositorio (ADR 0027).

## Relación con otros documentos

- Contrato borde–nube: `packages/edge-contract/README.md` y el [ADR 0018](../adr/0018-protocolo-borde-nube.md).
- Simulador: [`docs/simulador/README.md`](../simulador/README.md).
- Cámaras por rol: [ADR 0024](../adr/0024-camaras-por-rol.md). Equipo del punto: [ADR 0028](../adr/0028-actualizacion-del-borde.md).
- Privacidad: `docs/requerimientos/ola1/05_privacidad_seguridad_ia.md` (PRI-01 a PRI-03, TBD-04).

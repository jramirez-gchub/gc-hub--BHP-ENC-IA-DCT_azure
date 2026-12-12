# Diferencias entre documentos y código

Anexo de la presentación `arquitectura-y-stack.html` (revisión del 2026-11-30). Regla: si un documento y el código difieren, manda el código. La segunda columna dice lo que hace el código.

PRECAUCIÓN: la tabla describe el código al 2026-11-16. Comprueba cada fila con el código antes de usarla.

| # | Lo que hace el código | Lo que dice el documento | Fuente |
| --- | --- | --- | --- |
| 1 | El borde aplica las zonas al mundo (`OperatingPoint.applyZones` → `world.setZones`) y publica de nuevo el inventario con el `zonesVersion` nuevo. Una configuración inválida responde `rejected`. | `docs/simulador/03_plan_desarrollo.md` §8.2 y ADR 0019 §5: el borde guarda los polígonos y el mundo no los aplica. El ADR 0018 §11 ya dice lo correcto. | `apps/simulator/src/site/point.ts`, `src/edge/agent.ts` |
| 2 | **Importante:** La aplicación no publica `cfg/rules` en ningún lugar del servidor. Los cambios de reglas de P9 no llegan al borde por MQTT. El borde sí aplica `cfg/rules` si lo recibe (`detector.setRules`, versión `<v>+cfg.<n>`). | `docs/simulador/02_propuesta_protocolo_seguridad.md` §10: «El borde simulado no la aplica». | `apps/web/layers/tower/server/edge/zones.ts`, `api/tower/event-rules/*`, `apps/simulator/src/site/point.ts` |
| 3 | Por defecto, el borde dibuja un cuadro de la cámara del mundo y lo codifica con ffmpeg por stdin. | ADR 0019 §4: el borde lee 1 cuadro del flujo RTSP. | `apps/simulator/src/edge/index.ts`, `src/edge/snapshots.ts` |
| 4 | El agente publica un manifiesto por archivo (miniatura y clip por separado), después del hash y antes de la subida. | Comentario de `evidenceManifestSchema`: «enviado cuando termina la subida del clip». ADR 0018 §8: un manifiesto. | `apps/simulator/src/edge/agent.ts`, `packages/edge-contract/src/messages.ts` |
| 5 | El alcance inicial sale solo de `scopes.ndjson`. La auditoría no decide un alcance (según ADR 0020 y `04_contrato_api.md` §5.2). Código de `pointScope()`: **No verificado:**. | `docs/simulador/09_dato_a_origen.md` §1 y §9: el alcance sale del último `user_scope_update` de `audit.ndjson`. | Documentos citados |
| 6 | Compose fija `user: '65534:65534'` en `mediamtx`, `media-relay` y `link`. | ADR 0019 §Consecuencias: los servidores de medios «corren como root». | `infra/compose.sim.yaml`, `infra/compose.dev.yaml` |
| 7 | Video, PTZ, snapshots y relé están implementados y en uso. | ADR 0019 tiene estado «Propuesta». | `docs/adr/0019-video-en-vivo-por-webrtc-y-rele.md` |
| 8 | La ingesta ya usa el paquete del contrato (`createIngestor`, `parseEvent`). | `packages/edge-contract/README.md`: «La aplicación web la usará para la ingesta». | `apps/web/layers/tower/server/edge/ingest.ts` |
| 9 | Compose publica también 8883 (broker), 8190/UDP (relé) y 3100 (aplicación). | ADR 0016: puertos publicados 8700, 8554, 8889 y 8189/UDP. | `infra/compose.sim.yaml`, `infra/compose.dev.yaml` |
| 10 | La subida de snapshot reintenta también el error de red, con 4 intentos (400 ms × intento). La subida de evidencia reintenta 404, 408, 425, 429, 5xx y red (8 intentos) y trata 409 como hecho. | ADR 0019: «404, 408, 429 y 5xx». | `apps/simulator/src/edge/snapshots.ts`, `src/edge/uploader.ts` |
| 11 | El `finding` abierto trae `evidence: { thumbnail: null, clip: null }`. El cerrado trae solo los hashes ya calculados. Los hashes finales van en el manifiesto. | ADR 0018 §8 paso 1: el hallazgo viaja primero con los descriptores de miniatura y clip. | `apps/simulator/src/edge/agent.ts` |

## Borde real `hss-edge` (2026-12-12)

Filas comprobadas con el código de `main` (`ecbc3be`). El ADR 0033 declara las 2 como pendientes.

| # | Lo que hace el código | Lo que dice el documento | Fuente |
| --- | --- | --- | --- |
| 12 | El visor de evidencia muestra el texto fijo «anonimizada en el borde» en toda imagen. Con el doble de `visionkit`, la imagen de un hallazgo de `P-11` tiene las cabezas ocultas con datos del simulador (un parche plano), pero el doble no es un anonimizador real: no mira la imagen. Con una cámara real entrega cuadros negros. | `docs/dashboards/tower/01_principios.md` PR-2: «La evidencia llega anonimizada desde el borde». | `apps/web/layers/tower/app/components/TowerEvidenceViewer.vue`, `apps/edge/dev/visionkit_standin/` |
| 13 | La trazabilidad de un hallazgo en vivo dice `source: 'borde simulado'`, también si viene de `hss-edge` (`P-11`). | ADR 0033: `hss-edge` es el borde real. | `apps/web/layers/tower/server/edge/live.ts` |

## Datos no verificados en la presentación

- Cifrado concreto de TLS 1.3 negociado (lo fija la biblioteca de TLS de Node).
- Lenguaje de la imagen del IdP de desarrollo.
- Perfil exacto de H.264 del clip de evidencia.
- Código de `pointScope()`.
- Medición del primer cuadro del video en vivo (cifra del ADR 0019).

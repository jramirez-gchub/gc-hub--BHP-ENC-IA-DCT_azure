# Simulador de borde y cámaras

> Confidencial. Uso interno bajo el NDA con GC-HUB SpA.

Estado: **terminado** (2026-11-13). Las 11 fases (0 a 10) están hechas. El código está en `apps/simulator` y `packages/edge-contract`. El protocolo entre el borde y la nube está en el [ADR 0018](../adr/0018-protocolo-borde-nube.md). El video en vivo está en el [ADR 0019](../adr/0019-video-en-vivo-por-webrtc-y-rele.md), en estado de propuesta.

El simulador es un "sitio simulado" de caja negra. Reemplaza a las cámaras, al borde y al enlace mientras no hay hardware. Sirve para validar la integración de la aplicación con RTSP, con ONVIF y con el protocolo entre el borde y la nube.

Lee los archivos en este orden.

Regla de lectura: si un archivo y el código discrepan, el código manda.

| Archivo | Contenido |
| --- | --- |
| [01_bap.md](01_bap.md) | Búsqueda de arte previo: herramientas, repositorios y normas. Selección recomendada, descartados, riesgos y datos no verificados. |
| [02_propuesta_protocolo_seguridad.md](02_propuesta_protocolo_seguridad.md) | Borrador histórico del protocolo entre el borde y la nube. Incluye la tabla de diferencias con lo construido. |
| [03_plan_desarrollo.md](03_plan_desarrollo.md) | Arquitectura, capacidades, enfoque de presentación, fases y decisiones abiertas. |
| [04_mundo_3d.md](04_mundo_3d.md) | Mundo 3D: decisiones del usuario, medición del prototipo, diseño del renderizador y pasos de desarrollo. |
| [05_guia_de_uso.md](05_guia_de_uso.md) | Guía de uso: comandos `make`, puertos, consola, RTSP, video en vivo en la app, escenarios, guiones, fallas, guion de presentación y problemas comunes. |
| [06_investigacion_faena.md](06_investigacion_faena.md) | Investigación de un frente de trabajo minero: equipos, cuadrillas y relieve. Base de la Fase 9. |
| [07_plan_fase10_fuente_unica.md](07_plan_fase10_fuente_unica.md) | Fase 10: el mundo simulado como única fuente de datos de la aplicación. Plan ejecutado y resultado. |
| [08_faena_e_historial.md](08_faena_e_historial.md) | Fase 10: los 10 puntos de la faena, las zonas, el modelo estadístico del historial de 1 mes y la semilla de desarrollo. |
| [09_dato_a_origen.md](09_dato_a_origen.md) | Fase 10: tabla "dato de pantalla → mensaje del contrato o estado de la aplicación" de P1 a P9. |

Qué existe hoy:

- Mundo 3D de cajas en vivo con 4 cámaras por punto, PTZ y 4 ambientes. Un renderizador propio en TypeScript genera el video. No usa clips pregrabados.
- Cámaras virtuales con RTSP (MediaMTX) y un dispositivo ONVIF por cámara, en TypeScript.
- Borde simulado que habla con la nube por MQTT 5 sobre TLS 1.3 con mTLS. Evidencia por HTTPS.
- Video en vivo por WebRTC, PTZ y snapshots en la pantalla P5 de la aplicación.
- Faena de 10 puntos: 4 con mundo y "vida" (P-01 a P-04) y 6 sin activar. Historial de 1 mes y evidencia bajo demanda. La aplicación no tiene otra fuente de datos (ADR 0020). `make dev` levanta todo.
- Sin IA: el simulador conoce la verdad-terreno y crea los hallazgos.
- 24 fallas programables, 5 guiones y conciliación en la consola.
- Pruebas de extremo a extremo: `make sim-e2e` (fallas, recuadros contra la verdad-terreno y origen del dato) y `make smoke` (seguridad y datos de la aplicación).
- Tests: contrato 338, aplicación 773, simulador 577.

Lo que no está hecho está en la sección 8 de `03_plan_desarrollo.md`.

ADVERTENCIA: el simulador no es evidencia de aceptación del servicio. No mide la precisión de la IA ni la red real de la faena.

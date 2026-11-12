# Simulador de borde y cámaras

> Confidencial. Uso interno bajo el NDA con GC-HUB SpA.

Estado: **en desarrollo**. El código está en `apps/simulator` y `packages/edge-contract`. La Fase 1 (mundo 3D, video RTSP, consola, hallazgos) y la Fase 2 (contrato) están hechas. El protocolo entre el borde y la nube está decidido para el simulador en el [ADR 0018](../adr/0018-protocolo-borde-nube.md). Las Fases 3 a 8 están en curso.

El simulador es un "sitio simulado" de caja negra. Reemplaza a las cámaras, al borde y al enlace mientras no hay hardware. Sirve para validar la integración de la aplicación con RTSP, con ONVIF y con el protocolo entre el borde y la nube.

Lee los archivos en este orden:

| Archivo | Contenido |
| --- | --- |
| [01_bap.md](01_bap.md) | Búsqueda de arte previo: herramientas, repositorios y normas. Selección recomendada, descartados, riesgos y datos no verificados. |
| [02_propuesta_protocolo_seguridad.md](02_propuesta_protocolo_seguridad.md) | Borrador histórico del protocolo entre el borde y la nube. Incluye la tabla de diferencias con lo construido. |
| [03_plan_desarrollo.md](03_plan_desarrollo.md) | Arquitectura, capacidades, enfoque de presentación, fases y decisiones abiertas. |
| [04_mundo_3d.md](04_mundo_3d.md) | Mundo 3D: decisiones del usuario, medición del prototipo, diseño del renderizador y pasos de desarrollo. |
| [05_guia_de_uso.md](05_guia_de_uso.md) | Guía de uso: arranque con `make sim`, puertos, consola, video RTSP, escenarios, tests y problemas comunes. |

Resumen de la propuesta:

- Cámaras virtuales con RTSP (MediaMTX) y un dispositivo ONVIF mínimo en TypeScript.
- Un borde simulado que consume las cámaras y habla con la nube por MQTT 5 con mTLS.
- Video en vivo bajo demanda por WebRTC. Evidencia por HTTPS.
- Sin IA: el simulador conoce la verdad-terreno y crea los hallazgos.
- Fallas programables: cámara caída, corte de enlace, latencia, duplicados, reloj con desfase y certificados inválidos.
- El mundo 3D de cajas en vivo va primero (decisión del 2026-11-12). Un renderizador propio en TypeScript genera el video; no usa los clips de `infra/ola1-media`.

ADVERTENCIA: el simulador no es evidencia de aceptación del servicio. No mide la precisión de la IA ni la red real de la faena.

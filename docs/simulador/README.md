# Simulador de borde y cámaras

> Confidencial. Uso interno bajo el NDA con GC-HUB SpA.

Estado: **decisiones base aprobadas**. No hay código del simulador en el repositorio. Hay un prototipo medido del renderizador, fuera del repositorio.

El simulador es un "sitio simulado" de caja negra. Reemplaza a las cámaras, al borde y al enlace mientras no hay hardware. Sirve para validar la integración de la aplicación con RTSP, con ONVIF y con el protocolo entre el borde y la nube.

Lee los archivos en este orden:

| Archivo | Contenido |
| --- | --- |
| [01_bap.md](01_bap.md) | Búsqueda de arte previo: herramientas, repositorios y normas. Selección recomendada, descartados, riesgos y datos no verificados. |
| [02_propuesta_protocolo_seguridad.md](02_propuesta_protocolo_seguridad.md) | Borrador del protocolo entre el borde y la nube, y de sus mecanismos de seguridad. |
| [03_plan_desarrollo.md](03_plan_desarrollo.md) | Arquitectura, capacidades, enfoque de presentación, fases y decisiones abiertas. |
| [04_mundo_3d.md](04_mundo_3d.md) | Mundo 3D: decisiones del usuario, medición del prototipo, diseño del renderizador y pasos de desarrollo. |

Resumen de la propuesta:

- Cámaras virtuales con RTSP (MediaMTX) y un dispositivo ONVIF mínimo en TypeScript.
- Un borde simulado que consume las cámaras y habla con la nube por MQTT 5 con mTLS.
- Video en vivo bajo demanda por WebRTC. Evidencia por HTTPS.
- Sin IA: el simulador conoce la verdad-terreno y crea los hallazgos.
- Fallas programables: cámara caída, corte de enlace, latencia, duplicados, reloj con desfase y certificados inválidos.
- El mundo 3D de cajas en vivo va primero (decisión del 2026-11-12). Un renderizador propio en TypeScript genera el video; no usa los clips de `infra/ola1-media`.

ADVERTENCIA: el simulador no es evidencia de aceptación del servicio. No mide la precisión de la IA ni la red real de la faena.

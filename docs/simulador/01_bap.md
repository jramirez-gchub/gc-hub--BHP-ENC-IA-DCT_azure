# 01. Búsqueda de arte previo (BAP) del simulador de borde y cámaras

> Confidencial. Uso interno bajo el NDA con GC-HUB SpA.

Fecha de la búsqueda: 2026-11-12.

Este archivo registra las herramientas, los repositorios y las normas que se revisaron antes de diseñar el simulador. La propuesta de protocolo está en `02_propuesta_protocolo_seguridad.md`. El plan está en `03_plan_desarrollo.md`.

## 1. Resumen

1. **No existe un producto abierto que cumpla todo.** Ninguno une escena programable, cámaras PTZ virtuales, RTSP, ONVIF, eventos de verdad-terreno e inyección de fallas en un equipo sin GPU.
2. **La solución es una composición pequeña.** Un modelo del mundo en TypeScript, un renderizador liviano, ffmpeg, MediaMTX como servidor RTSP, un dispositivo ONVIF mínimo propio y un agente de borde simulado.
3. **MediaMTX (MIT) cubre el video.** Publica las cámaras por RTSP, entrega WebRTC al navegador y tiene una API para cortar sesiones. Sirve para simular la caída de una cámara.
4. **Ningún simulador ONVIF abierto sirve completo.** El mejor en PTZ (onvif-go, MIT) no entrega eventos. El más programable (onvif_simple_server) es GPL-3.0. Conviene escribir un dispositivo ONVIF mínimo en TypeScript, de unas 30 operaciones.
5. **El Perfil S de ONVIF está en retiro.** La última fecha de conformidad es el 31-mar-2027. El diseño debe apuntar a los Perfiles T y M.
6. **El patrón dominante entre el borde y la nube es de salida.** El borde abre todas las conexiones. Un canal de mensajes lleva control y eventos. El video en vivo va por WebRTC bajo demanda. Los clips suben por HTTPS con reanudación.
7. **MQTT 5 con mTLS es la mejor opción para control y eventos.** Es norma OASIS, ONVIF lo usa en el Perfil M y el requerimiento ARQ-19 lo nombra.
8. **Las fallas de red se simulan en 2 niveles.** Toxiproxy (MIT) cubre todo enlace TCP sin privilegios. Solo `tc netem` degrada UDP, y solo en Linux.
9. **Los motores 3D grandes quedan fuera.** CARLA, Isaac Sim, Unity y Unreal exigen GPU. Las herramientas derivadas de Minecraft tienen riesgo de licencia por los recursos de Mojang.
10. **Dato medido en este repositorio:** los 10 videos sintéticos tienen cuadros B. El navegador no reproduce cuadros B por WebRTC. Hay que codificarlos otra vez, una sola vez.

## 2. Objetivo y restricciones de la búsqueda

Objetivo: un entorno simulado de "caja negra" que valida la integración de la aplicación con las cámaras y con el borde, sin hardware.

| Restricción | Origen |
| --- | --- |
| Las cámaras usan ONVIF y RTSP | HW-04 |
| Cada punto tiene 4 cámaras PTZ: 3 con IA y 1 superior | HW-01 a HW-03, DIF-01 |
| La inferencia y la anonimización ocurren en el borde | DET-13, HW-22, PRI-03 |
| La plataforma usa interfaces abiertas: MQTT, HTTPS, TLS 1.2 o superior y API REST | ARQ-19 |
| No hay video continuo a la nube. El video en vivo es bajo demanda, máximo 300 s | DIF-02, `04_contrato_api.md` |
| Un hallazgo crítico se publica en 2 min desde la captura | KPI-15, TBD-10 |
| Cada vista en vivo y cada comando PTZ queda en la auditoría | SEG-04, PR-4 |
| El simulador no usa IA: genera los eventos de forma directa | Decisión del usuario |
| El simulador es liviano: equipo de desarrollo, sin GPU, en Docker | Decisión del usuario |
| Licencias compatibles con uso comercial. Sin secretos ni video real | `AGENTS.md` §6 y §7 |

## 3. Método y límites

- 5 búsquedas en paralelo, una por área: RTSP y navegador, ONVIF, mundo 3D, protocolo y seguridad, fallas y pruebas.
- Las consultas usaron solo términos técnicos genéricos. No se envió información del proyecto ni del cliente.
- Cada dato tiene una marca de evidencia:

| Marca | Significado |
| --- | --- |
| [V] | Un agente de búsqueda leyó la página oficial o el repositorio el 2026-11-12. |
| [R] | Solo aparece en un resumen de resultados de búsqueda. La página no se abrió. |
| [M] | Viene de memoria del modelo. No se comprobó. |
| [L] | Se midió en este repositorio o en este equipo. |

PRECAUCIÓN: los agentes de búsqueda comprobaron las páginas. El autor de este archivo no abrió cada página otra vez. Antes de fijar una versión, comprueba la versión y la licencia en la fuente.

PRECAUCIÓN: ninguna cifra de rendimiento (CPU, memoria, cuadros por segundo) tiene una fuente fiable. La Fase 0 del plan las mide.

## 4. Hallazgos por área

### 4.1 Simuladores completos de cámaras y escena

| Candidato | Qué simula | Licencia y estado | Conclusión |
| --- | --- | --- | --- |
| Cambridge Pixel SPx Video Simulator | Escena, cámaras virtuales, PTZ por ONVIF o PELCO, salida RTSP | Comercial, Windows [R] | Único producto con todo. No es abierto ni liviano. |
| IPyCam (`olkham/IPyCam`) | Cámara virtual: ONVIF con descubrimiento, RTSP por go2rtc, PTZ digital, `camera.stream(frame)` | MIT, 1.3.0 (2026-07-15) [V] | Buena referencia. Agrega Python y no tiene eventos. |
| mock-ptz-camera (`10bedicu/mock-ptz-camera`) | Cámara PTZ: RTSP y ONVIF sobre un panorama fijo de 360° | MIT, sin releases [V] | Referencia de la semántica PTZ. La escena no se mueve. |
| Network Optix Testcamera, XStreamGenerator, Milestone StableFPS, kerberos-io/virtual-rtsp | Reproducen archivos como cámaras | Mixtas; virtual-rtsp sin cambios desde 2022 [V] [R] | No tienen escena programable ni verdad-terreno. |
| AWS IoT Device Simulator, Azure device-simulation-dotnet | Flotas de telemetría | Archivados [V] | No se usan. |
| Akri (handler "debug echo") | Dispositivos que pasan a OFFLINE por un archivo | Apache-2.0, v0.14.0 [V] | Solo Kubernetes. Sirve el patrón de "interruptor de disponibilidad". |

### 4.2 Mundo simulado y render "tipo Minecraft"

El render es el componente con más opciones y con más incertidumbre.

| Candidato | Licencia y versión | Sin GPU y sin pantalla | Peso | Ajuste al proyecto |
| --- | --- | --- | --- | --- |
| Clips pregrabados del repositorio (`infra/ola1-media`) | Propio | Sí. Sin render: copia el H.264 | Mínimo | Los archivos `.json` ya tienen eventos, zonas y recuadros por cuadro. Sin PTZ real. |
| Rasterizador propio de cajas sobre `@napi-rs/canvas` (Skia 2D en Node) | MIT, 1.1.1 [V] | Sí. Solo CPU, sin OpenGL | Pequeño | TypeScript. Un mundo de cajas se dibuja con proyección y orden por profundidad. Renderizador propio que hay que mantener. |
| Motor actual `generador/engine.py` (numpy + PIL), en vivo | Propio | Sí | Pequeño | Ya proyecta en 3D con posición, giro, inclinación y campo visual. Agrega Python. Velocidad por cuadro sin medir. |
| Three.js + headless-gl en Node | MIT r187 [V]; BSD-2 `gl` 8.1.6 [V] | Sí, con Xvfb y Mesa llvmpipe | Medio | 3D real en TypeScript. La misma escena sirve en el navegador. Compatibilidad de r187 con headless-gl sin comprobar. |
| raylib 6 con `rlsw` (rasterizador por software) | zlib, 6.2 (2026-10-15) [V] | Sí, sin Mesa | Muy pequeño | API en C. Los bindings para Node o Python no se comprobaron. |
| Panda3D con `p3tinydisplay` | BSD modificada, 1.10.16 [V] | Sí | 47 a 128 MB [V] | Python. Calidad básica según el foro [R]. |
| Three.js o Babylon.js en Chromium sin pantalla | MIT / Apache-2.0 [M] | Solo con `--enable-unsafe-swiftshader`. El respaldo automático está en retiro [R] | Pesado | Funciona sobre una ruta en retiro. |
| Godot 4.7 | MIT, 4.7.2 (2026-08-18) [V] | `--headless` no produce imagen. Movie Maker no es en tiempo real [V] | Medio | Exige Xvfb y un exportador propio. Tercer lenguaje (GDScript). |
| Luanti (antes Minetest) | LGPL-2.1, 5.18.0 (2026-10-29) [V] | El servidor no dibuja. Cada cámara es un cliente completo con Xvfb [R] | Medio | Único motor de vóxeles real con licencia limpia. Un proceso por cámara y mods en Lua. |
| Mineflayer + prismarine-viewer | MIT el código [V] | Tiene modo sin pantalla [V] | Medio | Las texturas salen de `minecraft-assets`, sin licencia declarada [V]. Riesgo legal. |
| MineRL, Malmo, ClassiCube | Malmo archivado (2026-08-18) [V] | Necesitan Minecraft de Java o recursos de minecraft.net [V] | Pesado | Descartados: EULA de Mojang. |
| Gazebo, Webots | Apache-2.0 [M] | Gazebo dibuja por software [V] | Pesado | Sin RTSP nativo. Demasiado para el objetivo. |
| CARLA, Isaac Sim, Colosseum, Unity Perception | Varias | No. Exigen GPU RTX, o están descontinuados [V] | Muy pesado | Descartados. |
| Blender Eevee | GPL [M] | Solo fuera de línea | Muy pesado | No mejora los clips actuales. |

Conclusiones del área:

- Separa el **modelo del mundo** (actores, zonas, tiempo, verdad-terreno) del **renderizador**. El modelo es barato y determinista. El renderizador es intercambiable.
- Actualización del 2026-11-12: se midió un rasterizador propio en TypeScript, sin dependencias. Cumple el criterio y el usuario decidió empezar por el mundo 3D. Los clips pregrabados ya no son la primera etapa (`04_mundo_3d.md`).
- Para "validar la integración, no el realismo", un mundo de cajas es suficiente.

### 4.3 RTSP y video hacia el navegador

| Candidato | Licencia y versión | API de control | Autenticación y cifrado | Salida al navegador | Conclusión |
| --- | --- | --- | --- | --- | --- |
| MediaMTX (`bluenviron/mediamtx`) | MIT, v1.21.3 (2026-10-25) [V] | Agrega, cambia y borra rutas. Expulsa sesiones RTSP, WebRTC y HLS [V] | Basic y Digest; RTSPS; SRTP; autenticación interna, HTTP externa o JWT [V] | WebRTC (WHEP y WHIP), LL-HLS [V] | **Elegido.** Imagen de 27,5 MB [V]. |
| go2rtc (`AlexxIT/go2rtc`) | MIT, v1.9.15 (2026-10-25) [V] | Agrega y borra flujos. No expulsa un consumidor [V] | Un usuario y una contraseña. Sin Digest ni RTSPS documentados [V] | WebRTC, MSE por WebSocket, HLS, MJPEG [V] | Alternativa. Más débil en seguridad y en fallas. Su API no tiene autenticación por defecto [V]. |
| GStreamer gst-rtsp-server | LGPL [M], 1.28.9 [V] | Ninguna: es una librería | TLS [V] | Ninguna | Solo si hace falta `appsrc` en el mismo proceso. |
| live555 | LGPL [M], 2026.11.08 [V] | Ninguna | Digest [M] | Ninguna | Descartado: librería C++ sin API. |
| ZLMediaKit | MIT con código de terceros que el README pide cambiar para uso comercial [V] | REST y webhooks | Basic, Digest, RTSPS | WebRTC, HLS | Descartado por la licencia y por la documentación. |
| FFmpeg | LGPL 2.1+; GPL si incluye libx264 [V] | No aplica | No aplica | No aplica | Solo como publicador. |

Latencia medida por una sola fuente (blog, MediaMTX v1.21.3, Chrome 156, 720p, red local) [V]:

| Ruta | Red local | 80 ms de RTT y 1 % de pérdida |
| --- | --- | --- |
| WebRTC (WHEP) | 40 ms | 84 ms |
| LL-HLS, partes de 200 ms | 772 ms | 5,0 s |
| HLS fMP4, segmentos de 1 s | 3,10 s | 6,9 s |

Datos que afectan al diseño:

- **Publicación bajo demanda:** MediaMTX arranca `ffmpeg` solo cuando un cliente lee la ruta (`runOnDemand`) [V]. Un punto sin espectadores no usa CPU.
- **Simular una caída:** borra la ruta o expulsa la sesión del publicador por la API. Mantén `alwaysAvailable` apagado: encendido, oculta la caída [V].
- **Códec:** usa H.264 sin cuadros B y con un GOP de 1 s. El navegador no reproduce cuadros B por WebRTC [V]. H.265 por WebRTC no funciona en Firefox [V].
- **Autenticación del espectador:** MediaMTX llama a un endpoint HTTP propio con usuario, token, acción y ruta. Una respuesta 2xx autoriza. `expireAt` cierra la sesión a esa hora [V]. La cookie de sesión no llega a ese endpoint: la aplicación emite un token corto.
- **Un solo origen:** la señalización WHEP y el HLS se pueden servir bajo una subcarpeta del origen de la aplicación [V]. El medio WebRTC va directo del navegador al puerto UDP 8189.
- **Redes que bloquean UDP:** activa ICE por TCP o un TURN por TLS 443. HLS tiene menos problemas de conexión [V].
- **CSP:** WebRTC con `srcObject` no exige cambios en la CSP; `hls.js` exige `media-src blob:` [M]. Comprueba en la Fase 0.

### 4.4 ONVIF

Simuladores de dispositivo:

| Proyecto | Licencia | Servicios | Eventos | Conclusión |
| --- | --- | --- | --- | --- |
| `0x524A/onvif-go` (carpeta `server/`) | MIT, v1.3.0 (2026-10-29) [V] | Device, Media, PTZ completo, Imaging, descubrimiento | Solo un stub: `PullMessages` devuelve cero mensajes [V] | Mejor PTZ. Sirve como comprobación cruzada. |
| `GyeongHoKim/onvif-simulator` | MIT [V] | Declara el Perfil S; RTSP propio con un mp4 | Pull-point y push; movimiento desde una TUI [V] | Sin PTZ ni Docker. Proyecto muy pequeño. |
| `roleoroleo/onvif_simple_server` | GPL-3.0, 0.0.5 (2026-10-24) [V] | Device, Media, Media2 opcional, PTZ, Imaging | Sí: un tema se activa cuando aparece un archivo [V] | El más programable. GPL-3.0 y CGI en C. |
| `BreeeZe/rpos` | MIT [V] | Device, Media, PTZ, Imaging | No se vio | Pide Node 12. Solo como lectura. |
| `KoynovStas/onvif_srvd` | GPL-2.0 [V] | Mínimo (gSOAP) | No | Descartado. |
| `kate-goldenring/onvif-camera-mocking` | Sin licencia [V] | Envuelve onvif_srvd | No | Descartado: sin licencia y sin cambios desde 2023. |
| `daniela-hase/onvif-server` | MIT [V] | Perfil S limitado | No | Sin PTZ ni eventos. |
| Happytime ONVIF Server | Comercial [R] | — | — | No se evaluó. |

Librerías cliente:

| Librería | Licencia y versión | Funciones | Conclusión |
| --- | --- | --- | --- |
| `onvif` (agsh), npm | MIT, 0.8.5 (2026-11-10); `rc` 1.0.0-rc.3 [V] | TypeScript, Device, Media, Media2, PTZ, Imaging, eventos pull-point con reconexión, descubrimiento, Digest MD5 y SHA-256 [V] | **Elegida** para el borde simulado y como oráculo de pruebas. |
| `onvif-zeep-async` (Python) | MIT, 4.3.0 (2026-09-28) [V] | asyncio, WSDL incluido | Segundo cliente para comprobar el dispositivo propio. |
| Cliente de onvif-go | MIT, v1.3.0 [V] | Más de 200 operaciones | Tercer cliente posible. |
| `node-onvif`, `node-onvif-ts`, `onvif-nvt`, `onvif-zeep` | MIT | Sin cambios desde 2018 a 2021 [V] | Descartadas. |

PRECAUCIÓN: la versión 0.8.5 de `onvif` tiene 2 días. La cuarentena de pnpm (`minimumReleaseAge` de 7 días) la bloquea hasta el 2026-11-17. Comprueba qué etiqueta de npm tiene la API de TypeScript antes de fijar la versión.

Perfiles [V]:

| Perfil | Contenido | Estado |
| --- | --- | --- |
| S | Video básico, PTZ, WS-UsernameToken | **En retiro.** Última conformidad: 31-mar-2027. Motivo: su autenticación es débil. |
| T | Digest obligatorio en HTTP y RTSP; eventos pull-point; movimiento y manipulación; PTZ y HTTPS condicionales | Vigente |
| M | Metadatos, analítica, reglas, clases de objeto; eventos por flujo de metadatos, por servicio o por MQTT | Vigente |
| G | Grabación y reproducción | Vigente |
| V | Enlace que inicia el dispositivo (WSS), WebRTC H.264, almacenamiento en nube, OAuth 2.0 y mTLS | Release Candidate 2.0. La versión final se esperaba para fin de 2026. Especificación solo para miembros. |

Una cámara PTZ con analítica de 2026 declara normalmente T y M, y a veces G [M]. Pide al proveedor la lista de perfiles de la cámara elegida.

Temas de evento estándar que el simulador debe emitir (ONVIF Core 26.06, sección 9) [V]:

| Situación | Tema |
| --- | --- |
| Pérdida de video | `tns1:VideoSource/SignalLoss` |
| Manipulación de la cámara | `tns1:VideoSource/GlobalSceneChange/ImagingService` |
| Imagen oscura, borrosa o saturada (noche, polvo) | `tns1:VideoSource/ImageTooDark`, `ImageTooBlurry`, `ImageTooBright` |
| Movimiento | `tns1:VideoSource/MotionAlarm` |
| Objeto dentro de una zona | `tns1:RuleEngine/FieldDetector/ObjectsInside` |
| Cruce de línea | `tns1:RuleEngine/LineDetector/Crossed` |
| Preset PTZ alcanzado | `tns1:PTZController/PTZPresets/Reached` |
| Falla de hardware | `tns1:Device/HardwareFailure/*` |

No existe un tema estándar para "sin casco". En el proyecto real, esa detección nace en el borde, no en la cámara.

Herramientas de prueba:

- ONVIF Device Test Tool v26.06: solo para miembros y solo Windows [V] [R]. No hay un validador abierto por línea de comandos.
- Comprobación práctica: prueba el dispositivo propio con 2 o 3 clientes independientes en el CI (`onvif` npm, `onvif-zeep-async`, cliente de onvif-go).
- ONVIF Device Manager (GPLv2, Windows, 2024) y `Quedale/OnvifDeviceManager` (GPL-3.0, Linux, activo) sirven para una revisión manual [V].

### 4.5 Protocolo entre el borde y la nube

Patrones de la industria [V]:

| Sistema | Control y eventos | Video en vivo | Video grabado |
| --- | --- | --- | --- |
| ONVIF Uplink 26.06 | El dispositivo llama hacia afuera por TLS y abre HTTP/2 inverso. mTLS o token. | Permite RTSP por el túnel. Recomienda WebRTC. | — |
| ONVIF WebRTC 26.06 | Dispositivo y cliente llaman a un servidor de señalización (WebSocket, JSON-RPC 2.0). | WebRTC entre pares. El PTZ por canal de datos queda fuera de la norma. | — |
| ONVIF Perfil V (RC 2.0) | Uplink por WSS, mTLS y OAuth 2.0. Eventos por pull-point o por JSON sobre MQTTS. | H.264 por WebRTC | Envío cifrado a almacenamiento de objetos |
| AWS Kinesis Video Streams | Canal de señalización administrado | WebRTC con STUN y TURN administrados | El agente de borde lee RTSP, graba y sube por horario |
| Azure IoT Edge 1.6 | Guarda y reenvía mensajes en orden | Azure Video Analyzer se retiró en 2022 [R] | — |
| VSaaS comerciales (Genetec, Arcules, Eagle Eye) | Solo salida por TCP 443 y túnel inverso [R] | — | — |

Canal de control y eventos:

| Criterio | MQTT 5 | HTTPS + WebSocket | NATS (leaf node + JetStream) |
| --- | --- | --- | --- |
| Norma | OASIS (2019) [V] | IETF | Sin organismo de normas [M] |
| Guardar y reenviar | QoS 1 o 2 y expiración de sesión. El borde necesita una cola en disco propia [V] | Se construye a mano | Nativo [V] |
| Duplicados | QoS 2, o QoS 1 con ID de evento | ID de evento | `Nats-Msg-Id` [V] |
| Comando y respuesta | Response Topic, Correlation Data y Message Expiry [V] | Simple | Nativo [M] |
| Presencia | Mensaje Will y estado retenido [V] | Latido propio | Avisos [M] |
| Borde solo de salida | Sí | Sí | Sí [V] |
| Facilidad de simulación | Un script y un contenedor de broker | La más simple | Media |
| Ajuste a ARQ-19 | **Directo: el requerimiento nombra MQTT** | Directo | Débil: no es una norma formal |

Otros datos:

- CloudEvents 1.0 exige `id`, `source`, `specversion` y `type`. `source` + `id` es único, y un reintento usa el mismo `id` [V]. Es la llave para descartar duplicados.
- AsyncAPI 3.1.0 documenta contratos MQTT 5, con operaciones de petición y respuesta [V].
- Sparkplug 3.0 (ISO/IEC 20237) apunta a telemetría de PLC. No se ajusta a eventos con evidencia [V].
- PRECAUCIÓN: AWS IoT Core no tiene QoS 2 y limita la sesión persistente a 1 h por defecto [V]. Un broker administrado cambia las garantías.

Canal de video en vivo (latencias de memoria [M]):

| Opción | Latencia | Borde solo de salida | Cifrado | Estado | Conclusión |
| --- | --- | --- | --- | --- | --- |
| WebRTC: WHIP desde el borde y WHEP al navegador | Menos de 1 s | Sí. Necesita UDP de salida, o TURN por TLS 443 | DTLS-SRTP; HTTPS y token | WHIP es RFC 9725 (2025) [V]. WHEP es borrador (-05) [V] | **Primera opción** |
| SRT, el borde llama | 0,5 a 2 s | Sí (UDP) | AES con frase compartida. Sin certificados [V] | No es RFC [V] | Alternativa para enlaces con pérdida. El relé convierte para el navegador. |
| RTSPS + SRTP por TCP | Menos de 1 s | Sí, si el borde publica hacia el relé | TLS | Estable | Respaldo cuando la red bloquea UDP |
| LL-HLS | 2 a 5 s | Sí | HTTPS | Estable | Malo para la respuesta del PTZ |
| RTSP por un túnel WireGuard | Menos de 1 s | Sí | Túnel | — | Une la zona de cámaras con la nube. Difícil de justificar ante IEC 62443 [M]. |

Clips de evidencia: tus 1.0.0 entrega subida con reanudación y suma por trozo [V]. El almacenamiento tipo S3 valida SHA-256 en el servidor [V].

### 4.6 Seguridad

Normas y su estado [V]:

| Documento | Estado | Uso |
| --- | --- | --- |
| IEC 62443-3-3 y 4-2 | Vigentes. Solo se leyeron los títulos de los requisitos | Zonas y conductos, identificación, integridad, auditoría |
| NIST SP 800-82r3 | Final (sept. 2023). Borrador r4 en consulta hasta el 30-nov-2026 | Arquitectura de redes industriales |
| NIST IR 8259 Rev. 1 | Final (abril 2026) | Capacidades base de un dispositivo IoT |
| ETSI EN 303 645 V3.1.3 | Vigente. Es una base para consumo | Contraseñas únicas, interfaces apagadas, actualización firmada |
| OWASP ISVS | 1.0.0-RC2 | Lista de verificación |
| ONVIF Core 26.06 §5.9 | Vigente | Digest obligatorio; WS-UsernameToken solo por compatibilidad; TLS recomendado |
| ONVIF Streaming 26.06 | Vigente | RTSPS; "usa TLS para RTSP cuando usas SRTP" |
| Guía de endurecimiento de Axis OS | Vigente | No expongas un dispositivo a internet; WS-Discovery apagado por defecto; RTSPS; 802.1X |

Mecanismos y sus normas:

| Mecanismo | Norma |
| --- | --- |
| Certificado X.509 por borde y mTLS | TLS 1.3 (RFC 8446) [M] |
| Alta y renovación de certificados | EST, RFC 7030 [V] |
| Tokens ligados al certificado | RFC 8705 [V] |
| Comandos firmados con protección de repetición | JWS [M]; RFC 9421 [V]; Message Expiry de MQTT [V] |
| ACL por dispositivo en el broker | El CN del certificado se usa como usuario [R] |
| Hora segura | NTS, RFC 8915 [V] |
| Firma de video | ONVIF Media Signing (Release Candidate, código MIT) [V] |

Clases de ataque para el registro de riesgos:

- RTSP u ONVIF expuestos a internet y credenciales por defecto.
- Credenciales de la cámara dentro de la URL RTSP, en logs o en eventos.
- Repetición de un comando PTZ, o ejecución tardía después de un corte.
- Eventos falsos desde un borde no autorizado.
- Cambio del reloj del borde para alterar el KPI de 2 min.
- Saturación del enlace: los clips o el video en vivo bloquean los eventos.
- Alteración de la evidencia.
- Fuga de privacidad por el video en vivo.
- Amplificación por WS-Discovery (UDP 3702) [R].
- API de control sin autenticación: go2rtc y Toxiproxy no la tienen por defecto [V].

### 4.7 Inyección de fallas

| Herramienta | Licencia y versión | Cómo se controla | Degrada UDP | Portabilidad | Conclusión |
| --- | --- | --- | --- | --- | --- |
| Toxiproxy (Shopify) | MIT, v2.13.0 (2026-10-14) [V] | API HTTP (puerto 8474) | **No.** Solo TCP [V] | Sin privilegios. Linux, macOS, WSL 2 y CI [M] | **Elegido** para todo enlace TCP |
| `tc netem` en un contenedor con `NET_ADMIN` | Kernel GPL-2.0 [M] | CLI `tc` | Sí | Solo Linux. En WSL 2 es un módulo [V]. Sin confirmar en GitHub Actions ni en macOS | Perfil opcional para UDP |
| `docker pause`, `docker kill`, `docker network disconnect` | Docker | CLI | Corte total | Donde hay acceso al socket | Reinicio del borde y corte duro |
| Pumba | Apache-2.0, 1.6.0 [V] | CLI con el socket de Docker | Sí | Linux. Sin soporte para Windows [V] | Descartado: el socket de Docker equivale a root |
| Comcast | Apache-2.0, sin releases desde 2015 [V] | CLI | Sí | Afecta al equipo, no al contenedor | Descartado |
| docker-tc | Sin licencia [V] | Etiquetas | Sí | Linux | Descartado |
| Chaos Mesh, LitmusChaos | Apache-2.0 [V] | Kubernetes | Sí | Kubernetes | Demasiado grandes |
| Filtro de fallas de Envoy | Apache-2.0 [M] | Configuración | No | Cualquiera | Solo HTTP |

Tóxicos de Toxiproxy: latencia, corte, ancho de banda, cierre lento, timeout, reinicio de la conexión, fragmentación y límite de datos [V].

Conclusión del área: las fallas a nivel de aplicación (duplicados, desorden, atraso, reloj con desfase, reinicio del borde, certificado vencido) se programan dentro del simulador. Toxiproxy cubre el enlace TCP. `netem` queda como perfil opcional.

### 4.8 Escenarios, pruebas y observabilidad

| Tema | Referencia | Uso en el simulador |
| --- | --- | --- |
| Formato de escenario | ASAM OpenSCENARIO: historia, acto, evento, acción y disparadores [V] | Toma la idea de "cuando X, entonces Y". No uses el XML. |
| Línea de tiempo | Escenarios de k6: nombre, ejecutor y `startTime` [V] | Escenarios con nombre y desfase de inicio. |
| Reloj virtual | `@sinonjs/fake-timers` (BSD-3, 15.4.0) [V]; Vitest lo usa [M] | El motor de escenarios corre con reloj falso en los tests. |
| Semilla | `pure-rand` (MIT, 8.4.2) [V] | Resultados repetibles. |
| Arnés de integración | Testcontainers para Node (MIT, 12.2.1), con `DockerComposeEnvironment` [V]. No tiene módulo de MediaMTX [V] | Tests de integración con Compose. |
| Video en el navegador | Playwright (Apache-2.0, 1.65.0) [V] | Comprueba `currentTime`, `getVideoPlaybackQuality()` y `getStats()` de WebRTC [M]. |
| Contrato de mensajes | AsyncAPI (`@asyncapi/parser` 3.6.6) [V]; Pact no menciona MQTT [V] | En un monorepo, los esquemas Zod compartidos son más simples. |
| Latencia de extremo a extremo | Filtro `qrencode` de FFmpeg 7.0 o superior [V] | Un código de tiempo dentro del video mide el atraso real. |
| Libro de verdad-terreno | Patrón propio [M] | NDJSON por evento. Se compara con lo que registró la aplicación. |

PRECAUCIÓN: Playwright usa `chrome-headless-shell` sin pantalla. Su soporte de H.264 no está confirmado [V]. Agrega una prueba canaria de códec y usa el canal `chrome` como respaldo.

## 5. Datos medidos en este repositorio

| Dato | Valor | Efecto |
| --- | --- | --- |
| Códec de los 10 videos [L] | H.264 High, 1280 × 720, 15 fps, 636 kbit/s (V09) | Sirve para RTSP sin recodificar. |
| Cuadros B [L] | V01: 279 de 375 cuadros. V09: 334 de 450 | **No sirve para WebRTC sin recodificar.** Genera una copia sin cuadros B y con GOP de 1 s. |
| Cuadros I [L] | 1 o 2 por archivo | Un espectador nuevo espera hasta 25 s por la imagen. Otro motivo para recodificar. |
| Anotaciones [L] | Cada `.json` tiene `zones`, `tracks`, `events` y `frames_data` | El simulador emite cada evento en el segundo exacto del clip. |
| Tipos de evento [L] | `sin_casco`, `sin_chaleco`, `ingreso_zona_restringida`, `interaccion_persona_vehiculo`, `uso_celular_zona_prohibida` (críticos) y `uso_celular` (no crítico) | Catálogo inicial del simulador. Coincide con TBD-02. |
| Motor de render [L] | `generador/engine.py`: cámara con posición, giro, inclinación y campo visual | Un PTZ real es posible con ese motor. |
| Equipo de desarrollo [L] | 20 núcleos, 31 GB de RAM, GPU integrada Intel, Docker 29.1.3, ffmpeg 6.1.1 | El equipo no tiene `numpy`: el motor Python corre solo en un contenedor. |
| Renderizador propio en TypeScript, prototipo [L] | 5,2 ms por cuadro a 1280 × 720. 4 cámaras a 15 fps con x264: cerca de 0,95 núcleos | Cumple el criterio de la Fase 0. Detalle en `04_mundo_3d.md`. |
| Motor Python en vivo [L] | 160 a 167 ms por cuadro | No alcanza 15 fps en un proceso. |
| Video en vivo actual [L] | `live.get.ts` entrega un MP4 fijo | Hoy no hay transmisión real. El PTZ solo cambia números en memoria. |

## 6. Selección recomendada

| Componente | Elección | Licencia | Alternativa | Motivo |
| --- | --- | --- | --- | --- |
| Modelo del mundo y escenarios | Código propio en TypeScript | Propio | — | Determinista, barato y con los mismos tipos de la aplicación |
| Render | Rasterizador propio por software en TypeScript, sin dependencias (decisión del 2026-11-12) | Propio | Three.js con headless-gl; `@napi-rs/canvas` | Medido: 4 cámaras con menos de 1 núcleo. Entrega la visibilidad de cada actor |
| Servidor RTSP de las cámaras | MediaMTX | MIT | go2rtc | API de control, Digest, RTSPS y publicación bajo demanda |
| Relé de medios en la nube | MediaMTX | MIT | go2rtc | WHIP de entrada, WHEP de salida y autenticación HTTP externa |
| Dispositivo ONVIF | Código propio en TypeScript, mínimo | Propio | onvif-go como comprobación | Ningún simulador abierto tiene PTZ, eventos y fallas juntos |
| Cliente ONVIF del borde | `onvif` (npm) | MIT | `onvif-zeep-async` en pruebas | Activo, con TypeScript y eventos |
| Control y eventos | MQTT 5 sobre TLS con mTLS | Norma OASIS | HTTPS + WebSocket; NATS | ARQ-19; guardar y reenviar; comando con expiración |
| Cliente MQTT | MQTT.js (`mqtt`) | MIT, 5.16.1 [V] | — | Cliente de referencia en Node |
| Broker MQTT local | Eclipse Mosquitto | EPL-2.0 / EDL-1.0 [M] | EMQX, NanoMQ | Liviano; ACL por certificado. **Sin comprobar en esta búsqueda** |
| Sobre de mensajes | CloudEvents 1.0 en JSON | Norma CNCF | — | `source` + `id` como llave única |
| Contrato | Esquemas Zod compartidos y un documento AsyncAPI 3.1 | — | Pact | Un solo equipo y un solo repositorio |
| Video en vivo | WebRTC: WHIP desde el borde y WHEP al navegador | RFC 9725; WHEP en borrador | SRT; RTSPS por TCP | Latencia baja y borde solo de salida |
| Evidencia | Miniatura primero; clip por HTTPS con reanudación (tus 1.0.0) y SHA-256 | Norma abierta | URL prefirmada multiparte | Cumple los 2 min con enlaces lentos |
| Fallas de red | Toxiproxy | MIT | `netem` (perfil Linux) | Sin privilegios y con API HTTP |
| Fallas de aplicación | Código propio del simulador | Propio | — | Duplicados, desorden, reloj y reinicio |
| Pruebas | Vitest con reloj falso; Testcontainers; Playwright opcional | MIT / Apache-2.0 | — | Sigue el patrón del repositorio (ADR 0014) |

## 7. Descartados

| Descartado | Motivo |
| --- | --- |
| CARLA, Isaac Sim, Unity, Unreal, Colosseum | Exigen GPU o están descontinuados |
| Mineflayer, MineRL, Malmo, ClassiCube | Dependen de recursos o del EULA de Mojang |
| Gazebo, Webots | Pesados y sin RTSP |
| Godot, Luanti | Tercer lenguaje, Xvfb y un proceso por cámara. Opción futura solo si se pide un mundo de vóxeles literal |
| Chromium sin pantalla para el render | Ruta de software en retiro e imagen de más de 1 GB |
| onvif_simple_server, onvif_srvd | GPL. Además son C y CGI |
| go2rtc como servidor principal | Sin Digest ni RTSPS; no expulsa una sesión |
| Sparkplug B | Pensado para telemetría de PLC |
| Túnel WireGuard hasta las cámaras | Une la zona de cámaras con la nube |
| Pumba, docker-tc, Comcast | Socket de Docker, sin licencia o sin mantenimiento |
| Chaos Mesh, LitmusChaos | Solo Kubernetes |

## 8. Riesgos técnicos identificados

| ID | Riesgo | Mitigación |
| --- | --- | --- |
| R-01 | El render en vivo de 4 cámaras a 720p y 15 fps usa demasiada CPU | La Fase 0 mide. Respaldo: clips, 640 × 360 a 10 fps y render solo con espectadores |
| R-02 | La red de la faena bloquea UDP de salida y WebRTC falla | ICE por TCP, TURN por TLS 443 o RTSPS por TCP. Pregunta a BHP Technology |
| R-03 | El dispositivo ONVIF propio se comporta distinto de una cámara real | 3 clientes independientes en el CI. Prueba con la cámara real cuando llegue el hardware |
| R-04 | El simulador se toma como evidencia de aceptación | Marca "Datos simulados" y texto de alcance en la consola y en cada presentación |
| R-05 | Las herramientas de fallas quedan con API abierta | Solo `127.0.0.1`, token y perfil de Compose separado |
| R-06 | El código del simulador llega a la imagen de producción | Paquete separado, `.dockerignore` y un test de estructura (regla 5.10) |
| R-07 | WHEP sigue en borrador y cambia | El relé (MediaMTX) lo aísla. El contrato propio usa `live-session` |
| R-08 | El broker MQTT administrado de la nube elegida no tiene QoS 2 ni sesiones largas | Diseña con QoS 1 e ID único. La cola está en el borde |
| R-09 | La cuarentena de pnpm bloquea versiones recientes (`onvif` 0.8.5) | Fija la versión anterior, o espera 7 días |
| R-10 | H.264 no funciona en el Chromium sin pantalla de Playwright | Prueba canaria y canal `chrome` |
| R-11 | El Perfil S se retira en marzo de 2027 y la cámara elegida solo lo declara | Exige los Perfiles T y M en la compra de las cámaras |

## 9. No verificado

- Todo consumo de CPU y de memoria: MediaMTX, x264 a 720p y 15 fps, y cada renderizador.
- Tamaño de las imágenes Docker, salvo MediaMTX.
- Three.js r187 sobre headless-gl, y los bindings de raylib para Node.
- Broker MQTT: Mosquitto, EMQX y NanoMQ no entraron en la búsqueda. Versión, licencia y ACL por certificado vienen de memoria.
- Compilación de FFmpeg con salida WHIP y con `libqrencode` en una imagen pública.
- `sch_netem` en los runners de GitHub y en Docker Desktop para macOS.
- H.264 en `chrome-headless-shell`.
- Efecto de la CSP estricta sobre WebRTC y sobre `hls.js`.
- Texto completo de IEC 62443 y numeración de secciones de NIST SP 800-82r3.
- Contenido de las especificaciones del Perfil V (solo para miembros).
- Conectores de Axis, Milestone y Genetec; precio de las herramientas comerciales.
- Identificadores CVE que aparecieron solo en resúmenes de búsqueda. No se citan en este archivo.
- La tabla de latencia de 4.3 viene de un solo blog.

## 10. Fuentes

RTSP y navegador:

- <https://github.com/bluenviron/mediamtx> y <https://mediamtx.org/docs> (autenticación, publicación bajo demanda, WebRTC, RTSP, métricas, subcarpeta)
- <https://github.com/AlexxIT/go2rtc>
- <https://gstreamer.freedesktop.org/releases>, <http://www.live555.com>, <https://ffmpeg.org/legal.html>
- <https://github.com/ZLMediaKit/ZLMediaKit>, <https://github.com/ossrs/srs>
- <https://caniuse.com/hevc>

ONVIF:

- <https://www.onvif.org/profiles/> (perfiles S, T, M y V; retiro del Perfil S)
- <https://www.onvif.org/specs/core/ONVIF-Core-Specification.pdf>
- <https://www.onvif.org/specs/2606/ONVIF-Streaming-Spec-v2606.pdf>
- <https://www.onvif.org/specs/2606/ONVIF-Uplink-Spec-v2606.pdf>
- <https://www.onvif.org/specs/stream/ONVIF-WebRTC-Spec.pdf>
- <https://www.onvif.org/specs/stream/ONVIF-MediaSigning-Spec.pdf>
- <https://www.onvif.org/profiles/conformance/device-test/>
- <https://github.com/0x524A/onvif-go>, <https://github.com/GyeongHoKim/onvif-simulator>, <https://github.com/roleoroleo/onvif_simple_server>, <https://github.com/BreeeZe/rpos>, <https://github.com/KoynovStas/onvif_srvd>, <https://github.com/daniela-hase/onvif-server>
- <https://github.com/agsh/onvif>, <https://github.com/openvideolibs/python-onvif-zeep-async>
- <https://help.axis.com/axis-os-hardening-guide>

Mundo y render:

- <https://github.com/olkham/IPyCam>, <https://github.com/10bedicu/mock-ptz-camera>
- <https://registry.npmjs.org/@napi-rs/canvas/latest>, <https://registry.npmjs.org/three/latest>, <https://github.com/stackgl/headless-gl>
- <https://github.com/raysan5/raylib>, <https://pypi.org/project/panda3d/>
- <https://docs.godotengine.org/en/stable/tutorials/animation/creating_movies.html>
- <https://github.com/luanti-org/luanti>, <https://github.com/PrismarineJS/prismarine-viewer>, <https://github.com/PrismarineJS/minecraft-assets>
- <https://gazebosim.org/api/sim/9/headless_rendering.html>, <https://github.com/carla-simulator/carla>, <https://github.com/isaac-sim/IsaacSim>
- <https://ffmpeg.org/ffmpeg-filters.html>

Protocolo y seguridad:

- <https://docs.oasis-open.org/mqtt/mqtt/v5.0/mqtt-v5.0.html>
- <https://github.com/cloudevents/spec/blob/main/cloudevents/spec.md>
- <https://www.asyncapi.com/docs/reference/specification/latest>
- <https://github.com/mqttjs/MQTT.js>
- <https://docs.nats.io/running-a-nats-service/configuration/leafnodes>
- <https://www.rfc-editor.org/rfc/rfc9725.html> (WHIP), <https://datatracker.ietf.org/doc/draft-ietf-wish-whep/> (WHEP)
- <https://datatracker.ietf.org/doc/draft-sharabayko-srt/>
- <https://tus.io/protocols/resumable-upload>
- <https://www.rfc-editor.org/rfc/rfc7030.html>, `rfc8705.html`, `rfc9449.html`, `rfc9421.html`, `rfc8915.html`
- <https://docs.aws.amazon.com/kinesisvideostreams-webrtc-dg/latest/devguide/kvswebrtc-how-it-works.html>
- <https://docs.aws.amazon.com/iot/latest/developerguide/mqtt.html>
- <https://learn.microsoft.com/en-us/azure/iot-edge/offline-capabilities>
- <https://csrc.nist.gov/pubs/sp/800/82/r3/final>, <https://csrc.nist.gov/pubs/ir/8259/r1/final>
- <https://www.etsi.org/deliver/etsi_en/303600_303699/303645/03.01.03_60/en_303645v030103p.pdf>
- <https://github.com/OWASP/IoT-Security-Verification-Standard-ISVS>

Fallas y pruebas:

- <https://github.com/Shopify/toxiproxy>
- <https://man7.org/linux/man-pages/man8/tc-netem.8.html>
- <https://github.com/alexei-led/pumba>, <https://github.com/tylertreat/comcast>, <https://chaos-mesh.org>
- <https://openscenario.asam.net>, <https://grafana.com/docs/k6>
- <https://node.testcontainers.org>, <https://playwright.dev/docs/browsers>
- <https://github.com/project-akri/akri>

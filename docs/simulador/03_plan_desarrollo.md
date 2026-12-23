# 03. Plan de desarrollo del simulador de borde y cámaras

> Confidencial. Uso interno bajo el NDA con GC-HUB SpA.

Estado: **las 11 fases (0 a 10) están hechas** (2026-11-13). Las decisiones base están en la sección 7. La evidencia previa está en `01_bap.md`. El protocolo está en `02_propuesta_protocolo_seguridad.md` y en el [ADR 0018](../adr/0018-protocolo-borde-nube.md). Lo que no se hizo y las decisiones abiertas están en la sección 8.

Estado de las fases (2026-11-13). Las pruebas se ejecutaron en el equipo de desarrollo, con Docker.

| Fase | Estado | Resultado | Verificación |
| --- | --- | --- | --- |
| 0. Pruebas de factibilidad | Hecha | S1 a S7 resueltas: renderizador, video, ONVIF, MQTT con mTLS, Toxiproxy y CSP. | S3: 5,4 a 8,6 ms por cuadro. S7: WHEP funciona sin cambiar la CSP. |
| 1. Mundo 3D en vivo | Hecha | Mundo, renderizador, 4 cámaras RTSP, consola, detector y libro. | 4 cámaras a 15 fps en tiempo real durante 60 s: 0 de 899 ticks perdidos. Node 0,56 núcleos. |
| 2. Contrato entre el borde y la nube | Hecha | `packages/edge-contract` y ADR 0018 (borrador v0). | 210 tests del contrato. |
| 3. Borde simulado | Hecha | MQTT 5 con mTLS, cola en disco, Will, comandos firmados y subida de evidencia. | Un corte de 150 s del broker entregó los 3 hallazgos en cola, con latencias de 153 s, 124 s y 98 s. La ACL rechaza el certificado de otro punto. |
| 4. Ingesta en la aplicación | Hecha | Modo `sim`: P1, P2 y P4 muestran los datos del borde. | 667 tests de la aplicación. Prueba `make sim-e2e`, casos a y b. |
| 5. ONVIF | Hecha | Un dispositivo ONVIF por cámara y un cliente ONVIF en el borde. RTSP con Digest. | 4 cámaras conectadas con Digest SHA-256. Comando PTZ firmado de extremo a extremo en 0,35 a 0,7 s. Evento `image_too_dark` al pasar a noche. RTSP: H.264 Constrained Baseline, primer cuadro en unos 2 s, 0,3 % de CPU sin lectores. |
| 6. Video en vivo y PTZ | Hecha | WebRTC por un relé de medios, PTZ y snapshots en P5 (ADR 0019, propuesta). | Chrome real: 1280 × 720 a 15 fps, primer cuadro en 2,3 s a 3,2 s. PTZ de 21° a 41° en 529 ms. Snapshots de las 4 cámaras. Sin cambio de CSP. |
| 7. Fallas y escenarios | Hecha, salvo `netem` | 24 fallas, 5 guiones, conciliación y la prueba `make sim-e2e`. | `scripts/sim-e2e.sh`: 52 aserciones pasadas, 0 fallidas. |
| 8. Seguridad y cierre | Hecha | 2 revisiones independientes y documentación. | Sin hallazgos críticos ni altos. 2 hallazgos medios en la aplicación, corregidos con tests de socket crudo. Los bajos están corregidos o en los ADR 0016 y 0018. |
| 9. Realismo del mundo | Hecha | Equipos, cuadrillas, relieve, textura y horizonte (`06_investigacion_faena.md`). | Mediana de 5,4 a 8,6 ms por cuadro a 1280 × 720 (Node 24), dentro del presupuesto de 9 ms. |
| 10. El mundo simulado como única fuente de datos | Hecha | Contrato v0.2. Faena de 10 puntos (4 con vida, 6 sin activar). Historial de 1 mes y evidencia bajo demanda con `evidence.fetch`. Almacén único en la aplicación y pantallas P1 a P9 calculadas desde él. Se eliminaron `fixtures/ola1`, el generador de ejemplo y el paquete de medios. `make dev` levanta todo. Ver `07_plan_fase10_fuente_unica.md`, `08_faena_e_historial.md` y `09_dato_a_origen.md`. | Arranque de los 10 bordes con la semilla en 0,9 s. 0,06 núcleos y 183 MiB en reposo con 4 mundos. `scripts/smoke-test.sh` contra el mundo simulado. `scripts/sim-e2e.sh` con los grupos nuevos h (recuadros contra la verdad-terreno) e i (origen del dato). |

Totales de tests (Fase 10, con las correcciones de la revisión de seguridad): contrato 338, aplicación 773, simulador 577. Lint y typecheck pasan en los 3 paquetes. Los totales de las fases anteriores eran: contrato 210, aplicación 667, simulador 439.

## 1. Qué es el simulador

El simulador es un "sitio simulado" dentro del monorepositorio. Reemplaza al hardware que hoy no existe: las cámaras, la red local del punto, el borde y el enlace.

Para la aplicación web es una **caja negra**. La aplicación solo ve lo que vería con un punto real:

- mensajes MQTT del borde (hallazgos, salud, telemetría y estado);
- video en vivo bajo demanda en el relé de medios;
- evidencia (miniatura y clip) por HTTPS.

Dentro de la caja, el simulador tiene cámaras que hablan RTSP y ONVIF reales. Un borde simulado las consume con clientes reales. Cuando llegue una cámara física, el mismo borde simulado se puede conectar a ella.

| El simulador valida | El simulador no valida |
| --- | --- |
| El protocolo entre el borde y la nube y su seguridad | La precisión de la IA (KPI-12, KPI-13) |
| La integración RTSP y ONVIF (video, PTZ y eventos de cámara) | La óptica, el zoom y la visión nocturna reales |
| La factibilidad del video en "tiempo real" y su latencia | El ancho de banda real de la faena |
| La reacción de la aplicación ante fallas | El consumo de energía y la capacidad del borde real (TBD-11) |
| Los flujos de las pantallas P1 a P9 con datos que cambian | La aceptación del servicio (ACE-04) |

ADVERTENCIA: el simulador no es evidencia de aceptación. Toda pantalla y toda presentación que lo use muestra la marca "Datos simulados" (ADR 0011).

## 2. Arquitectura

```text
                  SIMULADOR (perfil de Compose "sim")                         APLICACIÓN
┌───────────────────────────────────────────────────────────────────┐
│  Consola web ──▶ API de control                                   │
│                    │                                              │
│  Mundo y escenarios (actores, zonas, reloj, semilla)              │
│     │ verdad-terreno             │ cuadros                        │
│     ▼                            ▼                                │
│  Borde simulado            Cámaras virtuales                      │
│   · cliente ONVIF  ◀─ONVIF── · dispositivo ONVIF (TypeScript)     │
│   · lector RTSP    ◀─RTSP─── · MediaMTX del sitio ◀─ ffmpeg       │
│   · detector simulado                                             │
│   · cola en disco                                                 │
│   · cliente MQTT ─────────┐                                       │
│   · publicador de video ──┼──┐                                    │
│   · subida de evidencia ──┼──┼──┐                                 │
└───────────────────────────┼──┼──┼─────────────────────────────────┘
                            ▼  ▼  ▼
                         Toxiproxy (enlace: corte, latencia, ancho de banda)
                            │  │  │
              ┌─────────────┘  │  └───────────────┐
              ▼                ▼                  ▼
        Broker MQTT      Relé de medios     Nuxt: recepción
              │           (MediaMTX)        de evidencia (HTTPS)
              ▼                │                  │
        Nuxt: ingesta          ▼                  ▼
              └──────▶ Torre de Control (P1 a P9) en el navegador
```

### 2.1 Componentes

| Componente | Tecnología | Función |
| --- | --- | --- |
| Mundo y escenarios | TypeScript propio | Actores, vehículos, zonas y cámaras con posición. Reloj virtual y semilla. Produce la verdad-terreno. |
| Renderizador | TypeScript propio, sin dependencias (`04_mundo_3d.md`) | Vista 3D de cajas en vivo, con PTZ real. Entrega también el recuadro y la visibilidad de cada actor. |
| Cámara virtual: video | MediaMTX del sitio (MIT) | Una ruta RTSP por cámara, con Digest. Publicación bajo demanda. |
| Cámara virtual: ONVIF | TypeScript propio | Device, Media2, PTZ, eventos pull-point y Digest. Una instancia por cámara. |
| Borde simulado | TypeScript propio, `onvif` y `mqtt` (npm) | Hace lo que hará el borde real en I1 y en I2, sin IA. |
| Detector simulado | TypeScript propio | Lee la verdad-terreno del mundo y crea los hallazgos. Ocupa el lugar del modelo de IA. |
| API de control y consola | TypeScript propio | Agrega cámaras, mueve actores, lanza eventos y fallas, y carga escenarios. |
| Libro de verdad-terreno | NDJSON | Registra cada evento enviado. Se compara con lo que guardó la aplicación. |
| Enlace | Toxiproxy (MIT) | Corte, latencia, ancho de banda y reinicio de conexiones TCP. |
| Broker MQTT | Mosquitto 2.1.2 | MQTT 5, mTLS y ACL por punto. |
| Relé de medios | MediaMTX (MIT) | Recibe el video del borde y lo entrega al navegador por WHEP. |
| Ingesta | Plugin de Nitro en `apps/web` | Lee MQTT, valida con Zod y actualiza el estado de la Torre de Control HSS en memoria. |

### 2.2 Ubicación en el repositorio

```text
apps/simulator/            Paquete TypeScript (Node 24): mundo, cámaras, borde y consola
  src/world/               Modelo del mundo, actores, zonas, reloj y semilla
  src/scenario/            Formato y motor de escenarios
  src/render/              Rasterizador por software y codificador PNG
  src/onvif/               Dispositivos ONVIF simulados
  src/detector/            Detector simulado (verdad-terreno)
  src/ledger/              Libro de verdad-terreno
  src/evidence/            Miniatura y clip
  src/runtime/             Simulación en tiempo real y publicadores de video
  src/edge/                Borde simulado: cliente ONVIF, cola, MQTT, video en vivo y evidencia
  src/faults/              Fallas de aplicación, guiones, conciliación y cliente de Toxiproxy
  src/control/             API de control
  console/                 Consola web
  scenarios/               Escenarios en JSON
  guiones/                 Guiones de fallas en JSON
packages/edge-contract/    Esquemas Zod y documento AsyncAPI de I2. Lo usan `web` y `simulator`
infra/compose.sim.yaml     Servicios del simulador (perfil "sim")
infra/sim/                 Configuración de MediaMTX y del broker; script de la CA de desarrollo
docs/simulador/            Este plan, el BAP y el protocolo
```

- Desde la Fase 10, `make dev` levanta la aplicación junto con el mundo simulado. `make sim` levanta solo el simulador (ADR 0020).
- El simulador no entra en la imagen de producción.

### 2.3 Modos de datos de la aplicación

| Modo | Fuente | Uso |
| --- | --- | --- |
| `mock` (retirado en la Fase 10, ADR 0020) | `fixtures/ola1` en memoria | Ya no existe |
| Mundo simulado (único modo desde la Fase 10) | Semilla de historial del simulador y mensajes del borde simulado, guardados en SQL Server (ADR 0025) y leídos desde un almacén en memoria | Desarrollo, integración, fallas y presentaciones. Los tests de la aplicación usan `fixtures/seed` |
| Real (futuro) | Borde real y Azure SQL Database | La base de datos está definida en el ADR 0025. El borde real queda pendiente |

El mundo simulado usa el mismo camino de ingesta que usará el borde real. Solo cambia quién está al otro lado.

## 3. Capacidades

### 3.1 Cámaras

- Agregar y quitar una cámara en un punto, con posición, altura, orientación y campo visual.
- 4 cámaras por punto, como el diseño real: `PTZ-1`, `PTZ-2`, `PTZ-3` y `TOP`.
- Control PTZ por ONVIF: movimiento continuo, absoluto, parada, estado y presets.
- Video por RTSP con Digest. Flujo H.264 de 1280 × 720 a 15 fps, sin cuadros B.
- Eventos de cámara por ONVIF: pérdida de video, manipulación, imagen oscura o borrosa y preset alcanzado.

### 3.2 Hallazgos

El detector simulado emite los 6 tipos que ya usan los videos y los fixtures:

| Tipo | Severidad |
| --- | --- |
| `sin_casco` | Crítico |
| `sin_chaleco` | Crítico |
| `ingreso_zona_restringida` | Crítico |
| `interaccion_persona_vehiculo` | Crítico |
| `uso_celular_zona_prohibida` | Crítico |
| `uso_celular` | No crítico |

Cada hallazgo lleva cámara, zona, hora de captura, recuadros, miniatura y clip. No lleva identificadores de personas (PR-1, PR-6).

### 3.3 Catálogo de fallas

| Falla | Cómo se produce | Qué debe mostrar la aplicación |
| --- | --- | --- |
| Cámara caída | El simulador detiene el publicador y el dispositivo ONVIF | Cámara fuera de línea en P5; incidencia `camera`; reporte de disponibilidad (VIS-12) |
| Video congelado o con pocos FPS | El publicador repite un cuadro o baja la tasa | Salud degradada de la cámara |
| Manipulación, polvo o noche | Evento ONVIF de imagen | Evento de salud de la cámara |
| Reinicio del borde | El proceso del borde se detiene y arranca | Mensaje Will; punto "sin enlace"; reenvío de la cola al volver |
| Corte del enlace | Toxiproxy corta las conexiones | Punto "sin enlace"; hallazgos con entrega tardía; zonas en `pending_delivery` |
| Latencia, ancho de banda bajo o reinicios de conexión | Tóxicos de Toxiproxy | "Enlace insuficiente" en el video en vivo (409); latencia del enlace en P4 |
| Pérdida y jitter en UDP | `netem` (perfil opcional, solo Linux) | Calidad del video en vivo |
| Eventos duplicados, en desorden o atrasados | El borde simulado altera el envío | Sin duplicados en P2; huecos registrados (DAT-08) |
| Reloj con desfase | El borde suma un desfase a sus horas | Alarma de desfase; KPI-15 no se altera |
| Certificado vencido, revocado o de otro punto | Certificados de prueba | Conexión rechazada y evento de seguridad |
| Comando PTZ repetido o vencido | El simulador reenvía un comando | El borde lo rechaza; la auditoría lo registra |
| Evidencia alterada | El borde cambia 1 byte del clip | La nube rechaza el clip |
| Batería baja o sin sol | Telemetría del escenario | Incidencia `energy` |
| Mensaje malformado o muy grande | El simulador envía un mensaje inválido | Rechazo, registro y sin caída del servidor |

### 3.4 Escenarios

Un escenario es un archivo JSON validado con Zod: semilla, escala de tiempo, puntos, cámaras, actores, línea de tiempo y resultados esperados.

- Cada acción tiene `at` (segundo) o `when` (condición).
- El motor usa un reloj y una semilla inyectados. En los tests corre con reloj falso.
- El mismo archivo sirve para una presentación y para un test automático.

## 4. Enfoque de presentación para usuarios

Problema: el usuario ve una Torre de Control con datos que no vienen de una faena. Sin contexto, no distingue qué es real.

| Opción | Descripción | Ventaja | Desventaja |
| --- | --- | --- | --- |
| A. Dos ventanas | A la izquierda, la consola del simulador con el mapa del frente. A la derecha, la Torre de Control. El presentador causa un evento y el público ve el efecto. | Muestra causa y efecto. Fácil de entender. | Depende de la habilidad del presentador. |
| B. Escenarios guiados | Guiones cortos con semilla fija. Ejemplos: "Turno normal", "Ingreso a zona de exclusión", "Corte de enlace de 10 min" y "Cámara caída". | Repetible. Tiempo controlado. Es también un test. | Menos libertad para las preguntas del público. |
| C. Video grabado | Grabación de un escenario. | Sin riesgo técnico. | No demuestra el sistema en vivo. |

Recomendación: **B sobre A, con C como respaldo.** El presentador ejecuta escenarios guiados y usa la consola para responder preguntas.

Reglas de la presentación:

1. La marca "Datos simulados" y la franja de privacidad están siempre visibles.
2. Empieza con la tabla de la sección 1: qué valida y qué no valida el simulador.
3. No presentes una cifra del simulador como desempeño de la IA ni como dato de la faena.
4. Usa la latencia medida solo como dato del método de medición (TBD-10).
5. Las figuras son formas geométricas sin rasgos. No uses video real (`AGENTS.md` §6).

Decisión del usuario (SIM-U6, 2026-11-12): la consola del simulador se muestra al cliente en la etapa inicial, para que vea cómo quedaría el sistema.

## 5. Fases

El usuario decidió el 2026-11-12 que el mundo 3D va primero (SIM-U1). El tamaño es una estimación del autor, en días de trabajo de una persona con un agente. No es un compromiso.

### Fase 0. Pruebas de factibilidad (1 a 2 días, en paralelo con la Fase 1)

| Prueba | Pregunta | Estado |
| --- | --- | --- |
| S3. Renderizador en vivo | ¿Qué opción dibuja 4 cámaras a 720p y 15 fps con menos de 2 núcleos? | **Hecha.** Rasterizador propio en TypeScript: cerca de 0,95 núcleos en el prototipo (`04_mundo_3d.md`). |
| S1. Ruta de video | ¿El video del mundo llega a Chrome por MediaMTX y WHEP en menos de 1 s? | **Hecha.** WebRTC hasta Chrome: 1280 × 720 a 15 fps, primer cuadro en 2,3 s a 3,2 s. |
| S4. ONVIF mínimo | ¿El cliente `onvif` (npm) lee perfiles, mueve el PTZ y recibe un evento de un dispositivo propio? | **Hecha.** 4 cámaras conectadas con Digest SHA-256. |
| S5. MQTT | ¿El broker acepta mTLS, MQTT 5 y ACL por certificado? | **Hecha.** MQTT 5 con mTLS 1.3. La ACL rechaza el certificado de otro punto. |
| S6. Fallas | ¿Toxiproxy corta y limita MQTT y RTSP por TCP en Linux y en WSL 2? | **Hecha** para TCP con Toxiproxy 2.13.0. El perfil `netem` para UDP no se hizo. |
| S7. CSP | ¿WHEP funciona con la CSP actual? | **Hecha.** WHEP funciona sin cambiar la CSP. |

Entregables: resultados en `04_mundo_3d.md` y en los ADR 0016 (simulador en el monorepositorio) y 0017 (renderizador propio en TypeScript).

### Fase 1. Mundo 3D en vivo (6 días)

Detalle en `04_mundo_3d.md`, sección 10.

- M1: paquete `apps/simulator` con el modelo del mundo y el renderizador.
- M2: 4 cámaras del punto P-01 por RTSP, con MediaMTX, en el perfil `sim` de Compose. `make sim`.
- M3: consola web con mapa, vista de cámaras, PTZ, acciones, ambiente y escenarios.
- M4: detector simulado, libro de verdad-terreno, clip y miniatura.

**Hito 1:** el presentador pone una cámara en el mapa, quita el casco a un trabajador y ve el hallazgo con su evidencia en la consola. El video llega por RTSP.

### Fase 2. Contrato entre el borde y la nube (2 días)

- `packages/edge-contract`: esquemas Zod estrictos de cada mensaje, tipos y documento AsyncAPI.
- ADR 0018: protocolo I2 y mecanismos de seguridad. Parte del borrador de `02_propuesta_protocolo_seguridad.md`.
- Script de desarrollo: CA y certificados de prueba, fuera de git.
- Tests: entradas inválidas de cada esquema (`AGENTS.md` §9).

### Fase 3. Borde simulado (3 días)

- Cliente MQTT con mTLS, estado con mensaje Will, hallazgos, salud, telemetría y cola en disco.
- El borde toma los hallazgos del detector simulado de la Fase 1.
- API de control en `127.0.0.1`, con token.
- Verificación: tests con reloj falso. Un escenario produce siempre los mismos mensajes con la misma semilla.

### Fase 4. Ingesta en la aplicación (3 días)

- `infra/compose.sim.yaml`: broker MQTT y Toxiproxy.
- Plugin de Nitro: se conecta al broker, valida, descarta duplicados y actualiza el estado de la Torre de Control HSS.
- Modo `sim`: P1, P2 y P4 muestran los datos del borde simulado. El SSE existente los entrega.
- Cálculo de la latencia (KPI-15) con las 3 horas del mensaje.
- Verificación: test de conciliación. Lo que envió el simulador es igual a lo que registró la aplicación, con corte de enlace incluido.

**Hito 2:** un hallazgo del mundo 3D aparece en la Torre de Control. Un corte de enlace cambia el punto a "sin enlace". Al volver, los hallazgos llegan marcados como tardíos.

### Fase 5. ONVIF (3 días)

- Dispositivo ONVIF propio por cámara: Device, Media2, PTZ, eventos y Digest. RTSP con Digest en MediaMTX.
- El PTZ de ONVIF mueve la cámara del mundo 3D.
- El borde simulado lee las cámaras: perfiles, URI del flujo, estado del video y eventos.
- Verificación: 2 clientes independientes leen el dispositivo ONVIF en el CI. `ffprobe` lee cada ruta RTSP.

### Fase 6. Video en vivo y PTZ de extremo a extremo (4 días)

- Relé de medios. El borde publica bajo demanda con el comando `live.start`.
- `live-session` entrega una URL de WHEP y un token corto. El relé valida contra Nuxt y corta a los 300 s.
- PTZ: el comando firmado va por MQTT, el borde lo ejecuta por ONVIF y la posición vuelve a P5.
- ADR 0019: video en vivo por WebRTC y efecto en la CSP.
- Verificación: latencia de extremo a extremo medida con la hora de la imagen. Auditoría de cada sesión y de cada comando.

**Hito 3:** un usuario abre el video en vivo de una cámara simulada en P5, mueve el PTZ y ve el cambio en la imagen.

### Fase 7. Fallas y escenarios (3 días)

- Catálogo de la sección 3.3 completo, desde la consola y desde los escenarios.
- 4 escenarios guiados para la presentación (sección 4).
- Informe de conciliación: faltantes, duplicados, atrasados y en desorden.
- Perfil opcional `netem` para UDP.
- Verificación: cada falla tiene un test que comprueba la reacción de la aplicación.

### Fase 8. Seguridad y cierre (2 días)

- Tests de seguridad de la sección 8 del protocolo: borde no autorizado, certificado vencido, repetición de comandos y evidencia alterada.
- Revisión de seguridad completa (`AGENTS.md` §5.10).
- Documentación: `README.md`, `AGENTS.md` (comandos y glosario) y guía de uso del simulador.
- Medición del tráfico por hallazgo y por sesión en vivo. Sirve como dato de método para TBD-09 y ENT-10.

**Hito 4:** el catálogo de fallas y las pruebas de seguridad están completos.

### Fase 9. Realismo del mundo: faena, equipos y paisaje (pedido del usuario, 2026-11-12)

Objetivo: que el mundo se parezca más a un frente de trabajo real de la minería en Chile, sin subir el consumo de recursos.

1. **Investigación.** Cómo es un frente de este tipo: equipos y maquinaria, cantidad de personas por cuadrilla, tipos de vehículos, relieve y paisaje del norte de Chile. Usa fuentes públicas y consultas genéricas. Una imagen satelital pública sirve solo como referencia.
2. **Componentes nuevos.** Agrega al mundo los elementos que faltan y que aportan valor a la simulación. La investigación define la lista.
3. **Formas y texturas.** Mejora la forma de cada equipo, de las personas y del terreno, y agrega textura al paisaje.
4. **Validación completa.** Tests, medición de CPU, revisión visual de cada cámara y de la consola, y prueba de la integración con la aplicación.

Reglas de la fase:

- El criterio de rendimiento no cambia: 4 cámaras a 1280 × 720 y 15 fps con menos de 2 núcleos, y cerca de 0 sin lectores.
- Sin dependencias nuevas de render. Sin GPU.
- ADVERTENCIA: no agregues al repositorio imágenes satelitales ni fotos reales de la faena (`AGENTS.md` §6). Las personas siguen sin rasgos y sin identificadores.
- El resultado de la investigación queda en `docs/simulador/06_investigacion_faena.md`.

**Hito 5:** el mundo muestra un frente con equipos, cuadrillas y relieve verosímiles, y el rendimiento cumple el criterio.

Total estimado: 27 a 28 días de trabajo, más la Fase 9.

## 6. Reglas de construcción

1. Cada fase es una rama y un pull request (`AGENTS.md` §4.1). Usa el plan mode para cada fase.
2. Cada fase que toca autenticación, validación, secretos, CI o contenedores pasa por la revisión de seguridad (§5.10).
3. Cada dependencia nueva se justifica (§7). Las imágenes usan tag y digest.
4. El simulador y sus herramientas escuchan solo en `127.0.0.1`. Su API de control exige un token.
5. El simulador no entra en la imagen de producción. Un test de estructura lo comprueba.
6. Ningún secreto en el código. El script de la CA de desarrollo escribe fuera de git.
7. El servidor de Nuxt solo llama a URLs de la configuración: broker y relé (§5.8).
8. Sin video ni imágenes reales (§6). Sin datos de personas (`01_principios.md`).
9. Sin herramientas GPL dentro del producto. Una herramienta GPL solo se usa como contenedor de prueba, con aviso al usuario.

## 7. Decisiones

Decididas (2026-11-12):

| ID | Decisión | Resultado |
| --- | --- | --- |
| SIM-U1 | Orden de las fases | El mundo 3D va primero (usuario). |
| SIM-U2 | Lenguaje del simulador | TypeScript. El motor Python es unas 30 veces más lento (`04_mundo_3d.md`, sección 2). |
| SIM-U3 | Renderizador en vivo | Rasterizador propio por software, sin dependencias (medición). |
| SIM-U4 | Paquete compartido `packages/edge-contract` | Aprobado (usuario). Cambia `pnpm-workspace.yaml` y el Dockerfile de `web`. |
| SIM-U6 | Consola del simulador | Se muestra al cliente en la etapa inicial (usuario). |
| SIM-U7 | Empezar la Fase 0 y descargar MediaMTX, un broker MQTT y Toxiproxy | Aprobado (usuario). |

Abiertas:

| ID | Decisión | Recomendación |
| --- | --- | --- |
| SIM-U5 | Broker local | Mosquitto 2.1.2 pasó la prueba S5 y es el que se usa. Falta que el usuario lo confirme. |
| SIM-U8 | Destino de los videos pregrabados de `infra/ola1-media` | Resuelta en la Fase 10: se eliminó el paquete de medios. Toda imagen sale del borde (ADR 0020). |

Las decisiones que dependen de BHP están en la sección 9 de `02_propuesta_protocolo_seguridad.md`.

## 8. Estado final y pendientes

### 8.1 Qué está hecho

- Mundo 3D con 4 cámaras por punto, PTZ y 4 ambientes (`04_mundo_3d.md`).
- Video RTSP (H.264 Constrained Baseline, 1280 × 720, 15 fps) y dispositivos ONVIF con Digest SHA-256.
- Borde simulado con MQTT 5 sobre TLS 1.3 con mTLS, cola en disco, comandos firmados y evidencia por HTTPS.
- Modo `sim` de la aplicación: P1, P2, P4 y P5 con datos del borde, video en vivo por WebRTC, PTZ y snapshots.
- Catálogo de 24 fallas, 5 guiones y conciliación en la consola.
- Prueba `make sim-e2e` con 52 aserciones.
- Revisión de seguridad con 2 revisores independientes. Los hallazgos medios están corregidos.
- Guía de uso: `05_guia_de_uso.md`.

### 8.2 Qué NO está hecho

| Tema | Estado |
| --- | --- |
| Pérdida y jitter de UDP con `netem` | No hecho. Las fallas de enlace usan solo TCP. |
| WS-Discovery | No hecho. El borde usa un registro estático de cámaras. |
| Conformidad ONVIF | Probada con 2 bibliotecas cliente. No se usó la herramienta de pruebas oficial. |
| Firma del manifiesto de evidencia y de `cfg/*` | No hecho. Los protegen mTLS y la ACL. |
| Token de subida | Un solo token para todos los bordes. |
| Subida reanudable (tus) | No hecho. La subida es un `PUT` simple. |
| Video del borde al relé | RTSP por TCP dentro de la red de Compose. WHIP, SRT y TURN no se probaron. |
| Certificados | Sin alta, rotación ni revocación. Los certificados de desarrollo duran 30 días. |
| Base de datos | SQL Server (ADR 0025). El estado del modo `sim` se guarda ahí y se lee desde un almacén en memoria. |
| Polígonos de zona | El borde los recibe y los guarda. El mundo simulado no los aplica. |
| Tipos de hallazgo nuevos de `06_investigacion_faena.md` | No construidos. |
| Límites visuales del mundo | Listados en `04_mundo_3d.md`, sección 4.1. Un ejemplo: la plataforma no tiene vegetación. |
| CI de GitHub | No se ejecutó para esta rama: no se hizo `git push`. |
| Evidencia de aceptación | El simulador no la da. No mide la precisión de la IA ni la red real. |

### 8.3 Decisiones abiertas

| ID | Decisión | Quién decide |
| --- | --- | --- |
| SIM-U5 | Confirmar Mosquitto como broker local. | Usuario |
| SIM-U8 | Resuelta (Fase 10): el paquete de medios de `infra/ola1-media` se eliminó. | — |
| SIM-D1 | Tráfico de salida de la red de BHP (solo TCP 443, UDP, proxy con inspección TLS). | BHP Technology |
| SIM-D2 | Broker MQTT de producción: administrado o propio (TBD-12). | GC-HUB y BHP |
| SIM-D3 | Quién opera la CA y si el borde tiene TPM. | GC-HUB y BHP |
| SIM-D4 | Anonimización del video en vivo (TBD-04). | BHP Data Privacy |
| SIM-D5 | Perfiles ONVIF y funciones de la cámara elegida. | GC-HUB (BOM) |
| SIM-D6 | Tamaño de la cola del borde y qué se descarta primero. | GC-HUB |
| SIM-D7 | Seguir el Perfil V de ONVIF cuando sea final. | GC-HUB |
| SIM-D8 | Nivel objetivo de IEC 62443 y modelo de zonas. | BHP y GC-HUB |
| INT-02 | Aprobación del contrato borde–nube para producción (ADR 0018). | BHP Technology |

El ADR 0018, sección "Lo que falta para producción", agrega estas decisiones:

- Alta, renovación y revocación de certificados (EST).
- Firma del manifiesto de evidencia y de `cfg/*`.
- Subida reanudable y credencial por cámara.
- Hora autenticada (NTS).
- Cola máxima del borde con hardware real.

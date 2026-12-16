# 0036. API de entrada del borde: `hss-edge` recibe los datos de la percepción por HTTP local

- Estado: Propuesta (borrador v1). Implementada en desarrollo con el mundo simulado (2026-12-15). Falta la respuesta del equipo de percepción y la prueba con cámaras reales.
- Fecha: 2026-12-14
- Relacionado: [0018](0018-protocolo-borde-nube.md) (protocolo borde–nube), [0027](0027-valkey-y-licencias-del-nucleo.md) (núcleo GC-HUB), [0028](0028-actualizacion-del-borde.md) (actualización del borde), [0033](0033-borde-real-hss-edge-sobre-camera-lab.md) (borde real).
- Detalle: [`docs/borde/07_api-de-entrada.md`](../borde/07_api-de-entrada.md)

## Contexto

El borde real tiene 2 partes. La percepción conecta las cámaras, anonimiza y detecta. `hss-edge` habla con la nube: contrato borde–nube, cola en disco, reenvío después de un corte y certificados.

Hasta la etapa 3 del ADR 0033, `hss-edge` lee el banco de `camera-lab` por consulta periódica (`GET` a `127.0.0.1`). Ese diseño tiene 3 límites:

- `hss-edge` depende de la forma interna de `camera-lab`. Otro sensor necesita otra fuente.
- La consulta periódica pierde datos entre 2 lecturas: el recuadro del evento, la confianza y el fin del evento no llegan.
- La API del banco no tiene autenticación (riesgo del ADR 0033).

El equipo acordó (reunión del 2026-12-14) definir un contrato de API para la componente de comunicaciones del borde. La percepción entrega sus datos con una estructura fija. La gestión de reenvíos y de certificados queda en un solo lugar.

BHP pidió además un mapa de calor del movimiento de personas. El dato de origen es la posición de cada persona detectada, sin identidad.

## Decisión

1. `hss-edge` tiene una fuente nueva, `api` (`HSS_EDGE_SOURCE=api`). Con ella, `hss-edge` escucha HTTP con JSON y la percepción envía sus datos.
2. La especificación es un documento OpenAPI 3.1 dentro del paquete: `apps/edge/src/hss_edge/api/openapi.json`. El servidor valida cada cuerpo con los esquemas de ese mismo archivo.
3. La API recibe: eventos (con recuadros, confianza, posición y fin), la foto del evento, muestras de personas por cámara, el estado de cada cámara con el estado de la anonimización, y métricas de la percepción.
4. `hss-edge` convierte cada dato al contrato borde–nube vigente (revisión 2.1). El contrato no cambia.
5. Cada llamada exige un token Bearer (`HSS_EDGE_API_TOKEN`, 32 a 512 caracteres). `hss-edge` lo compara en tiempo constante.
6. `hss-edge` escucha en `127.0.0.1` por defecto. Otra dirección exige `HSS_EDGE_API_ALLOW_NON_LOOPBACK=1`, solo para desarrollo.
7. Toda petición es un dato no confiable: objetos estrictos, tamaño máximo de cabeceras y de cuerpo, plazo por petición, tope de conexiones, límite de tasa por cámara y tope en cada cola. Un error lleva códigos, nunca el valor recibido.
8. El evento lleva un ID propio de la percepción. Ese ID hace el envío idempotente: un reintento no crea otro hallazgo.
9. La foto falla cerrada: `hss-edge` la acepta solo si la cámara informó la anonimización activa sin cortes desde antes de la captura del evento. Sin esa prueba, el hallazgo sale sin foto.
10. El número de seguimiento de una persona es opcional y efímero. Vive solo en la memoria de `hss-edge`, dentro de 1 período. No llega al contrato, al disco ni a un log.
11. Movimiento de personas: `hss-edge` agrega las muestras por celda y por período (segundos de presencia y entradas a la celda). **El dato no sale del borde.** El envío a la nube necesita otro ADR (ver "Pendiente").
12. La fuente `api` usa la librería estándar de Python (`http.server`) y `jsonschema`, que ya es dependencia. No hay dependencias nuevas.
13. En desarrollo, `make edge SOURCE=api` levanta `hss-edge` con esta fuente como punto `P-11` y publica el puerto solo en `127.0.0.1:8780` del equipo. Un emisor de ejemplo (`apps/edge/dev/api_sender`) envía los datos de la cámara virtual `p01-pan1`.
14. El simulador entrega la verdad del cuadro actual en `GET /truth/<cámara>/latest`, con la posición en el suelo de cada persona. Usa el token `SIM_TRUTH_TOKEN`. Solo desarrollo.
15. La fuente `camera-lab` sigue vigente. Las 2 fuentes conviven hasta que la percepción use la API.

## Alternativas descartadas

- **Broker MQTT local entre la percepción y `hss-edge`**: agrega un proceso más en el equipo, con su configuración y sus credenciales. La foto necesita otro canal.
- **Socket Unix en un volumen compartido**: no necesita puerto ni token de red. Es más difícil de probar desde otro contenedor y desde `curl`. Queda como opción para el equipo real.
- **gRPC**: exige una dependencia nueva en `hss-edge` y en la percepción.
- **Seguir con la consulta periódica**: mantiene los 3 límites del contexto.
- **Que la percepción hable directo con la nube**: duplica el contrato, la cola y los certificados.

## Consecuencias

- La percepción no conoce MQTT, certificados ni la cola. Solo envía HTTP local.
- Otro sensor puede usar la misma API.
- El evento trae recuadro, confianza y fin. Eso cierra 2 decisiones abiertas del ADR 0033 (confianza fija en 0,5 y evento sin fin) cuando la percepción use la API.
- `hss-edge` deja de ser solo cliente: ahora tiene una entrada de red. Es superficie de ataque nueva en el equipo del punto.
- El token es un secreto compartido entre 2 procesos del mismo equipo. Va por HTTP sin TLS: sirve solo en `127.0.0.1` o dentro del equipo.
- `hss-edge` no puede comprobar la anonimización. Confía en la declaración de la percepción, igual que con el banco de `camera-lab`.
- La foto llega después del evento. Si la foto no llega, el hallazgo queda sin imagen.
- Riesgo aceptado: un proceso local sin token puede ocupar conexiones más rápido de lo que la percepción muestra su token. El servidor reemplaza la conexión más antigua sin token, y una percepción con conexión persistente no pierde su lugar. El control completo es del sistema operativo: un socket Unix con permisos de archivo.
- Riesgo aceptado: un informe de cámara que el esquema rechaza no corta la prueba de anonimización. La exposición máxima es 30 s, igual al plazo de vigencia de un informe.
- Riesgo aceptado: `hss-edge` corta la prueba de anonimización si el reloj del equipo salta más de 2 s entre 2 peticiones. Varios saltos menores seguidos no la cortan.
- Límite conocido: si la prueba de anonimización se corta después de la salida del hallazgo con el anuncio de la foto, la nube espera un archivo que no llega.
- Riesgo aceptado de desarrollo: el puerto escucha en todas las interfaces del contenedor. Otros contenedores de la red `site` lo alcanzan; el token es el control.
- Riesgo aceptado de desarrollo: el emisor de ejemplo tiene el token de la verdad del simulador, igual que el contenedor de `camera-lab` (ADR 0033).
- El borrador fija nombres y formatos antes de la respuesta del equipo de percepción. La versión `v1` puede cambiar.

## Pendiente

- Respuesta del equipo de percepción al borrador: formatos, frecuencia de las muestras y qué posición puede entregar.
- Clip de evidencia: la ruta responde 501. `hss-edge` aún no sube clips.
- Movimiento hacia la nube: mensaje nuevo del contrato, tabla y capa de P3. Necesita un ADR de privacidad: el principio PR-1 dice "No muestres, cuentes ni ordenes personas". Falta definir el umbral mínimo para no mostrar la ruta de 1 sola persona.
- Relación con el ADR 0034: la fuente `camera-lab` ya envía a la nube `observations.occupancy`, una grilla de conteos por celda del cuadro, y P5 la muestra como mapa de calor. La fuente `api` no envía ese campo: su movimiento sigue en el borde. Falta decidir si la fuente `api` llena `occupancy` con sus muestras, o si el movimiento en metros es un mensaje aparte. La decisión de privacidad del ADR 0034 está pendiente y aplica a las 2 opciones.
- Relación con el ADR 0035: desde ese ADR, la subida de evidencia presenta el certificado del punto, también con la fuente `api`. El ambiente DEV de AKS acepta solo datos simulados o video de banco de prueba. La fuente `api` no tiene una guarda técnica para eso: la regla es de operación, hasta que exista un ambiente con el IdP corporativo.
- Equipo real: decidir entre `127.0.0.1` con token y socket Unix; un usuario del sistema por proceso; cómo se entrega y se rota el token.
- Proyección de la imagen al suelo: la API acepta metros, pero alguien debe calibrar cada cámara.
- Vehículos: la API recibe sus recuadros y aún no los usa.

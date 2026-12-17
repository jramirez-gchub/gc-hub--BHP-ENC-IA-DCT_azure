# 0034. Hallazgos por episodio, recorrido anónimo del episodio y mapa de calor de ocupación

- Estado: Propuesta. Implementada en desarrollo (2026-12-15). La decisión de privacidad espera validación con el dueño de la torre y con el cliente antes de usarse en producción.
- Fecha: 2026-12-15
- Relacionado: [0018](0018-protocolo-borde-nube.md) (protocolo borde–nube), [0033](0033-borde-real-hss-edge-sobre-camera-lab.md) (borde real `hss-edge`), [0024](0024-camaras-por-rol.md) (cámaras por rol), [0020](0020-fuente-unica-de-datos-y-almacen.md) (almacén de la torre)

## Contexto

El borde real (`hss-edge` sobre `camera-lab`, ADR 0033) mostró un problema con las cámaras del banco. `camera-lab` vuelve a armar una alarma de casco o de chaleco cada 1 s mientras la persona sigue sin el elemento, y el seguidor de personas renumera a la gente cuando la pierde de vista. La torre recibía 1 hallazgo por alarma: la misma persona sin casco producía decenas de hallazgos, cada uno con «Clip de 0 s», y la lista de P2 se llenaba de repetidos.

El contrato (ADR 0018) decía hasta ahora que ningún mensaje lleva identificador de persona ni de seguimiento, y que ningún mensaje lleva una posición en el cuadro más allá de los recuadros del hallazgo. Dos funciones nuevas piden relajar esa regla de forma acotada: mostrar por dónde anduvo la persona durante el episodio, y mostrar dónde se concentra la gente en el punto.

El dueño del producto decidió las 3 cosas siguientes el 2026-12-15. La decisión de privacidad no está validada con quien manda sobre la torre ni con el cliente, ni con revisión legal.

## Decisión

### A. Un hallazgo por episodio de incumplimiento de una persona

Un episodio empieza cuando una persona aparece sin casco (o sin chaleco) y termina cuando deja de incumplir o sale de la vista. El borde envía:

1. `finding` con `status: "open"` al empezar el episodio. La torre lo crea y lo muestra «en curso».
2. El mismo `findingId` con `status: "closed"` y `closedAt` al terminar. La torre toma solo `closedAt` y el recorrido (ADR 0018, `applyFinding`).

Reglas del borde (`apps/edge/src/hss_edge/episodes.py`; el número de la persona vive solo en memoria):

| Regla | Valor |
|---|---|
| Una alarma de la misma persona dentro de este tiempo desde que se vio por última vez se une al episodio | 8 s |
| El episodio termina si la persona queda en regla durante | 5 s |
| El episodio termina si la persona no se ve durante | 15 s |
| Largo máximo de un episodio (se cierra y empieza otro) | 4 h |
| Una persona renumerada se une al episodio si su recuadro se solapa (IoU) con el último al menos | 0,3 |
| …o si el punto de los pies está a menos de | 0,6 × la altura del recuadro |
| Episodios abiertos a la vez (sobre el tope, el borde cae al modo antiguo: un hallazgo por evento) | 100 |

Solo los tipos `no_helmet` y `no_vest` con número de persona usan episodios. Los demás tipos (zona restringida, celular, proximidad) y los eventos sin número de persona siguen como antes: un hallazgo cerrado por evento. El borde guarda los episodios abiertos en `episodes.json` (sin números de persona) para retomarlos tras un reinicio; los que llevan más de 15 s sin verse se cierran al arrancar.

### B. El hallazgo lleva el recorrido de esa persona, solo durante el episodio y sin identificador

`finding.path` (opcional): hasta 600 puntos `{at, x, y}` en píxeles del cuadro del hallazgo (el punto de los pies). Va en el mensaje de cierre. Cada punto se afina por reducción a la mitad cuando se llena, y el último punto siempre es la última posición vista.

- El recorrido existe solo entre el inicio y el fin del episodio. No hay recorrido de una persona fuera del incumplimiento.
- Ningún mensaje lleva identificador de persona ni número de seguimiento. El recorrido pertenece al hallazgo, no a una persona. Dos hallazgos de la misma persona no se pueden unir desde la nube.
- La nube lo guarda normalizado (fracciones del cuadro, 4 decimales) en `tower.finding.path` y lo muestra con el botón «Recorrido» sobre la evidencia.

### C. Mapa de calor de ocupación anónimo

`observations.occupancy` (opcional): una grilla de conteos por celda (hasta 64 × 64, cada celda de 0 a 10.000.000) de una cámara y un período. El borde usa 32 × 10 sobre el cuadro de la panorámica. Cuenta cuántas veces hubo una persona con los pies en cada celda durante el período, incluidas las personas sin número de seguimiento y las que cumplen las reglas.

- Sin identificadores, sin recorridos, sin tiempos por persona. Con 5 min por período y celdas de ~40 × 72 px de un cuadro de 1280 × 720, no se puede reconstruir la ruta de una persona desde las grillas.
- Va en la primera zona observada de la cámara (una sola vez por período y cámara).
- La PTZ no tiene mapa de calor: su vista se mueve, y una celda del cuadro no es un lugar. El borde no manda su grilla, y la Torre no muestra la de un borde anterior.
- La nube guarda `tower.observation_period.occupancy` (JSON) y suma las grillas del rango en `GET /api/tower/points/:id/occupancy?hours=` (1 a 48 h). P5 muestra la tarjeta «Mapa de calor» sobre el último snapshot de la cámara.

### Qué no cambia

- `track_id` y cualquier número de persona viven solo en la memoria del borde: nunca en un mensaje, un registro, un archivo, un `repr` ni la base de datos. Una prueba del borde y una del contrato lo revisan.
- Las imágenes siguen anonimizadas en el borde. Los recuadros siguen siendo los del hallazgo.
- Los campos nuevos son opcionales: un borde antiguo y el simulador siguen válidos. `CONTRACT_REVISION` sigue en `2.1`: el cambio es aditivo, igual que los campos de carga de `telemetry`.

## Razonamiento de privacidad

- El recorrido de la persona de un hallazgo ya es información del hallazgo: la imagen anonimizada muestra a esa persona en esa posición. Lo nuevo es que muestra *por dónde llegó*. Se limita al episodio y al incumplimiento que motivó el hallazgo, y no lleva identificador, para que no sirva para seguir a una persona a lo largo del turno.
- El mapa de calor es un conteo agregado por celda y período. Es un dato de uso del espacio, no de personas.
- Ningún campo nuevo permite reconocer a una persona entre mensajes. Un nombre de campo como `person`, `track`, `worker` o `rut` sigue prohibido en el esquema JSON (prueba `json-schema.spec.ts`); `path` y `occupancy` son las dos excepciones documentadas en `messages.ts` e `inventory.ts`.

## Pendiente antes de producción

1. **Validar con el dueño de la torre y con el cliente** que el recorrido anónimo por episodio y el mapa de calor se pueden usar, y para qué fin.
2. **Revisión legal** según la ley chilena de protección de datos personales (Ley 19.628 y su reforma, Ley 21.719). Las preguntas abiertas son si un recorrido sin identificador sigue siendo dato personal cuando se asocia a una imagen, y qué plazo de retención corresponde (hoy el recorrido vive con el hallazgo: DAT-05).
3. Un interruptor por punto en la configuración del borde para dejar de enviar `path` y `occupancy` sin cambiar el contrato. No está hecho: hoy se apaga quitando el código o actualizando el borde.
4. Probar el seguimiento de episodios con cámaras reales: el tiempo de unión (8 s) y los umbrales de IoU se ajustaron con el banco, no con una faena.

## Consecuencias

- La lista de P2 muestra un hallazgo por episodio. El texto «Clip de 0 s» se reemplaza por «Sin casco durante 4 min 12 s» (cerrado) o «en curso desde 13:05» (abierto).
- Migración `0005_episode_path_occupancy` en la base: 2 columnas JSON nulas (`finding.path`, `observation_period.occupancy`). Sin cambio para los datos existentes.
- La nube guarda en memoria hasta 48 h y 3.000 grillas por punto; la base guarda todas.
- Si la validación dice que no, se quitan los campos del borde y de la interfaz; las columnas quedan nulas.

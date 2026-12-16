# 2. Mapa de `camera-lab` al contrato borde–nube

Este documento define cómo `hss-edge` convierte la salida del banco de `camera-lab` en mensajes del contrato (`packages/edge-contract`, versión 2, revisión 2.1).

Estado: `hss-edge` implementa el mapa de `finding`, `observations`, evidencia, estado y salud de cámara (fuente `camera-lab`, etapa 3). `make edge-e2e` lo prueba de extremo a extremo con el doble ([documento 5](05_integracion-camera-lab-con-doble.md)). La sección 2.7 es diseño. Las notas "Implementación" marcan dónde el código difiere de este mapa.

Regla: cada valor que `camera-lab` no entrega tiene un valor provisional declarado. Un valor provisional no es una medida.

## 2.1 Evento → `finding`

Fuente: `GET /api/epp/eventos`, más `GET /api/observations` para el recuadro y `GET /api/status` para la resolución. Para un evento de la PTZ, `hss-edge` lee las mismas rutas de la cámara con el prefijo `/ptz` (`/ptz/api/observations`, `/ptz/api/status`): cada cámara tiene su cuadro, sus personas y su interruptor de dibujos.

| Campo de `finding` | Origen en `camera-lab` | Brecha y valor provisional |
| --- | --- | --- |
| `findingId` | UUID versión 5 del punto y del `id` del evento | Sin brecha. Un reintento produce el mismo id |
| `eventTypeId` | `kind`, por la tabla 2.2 | `vehiculo` no tiene tipo en el contrato |
| `severity` | No existe en el evento | Provisional: tabla fija. En producción viene de `cfg/rules` |
| `pointId` | No existe | Configuración de `hss-edge` (`P-11` en desarrollo) |
| `cameraId` | `camera` es el rol local (`panorama`, `ptz`) | `hss-edge` traduce el rol con el `inventory`: `P-11-PAN-1`, `P-11-PTZ-1`. Un rol sin cámara en el `inventory` no sale |
| `zoneId` | `zone` es el nombre de la zona, o `null` | Implementación: `hss-edge` no escribe en el banco. Una zona del banco corresponde a una zona del `inventory` si su nombre es igual al `zoneId` o al nombre de esa zona. En desarrollo, el contenedor de `camera-lab` crea al iniciar las zonas `Z-P11-EXC` y `Z-P11-CEL` (zonas del simulador proyectadas a la imagen) y `Z-P11-MON` (cuadro completo, sin marcas) |
| `capturedAt` | `t` (segundos de reloj) | Sin brecha |
| `confidence` | No existe. La fuente `visionkit` informa 1.0 siempre y el banco lo anula | Provisional: 0.5. Decisión abierta en el ADR 0033 |
| `condition` | No existe | Provisional: `normal` |
| `frame` | `resolution` del estado de la cámara del evento | Sin brecha. La panorámica es de 5120 × 1520 y está rotada; la PTZ es de 2592 × 1944 y no está rotada. Los recuadros salen en el cuadro mostrado |
| `boxes` | El evento no trae recuadro | `hss-edge` une el evento con la persona de `GET /api/observations` de la misma cámara que tiene el mismo número de seguimiento. Los números de 2 cámaras no se comparan. Si la persona ya no está, la lista va vacía |
| `anonymized`, `anonymizedAt` | El banco publica solo cuadros que pasaron el filtro | Verdadero solo con el anonimizador real. Ver 2.6 |
| `evidence.thumbnail` | `GET /api/epp/eventos/{id}.jpg`: SHA-256 y tamaño | La foto trae los dibujos del banco (recuadros, estado de EPP y número de seguimiento) si nadie los apagó. `hss-edge` sube la foto solo si el estado de la cámara del evento (`/api/status` o `/ptz/api/status`) informa `overlays` en `false` desde antes del evento (ADR 0033) |
| `evidence.clip` | No existe | `null` |
| `status`, `closedAt` | El evento no tiene fin | Provisional: 1 solo mensaje, `closed`, con `closedAt` igual a `capturedAt` |
| `modelVersion` | No existe | Versión de la fuente. Con el doble: `visionkit-standin-0.2.0` |

El número de seguimiento (`track_id`) se usa solo en la memoria de `hss-edge`. El contrato rechaza `trackId` y `personId`.

La nube crea el hallazgo solo si el punto tiene una zona para la cámara. El `inventory` de `P-11` debe declarar al menos 1 zona.

## 2.2 Tipos de evento

| `kind` de `camera-lab` | `eventTypeId` del contrato | Nota |
| --- | --- | --- |
| `casco` | `no_helmet` | |
| `chaleco` | `no_vest` | |
| `zona` | `restricted_zone_entry` | |
| `celular` | `phone_in_prohibited_zone` | El evento existe solo dentro de una zona con la marca `phone` |
| `proximidad` | `person_vehicle_proximity` | Necesita el módulo `vehiculos` y una fuente de vehículos |
| `vehiculo` | Sin equivalente | `hss-edge` lo descarta y lo cuenta |
| Sin equivalente | `phone_use` | `camera-lab` no tiene un evento de celular fuera de zona |

## 2.3 Personas → `observations`

`observations` es el denominador del cumplimiento EPP. `camera-lab` no lo calcula.

- Fuente: `GET /api/observations` de cada cámara (`/ptz/api/observations` para la PTZ), leído a intervalos fijos. Cada cámara se cuenta aparte y envía su propia grilla de ocupación.
- Por cada zona y cada período, `hss-edge` cuenta: personas con los pies dentro de la zona, personas con casco y chaleco, sin casco y sin chaleco.
- Implementación: las zonas observadas son las zonas `monitoring` del `inventory` que activan `no_helmet` o `no_vest`. Cada una cubre el cuadro completo: falta la proyección de metros a la imagen (brecha 9).
- El punto de prueba es el centro del borde inferior del recuadro, igual que en `camera-lab`.
- Brecha: el contrato exige `zoneId`. Una persona fuera de toda zona no entra en ningún conteo. Decisión abierta en el ADR 0033.
- Brecha: un estado `unknown` de casco o chaleco no es cumplimiento ni incumplimiento. Falta definir cómo se cuenta.
- `condition` es provisional (`normal`). `dataGap` es `true` si el banco no entregó personas durante el período por una falla.

## 2.4 Evidencia

1. `hss-edge` publica el manifiesto (`evt/evidence`) con el SHA-256 y el tamaño de la foto.
2. `hss-edge` sube la foto: `PUT /api/edge/v1/evidence/{findingId}/thumbnail`, con `Authorization: Bearer`, `X-Content-SHA256` y `X-Point-Id`.
3. Límite del contrato: 1 MiB por miniatura. Las fotos del experimento pesaron entre 45 kB y 90 kB.

No hay clip. Diseño: el comando `evidence.fetch` de tipo `clip` responde `not_found`. Implementación: `hss-edge` no se suscribe a comandos hasta la etapa 4.

## 2.5 Estado, inventario y salud

| Mensaje | Origen |
| --- | --- |
| `state` | `hss-edge`: versión propia, `bootId`, cámaras en línea (de `GET /api/status`) y tamaño de la cola |
| `inventory` | Configuración de `hss-edge`: punto, cámaras con su posición y zonas. `camera-lab` no conoce el punto |
| `evt/health` de cámara | `state` de `GET /api/status`: `live` es `ok`; `no_signal` o `disconnected` es `down` con `video_loss`. Implementación: también `down` si la anonimización no está activa o si el banco no responde |
| `evt/health` del borde | `GET /api/health`: GPU, disco y llave de licencia. Una llave vencida deja al banco sin video. Implementación: `hss-edge` solo registra el estado de la licencia en su log; no envía este mensaje |
| `tel` | `hss-edge` (cola, reloj) y `GET /api/health` (temperatura en Jetson). Batería y energía: `null`, no hay fuente |

## 2.6 Anonimización

- El contrato fija `anonymized: true` y `anonymizedAt: 'edge'`. La nube no revisa la imagen.
- Con `visionkit` real, el banco no publica un cuadro sin anonimizar (falla cerrada).
- ADVERTENCIA: con el doble, ningún cuadro está anonimizado. El doble exige una variable de guarda y estampa un aviso. Úsalo solo con video simulado.
- Implementación: `hss-edge` sube la foto solo si el banco informó la anonimización activa para la cámara, sin cortes, desde antes del evento. Si no, el hallazgo va sin imagen y la cámara queda offline.
- Límite: el doble informa la anonimización como activa. Solo su variable de guarda lo detiene (ADR 0033, pendiente).
- SUPUESTO: `visionkit` tapa solo rostros. TBD-04 (anonimización irreversible) sigue sin resolver.

## 2.7 Nube → borde (etapa 4, sin implementar)

| Mensaje del contrato | Entrada de `camera-lab` | Brecha |
| --- | --- | --- |
| `cfg/zones` (polígonos en metros) | `PUT /api/epp/zonas` (polígonos normalizados sobre la imagen) | Proyección de metros a imagen. Necesita el marco de coordenadas y la calibración |
| `cfg/rules` | Ajustes de `epp_zonas` | Sin mapa definido |
| `cmd/snapshot` | `GET /api/frame.jpg` | Ninguna conocida |
| `cmd/ptz` (grados, presets) | `POST /api/ptz/control` (grados; `GotoPreset` ONVIF). Hecho en la rama `feat/ptz-control-manual` de `camera-lab` y en `apps/edge/src/hss_edge/ptz.py` (ADR 0033, decisión 13) | La conversión de grados no está medida en la PTZ real; los presets ONVIF no están probados |
| `cmd/live.start` | Solo MJPEG local | Falta una salida RTSP anonimizada |
| `cfg/release` | Instalador manual | Sin actualización remota |

## 2.8 Lista de brechas

1. Confianza del hallazgo.
2. Condición de luz.
3. Recuadro dentro del evento.
4. Id de zona dentro del evento.
5. Fin del evento.
6. Clip de evidencia.
7. Tipo `phone_use` y evento `vehiculo`.
8. Observaciones fuera de zona y estado `unknown`.
9. Proyección de zonas de metros a imagen.
10. Video en vivo anonimizado.
11. PTZ en grados y presets (resuelta en desarrollo; falta medir la conversión de grados y probar los presets en la PTZ real).
12. 2 panorámicas y 2 a 3 PTZ por punto.

Las brechas 3, 4, 5 y 10 se resuelven mejor dentro de `camera-lab`. Van como propuestas a su mantenedor.

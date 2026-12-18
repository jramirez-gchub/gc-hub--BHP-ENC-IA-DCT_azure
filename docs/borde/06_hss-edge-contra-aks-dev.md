# `hss-edge` de la oficina contra el ambiente DEV de AKS

Este documento explica cómo conectar un `hss-edge` que corre en la oficina con el ambiente DEV de AKS (`gchub-dev`). La decisión está en el [ADR 0035](../adr/0035-exposicion-del-borde-en-aks-dev.md). La preparación del ambiente está en [`infra-azure/README.md`](../../infra-azure/README.md), sección "Borde fuera del clúster".

Estado al 2026-12-17: Propuesta. `P-11` está conectado al ambiente DEV (MQTT, subida y video). Es el único punto del ambiente: el mundo simulado no corre en AKS ([ADR 0038](../adr/0038-dev-en-aks-sin-mundo-simulado.md)).

ADVERTENCIA: el puerto 8554 del video no tiene TLS. Una persona en la ruta de red puede leer o cambiar el video. Usa solo video de banco de prueba: el doble de `visionkit` con la cámara virtual del simulador, o una cámara del banco que nunca muestra personas reales (ADR 0035, decisión 7). No muestres personas reales en este ambiente: el IdP de prueba acepta cualquier usuario (ADR 0032).

## Puertos

Los 3 puertos están en `EDGE_HOST` (por ejemplo `gchub-dev-edge.westus2.cloudapp.azure.com`). Solo responden a las IP de `EDGE_ALLOWED_CIDRS`. Desde otra red, la conexión termina por timeout.

| Puerto | Uso | Variable de `hss-edge` |
| --- | --- | --- |
| TCP 8883 | MQTT 5 con TLS mutuo | `HSS_EDGE_MQTT_URL=mqtts://<EDGE_HOST>:8883` |
| TCP 8443 | Subida de evidencia y de snapshots | `HSS_EDGE_UPLOAD_URL=https://<EDGE_HOST>:8443` |
| TCP 8554 | Publicación RTSP del video en vivo | `HSS_EDGE_LIVE_RELAY_URL=rtsp://<EDGE_HOST>:8554` y `HSS_EDGE_ALLOW_PLAIN_RTSP=test-bench-video` |

## Archivos del equipo

| Archivo | Origen | Uso |
| --- | --- | --- |
| `P-11/ca.crt`, `P-11/client.crt`, `P-11/client.key` | PKI de desarrollo, en el clúster | `HSS_EDGE_TLS_DIR`. El mismo certificado sirve para MQTT y para la subida |
| `P-11/cmd-signing.pub` | PKI de desarrollo | Verificación de los comandos firmados de la nube |
| `edge-upload-ca.pem` | Key Vault, certificado `gchub-dev-edge-tls` | `HSS_EDGE_UPLOAD_CA_FILE` |
| `upload-token` | Key Vault, secreto `sim-edge-upload-token` | Valor de `HSS_EDGE_UPLOAD_TOKEN` |

Los pasos para copiar esos archivos están en `infra-azure/README.md`.

## Modos de prueba

1. Fuente `fake`: solo el canal MQTT. El punto aparece en la Torre de Control con 1 cámara en línea, sin hallazgos ni video. Variables: `HSS_EDGE_SOURCE=fake` y `HSS_EDGE_ALLOW_FAKE_SOURCE=1`. La subida y el video no se activan con esta fuente.
2. Fuente `camera-lab` con el doble de `visionkit`: los 3 canales. El doble necesita el video y la verdad del simulador. El ambiente DEV de AKS no tiene simulador: el banco usa el simulador del equipo de la oficina (`make up`, documento 5). Sin `HSS_EDGE_ALLOW_PLAIN_RTSP=test-bench-video`, `hss-edge` no inicia con un relé fuera de la red local.

## Comprobaciones

1. Desde la oficina, MQTT con el certificado del punto:

   ```bash
   openssl s_client -connect <EDGE_HOST>:8883 -cert P-11/client.crt -key P-11/client.key \
     -CAfile P-11/ca.crt -verify_hostname <EDGE_HOST> </dev/null
   ```

   Resultado esperado: `Verify return code: 0 (ok)`.
2. Desde la oficina, la subida sin certificado de cliente no pasa del TLS:

   ```bash
   curl --cacert edge-upload-ca.pem -X PUT https://<EDGE_HOST>:8443/api/edge/v1/snapshots/00000000-0000-0000-0000-000000000000
   ```

   Resultado esperado: NGINX responde 400 (`No required SSL certificate was sent`).
3. Con el certificado de `P-11` y la cabecera `X-Point-Id: P-02`, la subida responde 403.
4. Con el certificado de `P-11`, la ruta `/login` responde 404.
5. Desde otra red, `nc -vz -w 5 <EDGE_HOST> 8883`, `8443` y `8554` terminan por timeout.
6. El log de `hss-edge` muestra `"mqtt connected"`, y `P-11` aparece en la Torre de Control.

## Riesgos

- El video y el token de `live.start` pasan en claro por el puerto 8554. Una persona en la ruta de red puede leer o cambiar los cuadros (ADR 0035).
- Si la carpeta de `P-11` se pierde, el certificado sirve hasta su fin. La PKI no tiene lista de revocación.
- La PKI dura 30 días y cada juego nuevo cambia la CA. Después de cada renovación, copia otra vez la carpeta de `P-11`.
- El token de subida es compartido por todos los bordes del ambiente (ADR 0018). El gateway exige además el certificado del punto.

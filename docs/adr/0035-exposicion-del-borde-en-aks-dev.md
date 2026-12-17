# 0035. Puertos del borde en el ambiente DEV de AKS, solo desde la oficina

- Estado: Propuesta. Solo para el ambiente DEV (ADR 0032). Modificada por [0038](0038-dev-en-aks-sin-mundo-simulado.md): la PKI emite solo `P-11`. No cambia el PoV de BHP (ADR 0030).
- Fecha: 2026-12-16
- Relacionado: [0018](0018-protocolo-borde-nube.md) (protocolo borde–nube), [0019](0019-video-en-vivo-por-webrtc-y-rele.md) (video en vivo), [0030](0030-nombres-de-bases-de-datos-y-aks.md) (PoV de BHP), [0032](0032-ambiente-dev-con-simulacion-en-aks.md) (ambiente DEV en AKS), [0033](0033-borde-real-hss-edge-sobre-camera-lab.md) (borde real `hss-edge`).

## Contexto

El equipo quiere conectar un `hss-edge` que corre en la oficina con el ambiente DEV de AKS. El punto de prueba es `P-11` (ADR 0033).

Hasta ahora, los bordes del ambiente DEV son los del mundo simulado. Corren dentro del clúster y llegan a la nube por el pod `link`. Ningún puerto del borde tiene entrada desde fuera del clúster.

El borde usa 3 canales hacia la nube:

| Canal | Protocolo | Credencial |
| --- | --- | --- |
| Eventos, comandos y configuración | MQTT 5 con TLS mutuo, puerto 8883 | Certificado del punto, de la PKI del simulador. La ACL de Mosquitto limita cada certificado a sus temas |
| Subida de evidencia y de snapshots | HTTPS | Token Bearer compartido (riesgo aceptado del ADR 0018) |
| Publicación del video en vivo | RTSP, puerto 8554 | Token de la sesión `live.start`, que `web` comprueba con el hook del relé |

`web` corre con `nuxt dev` en HTTP, en el puerto 3100. `hss-edge` exige HTTPS para la subida (`HSS_EDGE_UPLOAD_URL`).

## Decisión

1. Una IP pública estática nueva, `gchub-dev-edge-pip`, con una etiqueta DNS de Azure (por defecto `gchub-dev-edge`). Su nombre DNS es `EDGE_HOST`. `bootstrap-keyvault.sh` la crea.
2. 3 Services `LoadBalancer` usan esa IP (`infra-azure/k8s/base/edge-exposure.yaml`):

   | Service | Puerto | Destino |
   | --- | --- | --- |
   | `edge-mqtt` | TCP 8883 | Pod `mqtt` |
   | `edge-upload` | TCP 8443 | Pod nuevo `edge-gateway` |
   | `edge-rtsp` | TCP 8554 | Pod `media-relay` |

3. Solo `EDGE_ALLOWED_CIDRS` llega a los 3 puertos, con 2 controles:
   - `loadBalancerSourceRanges` en cada Service (regla del NSG de Azure).
   - Un `ipBlock` en la NetworkPolicy de cada pod. `externalTrafficPolicy: Local` mantiene la IP de origen.
4. `EDGE_ALLOWED_CIDRS` es una variable separada de `ALLOWED_CIDRS`. La oficina del borde no llega a la interfaz. Una persona de `ALLOWED_CIDRS` no llega a los puertos del borde. `render.py` acepta como máximo 4 rangos públicos, de `/29` o más angostos en IPv4 y de `/64` o más angostos en IPv6. Un rango privado abriría los puertos a pods o a la VNet. Valor inicial: la IP de la oficina, como `/32`. El valor está en el grupo de variables `gchub-aks-dev`, no en el repositorio.
5. `edge-gateway` es NGINX 1.30 sin privilegios (`nginxinc/nginx-unprivileged`, tag y digest fijos). Escucha en 8443 con TLS y reenvía a `cloud-web:3100`. Controles:
   - Certificado TLS `gchub-dev-edge-tls` de Key Vault, autofirmado, para `EDGE_HOST`. El borde lo confía con `HSS_EDGE_UPLOAD_CA_FILE`.
   - TLS mutuo: exige un certificado de cliente firmado por la CA de la PKI del simulador. El pod monta solo la parte pública de la CA (`sim-pki/broker/ca.crt`).
   - El CN del certificado debe ser un ID de punto y debe ser igual a la cabecera `X-Point-Id`. Si no, responde 403.
   - Solo pasan `PUT /api/edge/v1/evidence/<uuid>/thumbnail` y `PUT /api/edge/v1/snapshots/<uuid>`. Otra ruta responde 404.
   - Borra las cabeceras `Forwarded` y `X-Forwarded-*` del cliente. Límite del cuerpo: 1 MiB, igual que los handlers de `web`.
   - Por punto: 8 conexiones abiertas y 10 peticiones por segundo como máximo (ráfaga de 20). Sobre el límite responde 429, y `hss-edge` reintenta. `/tmp` tiene un tope de 64 MiB.
   - `web` sigue comprobando el token Bearer (`requireEdgeUploader`).
6. `hss-edge` presenta su certificado de punto (`client.crt` y `client.key` de `HSS_EDGE_TLS_DIR`) también en la subida HTTPS. Un servidor que no pide certificado de cliente lo ignora: el punto TLS de desarrollo de Compose (`edge-upload`) no cambia.
7. `hss-edge` no publica RTSP hacia un relé fuera de la red local sin `HSS_EDGE_ALLOW_PLAIN_RTSP=test-bench-video`. Un nombre de 1 etiqueta que empieza con una letra (`media-relay`) o una IP privada es red local. Un número sin puntos (`336294972`, `0x140b845c`) no es un nombre: la librería de C lo lee como una IP, que puede ser pública. Una IPv6 cuenta como red local solo si es `fc00::/7`, `fe80::/10` o `::1`: 6to4 y NAT64 llevan una IPv4 pública. Riesgo aceptado: un nombre de 1 etiqueta puede resolver a una IP pública por los dominios de búsqueda de `resolv.conf`. `hss-edge` no resuelve el nombre para comprobarlo. La persona que configura el borde declara así que el video es de banco de prueba. `hss-edge` no puede comprobarlo: no distingue el doble de `visionkit` del paquete real (ADR 0033), ni una escena armada de una escena con personas.
   - Video de banco de prueba: el video simulado (el doble de `visionkit` con la cámara virtual del simulador), o el de una cámara del banco de la oficina que nunca muestra personas reales: una escena armada, maniquíes o una zona vacía.
   - Una cámara física del banco no usa la imagen `gchub-camera-lab:dev`. Esa imagen trae `ffmpeg` con avisos altos y críticos, y el ADR 0033 acepta ese riesgo solo con la cámara virtual. La cámara física necesita un `camera-lab` con `ffmpeg` corregido y con `visionkit` real como anonimizador. El doble de `visionkit` no sirve: sin la verdad del simulador entrega solo cuadros negros.
   - Cambio del 2026-12-16: el valor anterior era `simulated-video-only`. Una configuración con ese valor ya no inicia.
8. La PKI del simulador emite también el certificado de `P-11` (`PKI_POINTS`). El certificado del broker agrega `EDGE_HOST` a su SAN (`PKI_BROKER_EXTRA_DNS`). Un juego sin ese nombre se emite otra vez completo, con una CA nueva, y `deploy.sh` reinicia `mqtt`, `simulator`, `web` y `edge-gateway`.
9. Una persona copia la carpeta de `P-11` al equipo de la oficina (`infra-azure/README.md`). El pipeline no la copia.

## Riesgos aceptados

- **RTSP sin TLS por internet.** El puerto 8554 recibe el video y el token de `live.start` en claro. Una persona en la ruta de red entre la oficina y Azure puede:
  - leer el video;
  - cambiar los cuadros: la Torre de Control muestra después ese video como el de `P-11`, con la etiqueta "Datos reales" del punto real;
  - publicar con el token antes que el borde. El relé acepta 1 solo publicador por token y no permite la lectura por RTSP (`relayDecision`, `apps/web/layers/tower/server/edge/video.ts`).

  Se acepta solo con video de banco de prueba (decisión 7): el video simulado, o una cámara del banco que nunca muestra personas reales. La fuente `fake` no publica video. El control técnico es el interruptor de la decisión 7, que depende de la persona que configura el borde. El interruptor no resuelve DNS: un nombre de 1 etiqueta (un alias de `/etc/hosts` o un sufijo DNS de la oficina) o una IP privada con NAT hacia internet cuentan como red local, y el borde publica sin el interruptor. Video real necesita RTSPS (ADR 0030) y un ambiente apto para datos reales.
- **Sin datos reales.** El ambiente DEV usa el IdP de prueba (ADR 0032). Una cámara que muestra personas reales las mostraría a cualquier usuario de prueba. Esta decisión no cambia esa regla.
- **PKI de desarrollo.** Los certificados duran 30 días. Cada juego nuevo cambia la CA: la persona copia otra vez la carpeta de `P-11`. La PKI no tiene lista de revocación: una carpeta de `P-11` copiada sin permiso sirve hasta el fin del certificado o hasta un juego nuevo.
- **Imagen nueva de terceros.** El pipeline escanea con Grype solo las imágenes que construye (`web` y `simulator`). La imagen de NGINX no se escanea en el pipeline.
- **Clúster.** El clúster DEV tiene la API pública, sin lista de IP, y no usa Entra ID (`aadProfile` vacío, cuentas locales activas). Esta decisión no lo cambia.

## Alternativas descartadas

- Túnel (Tailscale, WireGuard): evita la IP pública, pero agrega una dependencia y un ADR de red. Queda para un ambiente con datos reales.
- Publicar `web` en 8443 sin gateway: `nuxt dev` no tiene TLS, y toda la aplicación quedaría expuesta a la oficina.
- Usar el Ingress de App Routing para la subida: escucha solo en 80 y 443, y su lista de IP es la de las personas.
- Una IP por Service: funciona igual, con 3 reglas de firewall en la oficina. Si Azure no acepta 3 Services en una IP, el cambio es quitar la anotación `azure-pip-name` de 2 Services.

## Consecuencias

- El ambiente DEV tiene 3 puertos más en internet, limitados a `EDGE_ALLOWED_CIDRS`.
- `render.py` rechaza una lista de rangos con solo comas. Antes, `ALLOWED_CIDRS=" , "` daba una lista vacía, y una lista vacía en `loadBalancerSourceRanges` abre el balanceador a todo internet.
- El grupo de variables `gchub-aks-dev` necesita `EDGE_HOST`, `EDGE_TLS_CERT_NAME` y `EDGE_ALLOWED_CIDRS` antes del despliegue. Sin ellos, `render.py` falla.

## Pendiente

- Verificar en el primer despliegue que Azure acepta 3 Services con la misma IP y puertos distintos.
- Verificar `nginx -t` con la imagen fijada. No se ejecutó: el equipo del cambio no tenía Docker.
- Agregar la imagen de NGINX al escaneo de Grype del pipeline.
- RTSPS para el video en vivo antes de cualquier video real.
- Un comando para crear un juego nuevo de la PKI a pedido (revocación), o una lista de revocación (`ssl_crl` en el gateway).

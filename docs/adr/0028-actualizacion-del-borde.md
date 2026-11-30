# 0028. Actualización del borde: versión deseada firmada, descarga de salida y A/B con vuelta atrás

- Estado: Aceptada para el simulador. Pendiente de validar en el equipo real (FAT del carro H0, 21 al 23-dic-2026).
- Fecha: 2026-11-30
- Modifica: [0018](0018-protocolo-borde-nube.md) (temas nuevos del contrato, revisión 2.1).
- Relacionado: [0024](0024-camaras-por-rol.md) (contrato v2), [0027](0027-valkey-y-licencias-del-nucleo.md) (núcleo GC-HUB).

## Contexto

GC-HUB debe actualizar las aplicaciones y los modelos de cada borde sin viajar al punto. El contrato pide controlar formalmente las versiones de software, modelos y reglas (ARQ-14, IA-11). También pide documentar las condiciones de actualización de cada modelo (IA-09).

El diseño del carro H0 ([`docs/carro-h0`](../carro-h0/index.html), revisión B del 27-11-2026) fija el equipo del borde y su entorno:

| Tema | Valor | Consecuencia para la actualización |
| --- | --- | --- |
| Edge | Stereolabs ZED Box Orin NX 16 GB (NVIDIA Jetson, JetPack 6.2) | El sistema operativo tiene A/B de rootfs y de bootchain de NVIDIA. |
| Enlace | Solo Starlink, por el router Cisco IR1800 de BHP | Las descargas deben reanudarse después de un corte. |
| Red | Solo el edge sale a internet. Nadie entra al punto | La descarga la inicia el borde (HTTPS de salida). |
| Energía | Bus de 48 V DC, unos 245 W continuos, autonomía de 36 a 50 h sin sol | El borde instala solo con batería suficiente. |

Hasta la revisión 2.0, el contrato solo informa las versiones (`softwareVersion`, `modelVersion`, `rulesVersion`). Ningún mensaje instala una versión.

## Decisión

1. La actualización es una funcionalidad del **módulo GC-HUB del borde** (núcleo GC-HUB, ADR 0027). La nube publica una versión deseada y el borde la aplica. La nube nunca abre una conexión al borde.
2. El contrato pasa a la revisión 2.1. El cambio es compatible:
   - `cfg/release`: nube → borde, retenido, QoS 1. Lleva `releaseId`, `sequence`, el software y el modelo (versión, nombre de archivo, SHA-256 y tamaño) y las condiciones (`minBatteryPct`, `notBefore`).
   - `evt/update`: borde → nube, QoS 1. Informa la fase (`received`, `waiting`, `downloading`, `verifying`, `installing`, `health_check`, `applied`, `rolled_back`, `rejected` o `failed`), el avance y el código de error.
3. `cfg/release` va firmado con una **llave de versiones propia**, distinta de la llave de comandos. La firma es un JWS separado con `typ: gchub-release+jws`, en la propiedad de usuario `jws`. Una firma de comando nunca verifica como versión, y una firma de versión nunca verifica como comando.
4. La firma no tiene vencimiento, porque el mensaje es retenido y llega otra vez después de cada reinicio. La protección contra repetición es `sequence`: el borde rechaza una secuencia que no es mayor que la última que aceptó. Para volver a una versión anterior, la nube publica una versión nueva con una secuencia mayor.
5. El borde descarga cada archivo con `GET /api/edge/v1/releases/{releaseId}/artifacts/{name}`:
   - Usa el mismo token Bearer de las subidas y la cabecera `X-Point-Id`.
   - Reanuda con `Range: bytes=N-`.
   - La nube responde 404 si la versión no es de ese punto. Es una ruta de máquina nueva (`server/utils/machine-routes.ts`) y solo existe con el modo `sim`.
   - El borde compara el SHA-256 y el tamaño de cada archivo con los de la versión firmada.
6. El borde instala con 2 slots (A/B). Escribe la versión nueva en el slot inactivo, cambia de slot, reinicia y ejecuta una prueba de salud: enlace MQTT conectado, al menos 1 cámara en línea y modelo cargado con su hash correcto, en 120 s como máximo.
   - Si la prueba pasa, la versión queda aplicada. El slot anterior queda como respaldo.
   - Si falla, el borde vuelve al slot anterior y publica `rolled_back`.
7. Las condiciones de energía y de ventana se comprueban en el borde: el borde espera (`waiting`) hasta tener la batería mínima y la hora `notBefore`.
8. La aplicación guarda cada versión publicada y su avance en SQL Server (tabla `ola1.edge_release`). Solo un administrador publica (`ola1-config:write`). La publicación exige un motivo y queda en la auditoría (`release_publish`, SEG-04).

### En el borde real

| Capa | Mecanismo | Firma |
| --- | --- | --- |
| Sistema operativo (JetPack) | A/B de rootfs y de bootchain de NVIDIA Jetson Linux (`l4t_generate_ota_package.sh`). Cambios poco frecuentes | Paquete de NVIDIA; la versión deseada lleva su SHA-256 |
| Aplicación del borde (módulo GC-HUB, inferencia, adaptador de cámaras) | Imágenes de contenedor desde Azure Container Registry, por digest | cosign, además del SHA-256 de la versión firmada |
| Modelos | Artefacto OCI en el mismo registro, con su ficha (`modelVersion`, métricas) | SHA-256 dentro de la versión firmada |

En el simulador, los 2 artefactos (software y modelo) son archivos deterministas que el simulador escribe en el volumen `sim-releases`. La aplicación los sirve desde ese volumen.

## Consecuencias

- Una versión llega aunque el punto esté sin enlace: el mensaje retenido la entrega al conectar, y la descarga se reanuda.
- El estado del borde vive en disco (`edge/release/state.json`). Un reinicio a mitad de la descarga continúa donde quedó.
- La llave privada de versiones debe estar en un gestor de secretos en producción, separada de la llave de comandos.
- El A/B de NVIDIA tiene fallas conocidas después de un corte de energía durante la actualización de la bootchain. Hay que probar el corte de energía en el equipo real antes de usarlo en terreno.
- El carro tiene una sola unidad de edge. La "unidad de respaldo" de HW-20 no existe en la revisión B: el despliegue gradual es por punto, no por unidad.
- La simulación usa archivos de 1 a 2 MiB. Un borde real descarga cientos de MB por Starlink: hay que medir el tiempo y el costo en el FAT.

## Pendiente

- Aprobación por 2 personas de cada versión (ARQ-14): hoy basta 1 administrador con motivo.
- Registro de artefactos de producción (Azure Container Registry) y firma con cosign en el CI.
- Ventana de mantención por punto y política de despliegue gradual (punto piloto primero).
- Validar el A/B de NVIDIA y el corte de energía en el FAT.
- Lenguaje y repositorio del módulo del borde real (`hss-edge`, Python) y su licencia (ADR 0027).
- Identidad del punto en la descarga (revisión de seguridad, hallazgo bajo 2): `X-Point-Id` lo declara el cliente y el token de subida es el mismo para todos los bordes. Hoy la comparación con el punto de la versión es solo una defensa adicional. En producción, usar una credencial por punto (mTLS con CN = punto, o un token por punto) y compararla con el punto de la versión.
- Procedencia del catálogo (revisión de seguridad, hallazgo bajo 3): la nube firma el SHA-256 y el tamaño que lee del catálogo, y el catálogo no tiene firma propia. En desarrollo lo escribe el simulador. Antes de producción, la nube debe verificar la procedencia de cada artefacto (manifiesto firmado en el CI o cosign) antes de firmar una versión.

## Fuentes

- Diseño del carro H0: [`docs/carro-h0/index.html`](../carro-h0/index.html), versión web de «Carro H0 - Diseño y confirmaciones para BHP y BE-Energy - Rev B».
- NVIDIA Jetson Linux, Update and Redundancy: <https://docs.nvidia.com/jetson/archives/r39.2/DeveloperGuide/SD/Bootloader/UpdateAndRedundancy.html>
- Contrato: `packages/edge-contract` (revisión 2.1), `asyncapi.yaml`.

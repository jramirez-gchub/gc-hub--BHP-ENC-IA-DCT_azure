# AGENTS.md — apps/edge

Estas reglas agregan detalle a `../../AGENTS.md`. Las reglas de la raíz también aplican.

## 1. Alcance

- `hss-edge` es el borde real de la Torre de Control HSS (ADR 0033). Es código de producto, no de desarrollo.
- El paquete usa Python 3.10 o superior. La ZED Box (JetPack 6) tiene Python 3.10.
- El paquete no importa `camera-lab` ni `visionkit`. La fuente `camera-lab` (`src/hss_edge/sources/camera_lab.py`) habla con la API HTTP local del banco.
- La fuente `api` (`src/hss_edge/sources/api.py`, `src/hss_edge/api/`) es la API de entrada del borde (ADR 0036, borrador v1): la percepción envía sus datos por HTTP local.
- El doble de `visionkit` vive en `dev/visionkit_standin/`. Nunca entra en este paquete ni en su imagen.
- El emisor de ejemplo de la API de entrada vive en `dev/api_sender/`. Nunca entra en este paquete.
- La guía de uso está en `README.md`.

## 2. Estructura

| Carpeta | Contenido |
| --- | --- |
| `src/hss_edge/contract/` | Lado Python del contrato borde–nube. Copia exacta del JSON Schema y reglas que el JSON Schema no expresa |
| `src/hss_edge/sources/` | Interfaz `Source` y sus fuentes: `camera-lab`, `api` y `fake` |
| `src/hss_edge/api/` | API de entrada del borde: `openapi.json`, validación, servidor HTTP, mapa al contrato y movimiento |
| `src/hss_edge/` | Agente, conexión MQTT, outbox, configuración, logs, punto de entrada, mapa del banco (`mapping.py`), observaciones (`observer.py`) y subida de evidencia (`uploader.py`) |
| `tests/` | Tests de pytest. Sin broker y sin red. El banco falso escucha en 127.0.0.1 |
| `dev/visionkit_standin/` | Doble de `visionkit` y sus tests. Solo para la imagen de desarrollo de `camera-lab` |
| `dev/api_sender/` | Emisor de ejemplo de la API de entrada y sus tests. Solo desarrollo |
| `config/` | Inventario de ejemplo de `P-11` |

## 3. Reglas del contrato

1. Valida cada evento antes de ponerlo en el outbox. Usa `require_valid`. Un evento inválido no sale.
2. No edites `contract/edge-contract.schema.json` a mano. Cópialo de `packages/edge-contract/schema/`.
3. Si el contrato agrega un `refine` o un `superRefine` a un mensaje que el borde envía, pórtalo a `contract/rules.py` en el mismo pull request.
4. Agrega al menos 1 vector inválido en `packages/edge-contract/vectors/` por cada regla nueva. Vitest y pytest deben dar el mismo veredicto.
5. Ningún mensaje lleva `trackId`, `personId` ni otro identificador de persona. El número de seguimiento de `camera-lab` vive solo en memoria. Las únicas posiciones de personas que salen son `finding.path` (recorrido de la persona durante su episodio, sin identificador) y `observations.occupancy` (conteos por celda), ADR 0034.
6. `source` es siempre `gchub/edge/<punto>`. El punto sale de la configuración, nunca de un dato externo.
7. Usa `uuid.uuid4()` para los ID. No uses `random` para un ID ni para un token.

## 4. Reglas de seguridad

1. La conexión MQTT usa siempre TLS 1.3 con verificación del certificado y del nombre del broker. No desactives la verificación.
2. La URL del broker usa solo `mqtts://`. No aceptes credenciales en la URL: el borde usa TLS mutuo.
3. No escribas en un log un payload, un certificado, una llave ni un token. Escribe ID, conteos, códigos y rutas de los errores.
4. Los mensajes de error de validación nombran la ruta y la regla, nunca el valor.
5. No uses `eval`, `exec`, `pickle` ni `subprocess` con `shell=True`. Un test puede llamar `openssl` con argumentos fijos.
6. La configuración viene solo de variables de entorno. Una configuración inválida termina el proceso con el código 2.
7. La imagen `runtime` no tiene `pip`, `ensurepip` ni `uv`. El proceso corre sin root.
8. El outbox lee solo archivos regulares del usuario del proceso. No sigue enlaces simbólicos. Usa `_read_own` para leer un archivo de la carpeta.
9. `client.key` tiene modo 0600 o 0400. No quites esa comprobación de `config.py`.
10. La fuente `fake` es un doble de prueba. Exige `HSS_EDGE_ALLOW_FAKE_SOURCE=1`. No quites esa comprobación de `config.py`.
11. La URL del banco viene solo de la configuración y apunta solo a `127.0.0.1` o `localhost`, con puerto. No aceptes otro host, credenciales, ruta ni query.
12. Trata toda respuesta del banco como entrada no confiable. Pon un límite de bytes y un plazo total a cada petición: conexión, línea de estado, cabeceras y cuerpo. Revisa cada tipo en `mapping.py` antes de usar un valor.
13. Un dato del banco entra en una ruta de petición solo si es un `id` de evento que cumple `^[0-9a-f]{12}$`. No construyas otra URL con datos del banco.
14. Falla cerrada de la foto: no descargues, no guardes y no subas una foto si el banco no informa, sin cortes desde antes del evento, la anonimización activa para la cámara del evento y los dibujos de esa cámara apagados (`overlays` en `false` en el estado de esa cámara: `/api/status` o `/ptz/api/status`). Cada cámara tiene su prueba: nunca uses la prueba de una cámara para la foto, el snapshot o el video de otra. Un banco que no responde es un corte. Un valor que falta cuenta como no confirmado. Lee la lista de eventos antes de los estados: un evento posterior al inicio de las lecturas de estado no tiene prueba.
15. El número de seguimiento del banco (`track_id`) vive solo en memoria. Los números de la panorámica y de la PTZ son espacios distintos: no unas personas, episodios, recuadros ni conteos entre cámaras. No lo pongas en un mensaje, un log, un archivo ni un `repr`. Una foto con los dibujos del banco lleva el número en sus píxeles: es un archivo con el número (regla 14).
16. La URL de subida usa solo `https://`, con verificación de TLS (CA de la configuración o almacén del sistema). No sigas redirecciones.
17. El token de subida viene solo de `HSS_EDGE_UPLOAD_TOKEN`. Nunca en el código, los tests, los fixtures, los logs ni la documentación. Los tests crean un valor falso.
18. Antes de cada subida, revisa el tamaño y el SHA-256 del archivo. El archivo que sale debe coincidir con el manifiesto.
19. Pon un límite a toda cola o mapa que crece con datos del banco o con la falta de respuesta de la nube: cantidad y bytes. Sobre el límite, descarta con un contador en el log.
20. Las únicas peticiones POST al banco son `POST /api/ptz/control` y `POST /api/mapping/aim` (`ptz.py`), y `POST /api/mlac/start` y `/api/mlac/cancel` (`mlac.py`, cuerpo `{}`; ADR 0037). Construye el cuerpo solo con campos del comando ya verificado (firma, vigencia, repetición y esquema), nunca con un dato del banco. Envía `Origin: http://127.0.0.1:<puerto>`. Pon un plazo total (10 s por petición y 12 s por comando, `DeadlineBench`). Con MLAC en curso, `ptz` responde `busy`. No registres la razón del operador ni la respuesta del banco. Un preset sale solo si el `inventory` lo declara.

## 5. Dependencias

1. Cumple `../../AGENTS.md` sección 7 antes de agregar una dependencia.
2. Usa `uv`. Haz commit de `uv.lock`. Instala siempre con `--locked`.
3. No cambies `exclude-newer` (cuarentena de 7 días) sin un ADR.
4. Justifica cada dependencia en `README.md`, con su licencia. No agregues dependencias GPL ni AGPL (ADR 0027).
5. Las dependencias de ejecución son `paho-mqtt` y `jsonschema`. Una dependencia nueva de ejecución necesita una razón escrita.

## 6. Verificación

Antes de terminar un cambio, ejecuta en Python 3.10 y en Python 3.12:

1. `uv run --locked ruff check`
2. `uv run --locked ruff format --check`
3. `uv run --locked mypy` (modo estricto sobre `src`)
4. `uv run --locked pytest`

pytest ejecuta también los tests de lógica pura del doble de `visionkit`. Los tests del doble que necesitan numpy y OpenCV se omiten: corren en la imagen de desarrollo de `camera-lab` (`scripts/standin-test.sh`). No agregues numpy ni OpenCV a `uv.lock`.

## 7. Reglas del doble de `visionkit`

1. El doble toma los datos solo del simulador: el código de cuadro del video y la ruta `/truth` (`dev/visionkit_standin/visionkit/_truth.py`). No ejecuta modelos.
2. Falla cerrada: sin código legible o sin la verdad del tick, el anonimizador devuelve un cuadro negro y los detectores no devuelven personas. No quites esa regla.
3. El token de la verdad viene solo de un archivo privado (modo 0600 o 0400). Nunca de un argumento ni de una variable con el valor. No lo escribas en un log, un error ni un `repr`.
4. La URL del simulador es solo `http://<host>:<puerto>`. No aceptes credenciales, ruta ni query.
5. Revisa cada campo de la respuesta del simulador, con límites de tamaño y de valores. Una respuesta inválida cuenta como sin verdad.
6. El aviso del doble va al pie del cuadro. No tapes el código de cuadro: la prueba de concordancia lo lee en la foto del evento.
7. `tests/frame_code_vectors.json` es la copia normativa del código de cuadro. Cámbiala solo junto con `apps/simulator/src/video/frame-code.ts` y su test de paridad.

Si el cambio toca el contrato, ejecuta también `pnpm --filter @gchub/edge-contract test` y `validate-events.ts` sobre los eventos de los tests (`README.md`, sección "Conformidad con el contrato").

## 8. Reglas de la API de entrada (fuente `api`, ADR 0036)

1. `src/hss_edge/api/openapi.json` es la fuente única. Cambia primero ese archivo: el servidor valida cada cuerpo con sus esquemas. Actualiza `docs/borde/07_api-de-entrada.md` en el mismo cambio.
2. Toda operación exige el token Bearer de `HSS_EDGE_API_TOKEN`. Compara con `hmac.compare_digest`. No agregues una ruta sin token.
3. La API escucha solo en `127.0.0.1`. `0.0.0.0` exige `HSS_EDGE_API_ALLOW_NON_LOOPBACK=1`. No quites esa comprobación de `config.py`.
4. Todo cuerpo es entrada no confiable: objetos estrictos (`additionalProperties: false`), límite de bytes, plazo total y `Content-Length` obligatorio.
5. Un error lleva un código y rutas. Nunca el valor recibido, tampoco en un log.
6. Una petición con 1 elemento inválido se rechaza completa. No apliques una parte.
7. Falla cerrada de la foto: acepta una foto solo si la cámara informó `anonymization: active` sin cortes desde antes de la captura del evento hasta la llegada de la foto. Sin esa prueba, el hallazgo sale sin foto. No quites esa regla.
8. El número de seguimiento (`track`) vive solo en memoria, dentro del período en curso. No lo pongas en un mensaje, un log, un archivo, un `repr` ni una respuesta.
9. El movimiento no sale del borde. Un mensaje nuevo del contrato con ese dato necesita un ADR de privacidad. La fuente `api` no envía `finding.path` ni `observations.occupancy` (ADR 0034) y no recibe comandos de la nube: video en vivo, snapshots, evidencia bajo demanda y PTZ necesitan la fuente `camera-lab`.
10. Pon un límite a toda cola o mapa que crece con datos del emisor (regla 4.19), y un límite de tasa a todo dato que crea un mensaje para la nube. Sobre el límite, responde 429 o descarta con un contador.
11. El servidor usa solo la librería estándar y `jsonschema`. Un framework web es una dependencia nueva de ejecución (regla 5.5).
12. El emisor de ejemplo (`dev/api_sender/`) usa solo datos del simulador y exige `API_SENDER_SIMULATED_ONLY=1`. No lo conectes a una cámara real.
13. Lee la línea de petición y las cabeceras con un límite de bytes y un plazo corto, antes de comprobar el token. Toda respuesta 401 cierra la conexión.

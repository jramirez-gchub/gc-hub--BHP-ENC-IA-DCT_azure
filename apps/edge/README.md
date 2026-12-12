# hss-edge

`hss-edge` es el borde real de la Torre de Control HSS (ADR 0033). Es un paquete Python en `apps/edge`.

Hoy cubre la etapa 2 del ADR 0033: el canal con la nube.

- Habla MQTT 5 con TLS mutuo (TLS 1.3 como mínimo) con el broker de la nube.
- Envía mensajes del contrato borde–nube (`packages/edge-contract`, versión 2, revisión 2.1): `state`, `inventory`, `evt/health` y `tel`.
- Guarda cada evento en un outbox en disco antes de enviarlo.
- Valida cada evento contra el contrato antes de guardarlo. Un evento inválido nunca sale.

No tiene la fuente `camera-lab` (etapa 3), los comandos ni la configuración que envía la nube (etapa 4).

## Estructura

| Ruta | Contenido |
| --- | --- |
| `src/hss_edge/contract/` | Lado Python del contrato: copia del JSON Schema, sobre CloudEvents, temas, reglas que el JSON Schema no expresa y validación completa |
| `src/hss_edge/link.py` | Conexión MQTT 5 con mTLS, sesión persistente, Will y reconexión de 1 s a 30 s |
| `src/hss_edge/outbox.py` | Outbox en disco: un archivo por evento, `id` y `seq` asignados 1 sola vez |
| `src/hss_edge/agent.py` | Agente: `state` e `inventory` al conectar, latido, telemetría, salud y parada limpia |
| `src/hss_edge/sources/` | Interfaz `Source` y la fuente `fake` (1 cámara panorámica en línea) |
| `src/hss_edge/config.py` | Configuración desde variables de entorno |
| `src/hss_edge/log.py` | Logs JSON, una línea por evento |
| `config/inventory.P-11.json` | Inventario de ejemplo del punto de prueba `P-11` |
| `tests/` | Tests de pytest. No necesitan broker |

## Configuración

Toda la configuración viene de variables de entorno. Si una variable es inválida, el proceso escribe un error claro y termina con el código 2.

| Variable | Obligatoria | Significado |
| --- | --- | --- |
| `HSS_EDGE_POINT_ID` | Sí | ID del punto, por ejemplo `P-11`. Es también el client id MQTT y el CN del certificado |
| `HSS_EDGE_MQTT_URL` | Sí | URL del broker: `mqtts://host:puerto`. Solo `mqtts`. Puerto por defecto: 8883 |
| `HSS_EDGE_TLS_DIR` | Sí | Carpeta con `ca.crt`, `client.crt` y `client.key`. Si otro usuario puede leer `client.key` (modo distinto de 0600 o 0400), el proceso termina |
| `HSS_EDGE_DATA_DIR` | Sí | Carpeta con escritura. El outbox vive en `<carpeta>/outbox`. La imagen usa `/var/lib/hss-edge` |
| `HSS_EDGE_INVENTORY_FILE` | Sí | Archivo JSON con el `inventory` del contrato para el punto. El proceso lo valida al iniciar |
| `HSS_EDGE_HEARTBEAT_SEC` | No | Período del latido `state`, de 5 a 3600 s. Por defecto: 60 |
| `HSS_EDGE_SOURCE` | Sí | Fuente de cámaras y eventos. Valor permitido hoy: `fake`. Es un doble de prueba: no envía hallazgos y el proceso lo avisa en el log al iniciar |

Notas:

- El `inventory` debe tener al menos 1 zona. Sin zona, la nube no crea hallazgos (ADR 0033, decisión abierta 3).
- El agente publica el `inventory` con su propio `softwareVersion` (`hss-edge/0.1.0`). `modelVersion`, `rulesVersion` y `zonesVersion` del `state` vienen del archivo.
- La telemetría envía `null` en cada valor sin fuente: batería, energía, temperatura, FPS y desfase de reloj. `link.type` es `other`.

## Cómo ejecutar los tests

El equipo no necesita Python ni uv. Los comandos usan contenedores con imágenes fijadas por etiqueta y digest.

`make edge-test` (`scripts/edge-test.sh`) ejecuta todas las verificaciones: `uv lock --check`, ruff, mypy y pytest en Python 3.10 y 3.12, los vectores con Vitest y `validate-events.ts` sobre los eventos de pytest. El job `edge` del CI ejecuta el mismo comando. Los pasos de abajo hacen lo mismo a mano.

- El script monta solo `apps/edge`, `packages/edge-contract` e `infra/sim/mosquitto.acl`, en modo de lectura. Las herramientas no ven `.env` ni `.git`.
- ruff, mypy y pytest corren sin red (`--network none`). Solo `uv lock --check` y `uv sync --locked` usan la red.
- El script define `HSS_EDGE_REQUIRE_OPENSSL=1`. Con esa variable, los tests de TLS fallan si la imagen no tiene `openssl`. Sin la variable, los tests se omiten.

1. Extrae el binario de uv de su imagen a una carpeta temporal:

   ```sh
   UV_IMAGE=ghcr.io/astral-sh/uv:0.13.12@sha256:9a080616fc96583cc7014041433121eec66b0e00d255a25b4d9ba81397716fbb
   mkdir -p /tmp/hss-edge && cid=$(docker create "$UV_IMAGE") && docker cp "$cid:/uv" /tmp/hss-edge/uv && docker rm "$cid"
   ```

2. Ejecuta las verificaciones desde la raíz del repositorio. Cambia la imagen a `python:3.10-slim-bookworm@sha256:5be5aaecb962a41567bc8041f1e9e3432cb085b037fe057f9a562630b2e4b370` para probar Python 3.10:

   ```sh
   docker run --rm --user "$(id -u):$(id -g)" -e HOME=/tmp/home -e UV_CACHE_DIR=/tmp/home/cache \
     -e UV_PROJECT_ENVIRONMENT=/tmp/home/venv -e UV_PYTHON_DOWNLOADS=never \
     -v /tmp/hss-edge/uv:/usr/local/bin/uv:ro -v "$PWD:/repo:ro" -w /repo/apps/edge \
     python:3.12-slim-bookworm@sha256:44cf1793efa7c7a476bb0f2cff81443f4a072c90c1cb127e2924933daa3e8c64 \
     sh -c 'uv sync --locked && uv run --locked ruff check && uv run --locked ruff format --check && uv run --locked mypy && uv run --locked pytest'
   ```

Los tests leen archivos de `packages/edge-contract`. Ejecútalos desde el repositorio completo.

## Stack de desarrollo

`make edge` levanta `hss-edge` como punto `P-11`, junto al mundo simulado (`infra/compose.edge.yaml`).

1. Levanta el stack: `make up` o `make dev`.
2. Ejecuta `make edge`. El comando construye `gchub-edge:dev`, inicia el servicio `hss-edge` y espera la línea `mqtt connected` (60 s como máximo).
3. Revisa los logs con `docker compose --env-file .env -f infra/compose.yaml -f infra/compose.sim.yaml -f infra/compose.dev.yaml -f infra/compose.edge.yaml logs hss-edge`.

- `make up` y `make dev` no inician `hss-edge` (perfil `edge`). `make down` y `make reset` lo detienen y lo borran.
- `hss-edge` llega al broker por el contenedor `link`, igual que el borde simulado. Las fallas del enlace también aplican a `P-11`.
- El servicio monta solo la carpeta `P-11` del volumen de la PKI, en modo lectura.
- El outbox vive en el volumen `edge-data`. Sobrevive a un reinicio. `make reset` lo borra.
- PRECAUCIÓN: la nube guarda el `inventory` de `P-11` en SQL Server. `P-11` sigue en la flota (offline) después de detener `hss-edge`, también tras `make down` y `make up`. Solo `make reset` lo borra. `make smoke` cuenta solo los puntos `P-01` a `P-10`. Las pruebas de navegador no: mientras `P-11` exista, 6 pruebas de P3, P4 y P9 fallan por el conteo (`e2e/README.md`).
- PRECAUCIÓN: si el volumen de la PKI se creó sin `P-11`, el servicio `pki` crea toda la PKI otra vez (una CA nueva). Ejecuta `make down` y `make up` antes de `make edge`.

## Imagen

```sh
docker build --target runtime -t gchub-edge:dev apps/edge
```

- La etapa `build` instala las dependencias de `uv.lock` con `uv sync --locked --no-dev --no-build`: solo wheels. Una dependencia sin wheel hace fallar el build.
- uv construye el paquete con su backend propio (`uv_build`, construcción directa), con `--offline`. Si el paso necesita una descarga, falla.
- `tests/test_packaging.py` comprueba que la versión de la imagen de uv está dentro del rango `uv_build` de `pyproject.toml`.
- La etapa `runtime` tiene Python y el entorno virtual. No tiene `pip`, `ensurepip` ni `uv`.
- La etapa `runtime` actualiza 15 paquetes de Debian (glibc, util-linux, PAM y zlib) con `apt-get install --only-upgrade`. Motivo: la imagen base fijada tiene avisos altos con corrección y el escaneo de la imagen falla. Es temporal: quita cada paquete de la lista cuando el digest de la imagen base lo traiga corregido.
- El proceso corre con el usuario `edge` (uid 10001). `ENTRYPOINT ["python", "-m", "hss_edge"]`.
- El stack de desarrollo construye la imagen con `EDGE_UID=1000`. Motivo: la PKI de desarrollo entrega cada llave del borde al uid 1000, con modo 0600.
- El inventario de ejemplo queda en `/etc/hss-edge/inventory.P-11.json`.
- SIGTERM y SIGINT detienen el agente: publica `state` con `online: false`, vacía el outbox (5 s como máximo) y se desconecta sin Will.

## Conformidad con el contrato

El contrato tiene 2 implementaciones: TypeScript (`packages/edge-contract`) y Python (este paquete).

- `src/hss_edge/contract/edge-contract.schema.json` es una copia exacta de `packages/edge-contract/schema/edge-contract.schema.json`. Un test compara los 2 archivos byte a byte. Si el contrato cambia, copia el archivo otra vez.
- `packages/edge-contract/vectors/*.json` tiene casos válidos e inválidos de cada mensaje que el borde envía. Vitest (`src/vectors.spec.ts`) comprueba el veredicto con el parser real de TypeScript. pytest (`tests/test_vectors.py`) comprueba el mismo veredicto en Python.
- `packages/edge-contract/scripts/validate-events.ts` valida un archivo NDJSON de eventos con el contrato real. Si `HSS_EDGE_DUMP_DIR` tiene una carpeta, pytest escribe ahí `events.ndjson` con cada evento que el agente publicó en los tests:

  ```sh
  # 1. pytest con HSS_EDGE_DUMP_DIR=/tmp/dump (agrega -e HSS_EDGE_DUMP_DIR y un volumen al comando de los tests)
  # 2. Validación con Node 24:
  node packages/edge-contract/scripts/validate-events.ts /tmp/dump/events.ndjson
  ```

Diferencias entre Python y JavaScript que el validador corrige:

- `pattern` del JSON Schema: Python `re` acepta dígitos no ASCII en `\d` y un salto de línea final antes de `$`. El validador compila los patrones en modo ASCII y con `$` solo al final del texto, como JavaScript.
- Hora: `iso_to_epoch_ms` calcula la duración de `observations` igual que `Date.parse`.
- `z.string().trim().min(1)`: el JSON Schema acepta un texto de blancos. `rules.py` lo rechaza.

Diferencia conocida: Zod recorta los blancos antes de medir el largo máximo. El JSON Schema mide el texto completo. Un texto con blancos en los extremos y largo mayor que el máximo es válido en TypeScript e inválido en Python. Python es más estricto: el borde no envía ese texto.

## Dependencias

Regla: `AGENTS.md` sección 7. Las versiones exactas y los hashes SHA-256 de cada archivo están en `uv.lock`.

| Paquete | Versión | Uso | Licencia | Última versión |
| --- | --- | --- | --- | --- |
| `paho-mqtt` | 2.2.0 | Cliente MQTT 5 con TLS, Will y sesión persistente | EPL-2.0 OR BSD-3-Clause. GC-HUB usa la opción BSD-3-Clause | 2026-11-04 |
| `jsonschema` | 4.26.0 | Valida el `data` de cada mensaje con el JSON Schema del contrato | MIT | 2026-01-07 |

Motivos:

- `paho-mqtt` es el cliente MQTT de Eclipse para Python. Soporta MQTT 5, TLS con `ssl.SSLContext` propio y reconexión con espera exponencial. La librería estándar de Python no tiene un cliente MQTT.
- `jsonschema` aplica el JSON Schema generado del contrato sin copiar las reglas a mano. Así un cambio del contrato llega a Python con la copia del archivo.

Dependencias transitivas de ejecución (todas MIT, salvo `typing-extensions`): `attrs` 26.1.0, `jsonschema-specifications` 2025.9.1, `referencing` 0.37.0, `rpds-py` (2026.9.1; 0.30.0 en Python 3.10) y `typing-extensions` 4.16.0 (PSF-2.0, solo Python < 3.13).

- `jsonschema-specifications` (2025-09) y `referencing` (2025-10) no tienen una versión de los últimos 12 meses. Las mantiene el mismo autor de `jsonschema`, que sí tiene una versión reciente.
- `rpds-py` es una extensión nativa (Rust). Tiene wheels para `x86_64` y `aarch64` (ZED Box).

Dependencias de desarrollo (no entran en la imagen): `pytest`, `ruff`, `mypy`, `types-jsonschema` (Apache-2.0). `mypy` trae `pathspec` (MPL-2.0): es solo una herramienta de desarrollo y no se distribuye.

Vulnerabilidades: `uv audit --frozen` (OSV) informa "Found no known vulnerabilities" para Python 3.12 y 3.10 (2026-12-11). `uv audit` es experimental en uv 0.13.12.

Cuarentena de versiones: `[tool.uv] exclude-newer = "7 days"` copia la regla `minimumReleaseAge` de `pnpm-workspace.yaml`. `uv.lock` guarda el período (`exclude-newer-span = "P7D"`), no una fecha. Un lockfile antiguo sigue válido con `--locked`: uv no lo resuelve otra vez.

Para cambiar una dependencia:

1. Cambia `pyproject.toml`.
2. Ejecuta `uv lock` en el contenedor de los tests.
3. Ejecuta `uv audit --frozen`.
4. Justifica la dependencia en este archivo y en la descripción del pull request.

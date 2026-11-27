# 0024. Cámaras por rol (panorámica y PTZ) y contrato v2

- Estado: Propuesta
- Fecha: 2026-11-17
- Reemplaza: el ADR 0015 del PR #4 (`feat/ola1-contrato-borde`, commit `3fecba0`), que nunca llegó a `main`.
- Modifica: [0018](0018-protocolo-borde-nube.md) (el contrato `gchub/v1` pasa a `gchub/v2`).
- Alcance: `packages/edge-contract`, simulador (`apps/simulator`), aplicación (`apps/web/layers/ola1`), `infra/sim/mosquitto.acl` y documentación. Este ADR solo decide. El código cambia en PR separados.

## Contexto

El contrato v0.2 fija 4 cámaras por punto: `PTZ-1` a `PTZ-3` (`ptz_ai`) y `TOP` (`top_ptz`). El punto real es distinto.

- El punto real tiene 2 cámaras fijas de 180° y de 2 a 3 cámaras PTZ.
- El borde real (`hss-edge`, en Python) no puede describir ese punto con el contrato actual.
- La cantidad de cámaras cambia por sitio. Un layout fijo obliga a cambiar el código en cada sitio nuevo.

El PR #4 resolvió este problema con otro contrato (`ola1.edge/1`, ADR 0015, transporte HTTPS). El PR #4 se fusionó en `docs/contribuir-y-validacion` después de que esa rama entró en `main`. Su contenido no llegó a `main`. Mientras tanto, el ADR 0018 definió MQTT 5 con mTLS. Este ADR rescata las ideas del PR #4 que siguen vigentes bajo el ADR 0018.

## Decisión

### 1. Roles y códigos

1. Cada cámara tiene un `role`: `panoramic` (fija, sin PTZ) o `ptz`.
2. El campo `kind` (`ptz_ai`, `top_ptz`) se renombra a `role`.
3. El código de cámara es `PAN-n` o `PTZ-n`, con n de 1 a 8. El código concuerda con el rol.
4. El ID global de cámara es `P-01-PAN-1` o `P-01-PTZ-2`. La regex es `^P-\d{2}-(?:PAN|PTZ)-[1-8]$`.
5. Un punto tiene de 1 a 8 cámaras, con al menos 1 `panoramic`. Los ID no se repiten.
6. El bloque `ptz` del inventario es obligatorio si el rol es `ptz`. Está prohibido si el rol es `panoramic`.
7. La cámara `TOP` desaparece. Ninguna cámara tiene un rol "superior".

### 2. Contrato v2

El cambio rompe la compatibilidad. Aplica la regla 4 de "Cómo cambiar el contrato" del ADR 0018:

- `CONTRACT_VERSION` pasa de 1 a 2.
- El prefijo de los temas pasa de `gchub/v1` a `gchub/v2`.
- `infra/sim/mosquitto.acl` cambia sus líneas `gchub/v1` por `gchub/v2`.
- `asyncapi.yaml`, el borde simulado y la ingesta cambian en el mismo PR (regla 6 del ADR 0018).

### 3. Comando `ptz` a una cámara panorámica

- El borde responde con `status: rejected` y `errorCode: unsupported`.
- `unsupported` ya existe en `COMMAND_ERROR_CODES` (`packages/edge-contract/src/messages.ts`). No se agrega un código nuevo.
- La aplicación responde `409` al usuario, como con todo comando PTZ que el borde no puede cumplir.

### 4. Pantalla P5

- El operador toma el control de cualquier cámara PTZ. El bloqueo por cámara ya existe (permiso `ola1-cameras:ptz`, 300 s).
- P5 agrupa las cámaras por rol: las panorámicas en una fila ancha y las PTZ debajo.
- P5 ofrece un selector de la PTZ a controlar. El valor por defecto es `PTZ-1`.
- Ya no existe la "cámara superior".

### 5. Simulador

- El layout del simulador es 2 cámaras `panoramic` espalda con espalda (cubren 360°) y 3 cámaras `ptz`. Son 5 cámaras por punto.
- Una cámara de 180° se dibuja como un mosaico de 2 vistas pinhole de 90°. Imita el sensor doble de la Milesight de 180°.
- El renderizador sigue siendo pinhole (ADR 0017). No agrega una proyección nueva al modelo del mundo.
- El presupuesto del ADR 0017 (4 cámaras a 1280 × 720 y 15 fps) se mide otra vez con 5 cámaras.

### 6. Ideas rescatadas del PR #4

| Idea | Cómo se aplica bajo el ADR 0018 |
| --- | --- |
| Roles `panoramic` y `ptz` | Sección 1 de este ADR. |
| De 1 a 8 cámaras, con al menos 1 `panoramic` | Sección 1. Los valida el esquema Zod del `inventory`. |
| JSON Schema generado desde Zod, con test de paridad | Un test genera el archivo y falla si no coincide con Zod. El borde Python valida contra ese archivo. |
| Reglas entre campos solo en Zod | El JSON Schema no expresa `superRefine`. El borde aplica también esas reglas. La lista va en el README del paquete. |
| Sin campos por persona | Ningún mensaje tiene rostro, nombre, RUT ni ID de seguimiento. `track_id` queda fuera. Un test revisa los nombres de propiedad. |
| Objetos estrictos | Ya existe (`z.strictObject`). |
| Rechazo `point_mismatch` | Ya está cubierto: el CN del certificado mTLS define el punto (ADR 0018). |

El borde real en Python (`hss-edge`) es el consumidor del JSON Schema. Su propio ADR viene después.

### 7. Lo que NO se rescata del PR #4

| Elemento del PR #4 | Motivo |
| --- | --- |
| Transporte HTTPS con cola durable (outbox) y endpoint de ingesta | El ADR 0018 define MQTT 5 con sesión persistente y QoS 1. |
| Mensajes `ola1.edge/1` (`manifest`, `heartbeat`, `finding`, `zone_ack`) | El contrato `@gchub/edge-contract` ya define `inventory`, `health`, `finding` y sus comandos. |
| Token por punto | La identidad del borde es el certificado mTLS (ADR 0018). |
| Respuesta `accepted`, `duplicate` o `rejected` por mensaje | MQTT QoS 1 y el `messageId` cubren la entrega y la idempotencia. |
| Esquemas Zod en `apps/web/layers/ola1/shared/ola1-edge.ts` | La fuente única es `packages/edge-contract`. |

## Alternativas descartadas

- **Mantener `TOP` y agregar `PAN-n`.** La `TOP` no existe en el punto real. Mantenerla deja un rol sin hardware.
- **Una proyección panorámica nueva en el modelo del mundo.** Agrega complejidad. Un mosaico de 2 vistas pinhole usa el renderizador actual.
- **Mantener `gchub/v1` con un campo opcional.** Quitar `TOP` y cambiar la regex del ID rompen la compatibilidad. Un campo opcional ocultaría el cambio.
- **Adoptar el contrato HTTPS del PR #4.** Crea un segundo contrato en paralelo al ADR 0018.

## Consecuencias

- El simulador, la ingesta y la aplicación cambian en el PR de código del contrato v2. Ese PR no se puede dividir (regla 6 del ADR 0018). El PR lo avisa.
- La semilla de desarrollo (`fixtures/seed`) se regenera con los códigos nuevos.
- Los textos del cliente en `docs/requerimientos/ola1/` no cambian. La diferencia DIF-01 registra la decisión.
- Los documentos de P5 y del simulador describen el estado objetivo de este ADR hasta que el código cambie.

## Puntos por decidir

1. Si P5 muestra el snapshot de una cámara panorámica como una imagen de 180° completa o como 2 mitades.
2. El alcance y el campo visual de la cámara panorámica real. BHP Technology los confirma con el hardware.
3. El presupuesto de rendimiento del simulador con 5 cámaras. Se mide en el PR de código.

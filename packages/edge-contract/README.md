# @gchub/edge-contract

ESTADO: **borrador v0**. Pendiente del ADR 0018. No es una decisión.

## Propósito

Este paquete define los mensajes de la interfaz I2 (borde y nube).
El simulador (`apps/simulator`) lo usa como borde simulado.
La aplicación web (`apps/web`) lo usará para la ingesta.
El paquete no tiene build. Los consumidores importan el código TypeScript de `src/`.
Fuente de la propuesta: `docs/simulador/02_propuesta_protocolo_seguridad.md`.

## Temas MQTT

Prefijo: `gchub/v1/{pointId}`. `{name}` es `ptz`, `live.start`, `live.stop`, `snapshot` o `config.apply`.

| Tema | Sentido | QoS | Retenido | Mensaje |
| --- | --- | --- | --- | --- |
| `…/state` | Borde → nube | 1 | Sí | `edgeState` o `will` |
| `…/evt/finding` | Borde → nube | 1 | No | `finding` |
| `…/evt/evidence` | Borde → nube | 1 | No | `evidenceManifest` |
| `…/evt/health` | Borde → nube | 1 | No | `health` |
| `…/tel` | Borde → nube | 0 | No | `telemetry` |
| `…/cmd/{name}/req` | Nube → borde | 1 | No | Comando (`ptz`, `live.start`, `live.stop`, `snapshot`, `config.apply`) |
| `…/cmd/{name}/res` | Borde → nube | 1 | No | Respuesta del comando |
| `…/cfg/zones` | Nube → borde | 1 | Sí | `zonesConfig` |
| `…/cfg/rules` | Nube → borde | 1 | Sí | `rulesConfig` |
| `…/cfg/ack` | Borde → nube | 1 | No | `cfgAck` |

## Reglas

### IDs

- Punto: `P-01` a `P-99`. Cámara: `P-01-PTZ-1`, `P-01-PTZ-2`, `P-01-PTZ-3` o `P-01-TOP`. Zona: `Z-P01-ACC`.
- Las expresiones regulares son las de `apps/web/layers/ola1/shared/ola1.ts`. El paquete las copia.
- Un borde solo publica en los temas de su punto. El `source` de un mensaje debe coincidir con el tema (`expectedSource`).

### Sobre y tamaño

- Cada mensaje es un evento CloudEvents 1.0 en JSON, con las extensiones `seq` y `sentat`.
- El tamaño máximo es 64 KiB. `parseEvent` lo comprueba antes de `JSON.parse`.
- Todo esquema es `z.strictObject`. Un campo desconocido invalida el mensaje.

### Tres horas

| Hora | Quién la pone | Cuándo |
| --- | --- | --- |
| `capturedAt` (en `data`) o `time` (en el sobre) | Borde | En la captura |
| `sentat` | Borde | En el envío |
| `receivedAt` | Nube | En la recepción. No viaja en el mensaje. |

La latencia de KPI-15 es `receivedAt − capturedAt`. La nube marca un desfase de reloj mayor que el límite.

### Duplicados y orden

- La clave de duplicado es `source` + `id`. Un reintento usa el mismo `id`. Usa `SeenSet`.
- `seq` crece por `source`. Usa `SequenceGapDetector` para ver huecos y mensajes fuera de orden.
- `seq` 0 queda reservado para el mensaje Will. El detector lo ignora.

### Comandos

- La nube firma cada comando con un JWS detached (EdDSA, Ed25519). Va en la propiedad de usuario MQTT `jws`.
- La firma cubre el JSON canónico del evento completo.
- El comando vence en 300 s como máximo después de su hora `time`. Message Expiry de MQTT: 10 s.
- El borde rechaza un `jti` repetido (`ReplayGuard`). Si la memoria se llena, rechaza (falla cerrado).
- El borde acepta un desfase de reloj de 30 s por defecto.
- La respuesta usa `requestId` igual al `id` del evento del comando.
- Todo comando lleva `issuedBy` (`sub` y nombre del usuario) y `reason`. El borde los registra.
- `live.start` lleva `publishPath` (`live/<sessionId>`) y `publishToken` (credencial de un solo uso, base64url, 32 a 128 caracteres). No registres el token en logs. El host del relé está en la configuración del borde, nunca en el comando (ADR 0019).
- `live.start` lleva también `sessionExpiresAt`. El borde detiene el publicador a esa hora, aunque no llegue `live.stop`.
- La respuesta de `snapshot` lleva `anonymized: true`. El borde sube el JPEG después por HTTPS. La nube compara el tamaño y la suma con la respuesta.

### Signos del PTZ

- El paneo está en grados. Un valor positivo gira a la derecha.
- La inclinación es la elevación en grados. Un valor positivo sube la vista y uno negativo la baja.
- Es la misma convención de ONVIF y del campo `tiltDeg` de la aplicación.

### Evidencia

- El hallazgo viaja primero, con los descriptores (suma SHA-256 y tamaño).
- El clip sube después por HTTPS. El borde publica el manifiesto en `…/evt/evidence`.
- Decisión del borrador v0: el manifiesto es un mensaje propio, no una actualización del hallazgo.
- Pendiente: la firma del manifiesto. Hoy lo protegen mTLS y la ACL.

### Privacidad

- Ningún mensaje tiene un campo con la identidad de una persona.
- Ningún mensaje tiene un ID de seguimiento por persona.
- Un hallazgo siempre trae `anonymized: true` y `anonymizedAt: 'edge'`.
- Una prueba comprueba que `personId` y `trackId` se rechazan.

## Uso

```ts
import { buildTopic, makeEvent, MESSAGE_TYPES, edgeSource, findingSchema, parseEvent, findingEventSchema } from '@gchub/edge-contract'
```

Agrega `"@gchub/edge-contract": "workspace:*"` a las dependencias del consumidor.

## Cómo cambiar el contrato

1. Escribe un ADR que describa el cambio.
2. Cambia el esquema en `src/messages.ts` y los tests.
3. Cambia `asyncapi.yaml`. El test `asyncapi.spec.ts` comprueba los temas y los valores.
4. Si el cambio rompe la compatibilidad, sube `CONTRACT_VERSION` y el prefijo del tema (`gchub/v2`).
5. Si el cambio solo agrega un campo opcional, no subas la versión. Documenta el cambio en el ADR.
6. Ejecuta `pnpm --filter @gchub/edge-contract lint`, `typecheck` y `test`.

## Comandos

| Tarea | Comando |
| --- | --- |
| Lint | `pnpm --filter @gchub/edge-contract lint` |
| Type check | `pnpm --filter @gchub/edge-contract typecheck` |
| Tests | `pnpm --filter @gchub/edge-contract test` |

# 0023. Cuerpo de error genérico, ID de correlación y sesión sin cookie para peticiones anónimas

- Estado: Aceptada
- Fecha: 2026-11-13

## Contexto

La campaña de pruebas funcionales del 13-nov-2026 encontró 3 brechas con `AGENTS.md` 5.1 y 5.6:

- El servidor no tenía un ID de correlación. `AGENTS.md` 5.6 pide un mensaje genérico y un ID de correlación en cada error.
- Los cuerpos de error del servidor de desarrollo traían `stack` y `url` con rutas internas. En producción, el respaldo de h3 escribe la clave `stack`, con la traza si existe la variable `DEBUG`. El 404 del router repite la ruta de la petición en `statusMessage`.
- Una petición anónima (por ejemplo `OPTIONS /api/ola1/points`) recibía `Set-Cookie` con una sesión nueva. La sesión de `nuxt/server` (que usa `nuxt-auth-utils` 0.6) crea y sella una sesión cuando la petición no trae una cookie válida.

## Decisión

1. El plugin `server/plugins/request-id.ts` da a cada petición un UUID aleatorio (`crypto.randomUUID()`), antes de todo middleware. El servidor ignora el `X-Request-Id` del cliente.
2. El ID va en la cabecera `X-Request-Id` de cada respuesta, en el campo `requestId` de las líneas de log `security`, `audit` y `error`, y en el campo `correlationId` de cada cuerpo de error JSON.
3. El manejador `server/error-handler.ts` corre antes del manejador de Nuxt (hook `nitro:config` de `nuxt.config.ts`). Para una llamada de API escribe `{ statusCode, statusMessage, message, correlationId, data? }`:
   - Nunca escribe `stack`, `url`, rutas internas, SQL ni mensajes de servicios externos.
   - `statusMessage` es una frase corta en inglés. Si trae una ruta o datos, usa la frase estándar del código.
   - Un error no controlado responde `500` con `Server Error`, sin `data`. El detalle va al log del servidor con el `requestId`.
   - Un error de validación (`Validation Error`) no lleva la lista de campos.
   - `data` solo existe en un error que la aplicación lanza con datos para la interfaz (por ejemplo `reason`).
   - `/api/` y `/auth/` responden siempre JSON. Una navegación de página fuera de esas rutas sigue al manejador de Nuxt, que dibuja `app/error.vue`. Antes, el manejador reemplaza el mensaje y los datos del error por los valores seguros: el payload de la página no lleva los datos de validación.
   - El log de un error `500` tiene solo los marcos de la traza (líneas que empiezan con `at`): máximo 20 marcos de 200 caracteres. El mensaje (`Nombre: mensaje`) puede citar datos de la petición y puede tener varias líneas, por ejemplo un error de Zod con los campos del cliente. Ninguna línea del mensaje llega al log (16-nov-2026).
4. El middleware de sesión (`server/middleware/01.auth.ts`) y `POST /auth/logout` no leen la sesión si la petición no trae la cookie de sesión. `GET /api/_auth/session` sin cookie, o con una sesión del servidor revocada o vencida, responde `{}`. Una cookie sin usuario se vence (`clearUserSession`, `Max-Age=0`) y nunca se reemplaza por una sesión nueva.
5. La excepción pública `/api/_auth/session` aplica solo a `GET` y `HEAD`. El `DELETE` del módulo exige sesión. La aplicación sale con `POST /auth/logout`. Todo `clearUserSession`, también el del `DELETE` del módulo, destruye la sesión del servidor en Valkey (hook `clear`).

## Consecuencias

- El soporte une el código que ve la persona en la página de error con las líneas de log del servidor.
- El cuerpo de error no depende del modo de Nitro (desarrollo o producción) ni de la variable `DEBUG`.
- Una página de error HTML no muestra el ID de correlación. La cabecera `X-Request-Id` sí lo tiene.
- La regla de la cookie depende de leer la sesión solo con la cookie presente. Un handler nuevo que llame a `getUserSession` fuera de `/api` debe comprobar antes `hasSessionCookie(event)` (`server/utils/session-cookie.ts`).
- Verificación: `server/tests/errors.spec.ts`, `server/tests/session-cookie.spec.ts` y una prueba con `curl` sobre el build de producción (13-nov-2026).

import { assignRequestId } from '../utils/request-id'

/**
 * Correlation id of every request (AGENTS.md 5.6), before any middleware: the `X-Request-Id` response header, the
 * structured logs of the request (security and audit) and the `correlationId` of a JSON error body
 * (server/error-handler.ts). The internal render of the Nuxt error page keeps the id of the request that failed.
 */
export default defineNitroPlugin((nitroApp) => {
  nitroApp.hooks.hook('request', (event) => {
    if (event.path.startsWith('/__nuxt_error')) return
    assignRequestId(event)
  })
})

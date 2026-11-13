import { randomUUID } from 'node:crypto'
import type { H3Event } from 'h3'

/** Response header with the correlation id of the request (AGENTS.md 5.6). */
export const REQUEST_ID_HEADER = 'X-Request-Id'

declare module 'h3' {
  interface H3EventContext {
    /** Correlation id of the request: a random UUID of the server (server/plugins/request-id.ts). */
    requestId?: string
  }
}

/**
 * Gives the request a new correlation id: a random UUID (crypto), in the context and in the response header. The server
 * never takes the id from the client: an `X-Request-Id` of the request is ignored, so a client cannot write its own
 * text into the logs or the error bodies.
 */
export function assignRequestId(event: H3Event): string {
  const id = randomUUID()
  event.context.requestId = id
  if (!event.node?.res?.headersSent) setResponseHeader(event, REQUEST_ID_HEADER, id)
  return id
}

/** The correlation id of the request. Assigns one when the request hook did not run (a test app without the plugin). */
export function requestIdOf(event: H3Event): string {
  return event.context.requestId ?? assignRequestId(event)
}

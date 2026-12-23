// Error handler of the whole app (AGENTS.md 5.6), before the Nuxt one (nuxt.config.ts, hook `nitro:config`).
// A JSON error body has the status, a generic message and the correlation id. Never a stack, a URL, an internal path,
// SQL or the message of an upstream service. The Nitro defaults are not enough: the dev handler adds the stack and the
// URL, and the h3 fallback of production adds a `stack` key (with the trace when the DEBUG variable is set).
// A request for an HTML page goes on to the Nuxt error page (app/error.vue).
import type { H3Error, H3Event } from 'h3'
import { requestIdOf } from './utils/request-id'

export interface ErrorBody {
  statusCode: number
  statusMessage: string
  message: string
  /** Correlation id: the same as the `X-Request-Id` header and the `requestId` of the logs of the request. */
  correlationId: string
  /** Fields that the app itself puts in a handled error, for the UI (for example `reason` in Spanish). */
  data?: Record<string, unknown>
}

const GENERIC = 'Server Error'
/** A status message of the app: short English words. A message with a path, a quote or data is replaced. */
const SAFE_MESSAGE = /^[A-Za-z][A-Za-z -]{0,59}$/
const REASONS: Record<number, string> = {
  400: 'Bad Request', 401: 'Unauthorized', 403: 'Forbidden', 404: 'Not Found', 405: 'Method Not Allowed', 409: 'Conflict',
  410: 'Gone', 411: 'Length Required', 413: 'Payload Too Large', 415: 'Unsupported Media Type', 422: 'Unprocessable Content',
  423: 'Locked', 429: 'Too Many Requests', 500: GENERIC, 502: 'Bad Gateway', 503: 'Service Unavailable', 504: 'Gateway Timeout',
  507: 'Insufficient Storage',
}

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype

function hasHeader(event: H3Event, name: string, part: string): boolean {
  const value = getRequestHeader(event, name)
  return typeof value === 'string' && value.toLowerCase().includes(part)
}

/**
 * Only a page navigation (`Accept: text/html`) outside `/api/` and `/auth/` gets the Nuxt error page. Everything else
 * gets the JSON body of this handler, so the default Nitro handler (with `url` and the raw message) never answers.
 */
export function wantsJson(event: H3Event): boolean {
  const path = event.path
  if (path.startsWith('/api/') || path.startsWith('/auth/')) return true
  return !hasHeader(event, 'accept', 'text/html')
}

/**
 * The JSON body of an error. A handled error (thrown by the app with `createError`) keeps its status message (when it is
 * a short phrase without a path or data; else the reason phrase of the status) and its plain `data` without the key `path`. An unhandled or
 * fatal error (a bug, a library error) becomes a generic 500 body without data. The validation error of h3
 * (`Validation Error`) keeps no data: the issues of the schema stay on the server.
 */
export function errorBodyOf(error: Partial<H3Error>, correlationId: string): ErrorBody {
  const sensitive = !!(error.unhandled || error.fatal)
  const statusCode = sensitive ? 500 : Number.isInteger(error.statusCode) && error.statusCode! >= 400 && error.statusCode! <= 599 ? error.statusCode! : 500
  const reason = REASONS[statusCode] ?? (statusCode >= 500 ? GENERIC : 'Error')
  const statusMessage = !sensitive && error.statusMessage && SAFE_MESSAGE.test(error.statusMessage) ? error.statusMessage : reason
  // The router answers an unserved method with `data: { path }`: the body never repeats the path of the request.
  const { path: _path, ...plain } = !sensitive && statusMessage !== 'Validation Error' && isPlainObject(error.data) ? error.data : {}
  const data = Object.keys(plain).length ? plain : undefined
  return { statusCode, statusMessage, message: statusMessage, correlationId, ...(data ? { data } : {}) }
}

const STACK_FRAME = /^\s+at /
/** Most frames in the log line, and most characters of one frame. */
export const MAX_STACK_FRAMES = 20
const MAX_FRAME_LENGTH = 200

/**
 * The frames of a stack (`    at fn (file:line:col)`), without the message. A message can take several lines (for
 * example a Zod error with the field names of the client): no line of it reaches the log, only the `at` lines.
 */
export function stackFrames(stack: string | undefined): string | undefined {
  if (!stack) return undefined
  const frames = stack.split('\n').filter(line => STACK_FRAME.test(line)).slice(0, MAX_STACK_FRAMES)
  return frames.length ? frames.map(line => line.trim().slice(0, MAX_FRAME_LENGTH)).join('\n') : undefined
}

export default async function errorHandler(error: H3Error, event: H3Event): Promise<void> {
  if (event.handled) return
  const correlationId = requestIdOf(event)
  const body = errorBodyOf(error, correlationId)
  if (!wantsJson(event)) {
    // The Nuxt error page puts the message and the data of the error in the payload of the page: the same safe values.
    error.message = body.message
    error.statusMessage = body.statusMessage
    error.data = body.data
    return
  }
  if (error.unhandled || error.fatal || body.statusCode >= 500) {
    // The detail stays in the server log, with the correlation id that the client shows. No request data.
    console.error(JSON.stringify({
      type: 'error',
      requestId: correlationId,
      method: event.method,
      path: event.path.split('?')[0],
      statusCode: body.statusCode,
      unhandled: !!error.unhandled,
      error: (error.cause instanceof Error ? error.cause.name : error.name) || 'Error',
      // Only the frames: a message (of one line or more) can quote request data.
      stack: stackFrames(error.cause instanceof Error ? error.cause.stack : error.stack),
      at: new Date().toISOString(),
    }))
  }
  setResponseHeaders(event, {
    'content-type': 'application/json',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'x-frame-options': 'DENY',
    'referrer-policy': 'no-referrer',
    'content-security-policy': 'default-src \'none\'; frame-ancestors \'none\'',
  })
  setResponseStatus(event, body.statusCode, body.statusMessage)
  await send(event, JSON.stringify(body))
}

/** Small helpers over `node:http`: JSON replies, errors without internal detail and a bounded body reader. */
import type { IncomingMessage, ServerResponse } from 'node:http'
import { z } from 'zod'

export const MAX_BODY_BYTES = 64 * 1024

/** Error with an HTTP status. The message is safe to show to the client. */
export class HttpError extends Error {
  readonly status: number
  readonly code: string
  readonly headers: Record<string, string>

  constructor(status: number, code: string, message: string, headers: Record<string, string> = {}) {
    super(message)
    this.name = 'HttpError'
    this.status = status
    this.code = code
    this.headers = headers
  }
}

export function sendJson(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  const payload = Buffer.from(JSON.stringify(body))
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': payload.length,
    ...headers,
  })
  res.end(payload)
}

export function sendError(res: ServerResponse, error: HttpError): void {
  if (res.headersSent) {
    res.destroy()
    return
  }
  sendJson(res, error.status, { error: { code: error.code, message: error.message } }, error.headers)
}

/** Reads a JSON object body. An empty body is `{}`. Rejects bodies larger than the limit. */
export async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const declared = req.headers['content-length']
  if (declared !== undefined && Number(declared) > MAX_BODY_BYTES) {
    throw new HttpError(413, 'payload_too_large', 'request body is too large', { Connection: 'close' })
  }
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length
    if (size > MAX_BODY_BYTES) throw new HttpError(413, 'payload_too_large', 'request body is too large', { Connection: 'close' })
    chunks.push(chunk)
  }
  if (size === 0) return {}
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown
  }
  catch {
    throw new HttpError(400, 'invalid_json', 'request body is not valid JSON')
  }
}

/** Parses with a strict schema. The message lists the fields, never the values. */
export function parseWith<S extends z.ZodType>(schema: S, value: unknown): z.output<S> {
  const result = schema.safeParse(value)
  if (result.success) return result.data
  const fields = [...new Set(result.error.issues.map(issue => {
    const path = issue.path.join('.')
    if (issue.code === 'unrecognized_keys') return `unknown field ${issue.keys.join(', ')}`
    return path === '' ? 'body' : path
  }))].slice(0, 8)
  throw new HttpError(400, 'invalid_request', `invalid request: ${fields.join(', ')}`)
}

export function queryObject(url: URL): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [key, value] of url.searchParams) {
    if (Object.hasOwn(out, key)) throw new HttpError(400, 'invalid_request', `invalid request: repeated ${key}`)
    out[key] = value
  }
  return out
}

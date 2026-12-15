// Error bodies and correlation id (AGENTS.md 5.6): server/error-handler.ts and server/utils/request-id.ts.
// The app mounts the handler as Nitro does (onError), with the request hook of server/plugins/request-id.ts.
import { createApp, createError, createRouter, defineEventHandler, getValidatedQuery, toWebHandler } from 'h3'
import { z } from 'zod'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { correlationIdOf } from '#shared/errors/error-view'
import errorHandler, { errorBodyOf, MAX_STACK_FRAMES, stackFrames, wantsJson } from '../error-handler'
import { assignRequestId } from '../utils/request-id'
import { logSecurity } from '../utils/security-log'
import { testRuntimeConfig } from './runtime-config'

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
/** The pattern of the error page (shared/errors/error-view.ts). */
const PAGE_PATTERN = /^[A-Za-z0-9-]{4,64}$/

const router = createRouter()
router.get('/api/conflict', defineEventHandler(() => {
  throw createError({ statusCode: 409, statusMessage: 'Camera busy', data: { reason: 'La cámara está ocupada. Intenta de nuevo.' } })
}))
router.get('/api/bug', defineEventHandler(() => {
  throw new Error('ENOENT: /repo/apps/web/layers/tower/server/utils/secret.ts SELECT * FROM users')
}))
router.get('/api/strict', defineEventHandler(async (event) => {
  await getValidatedQuery(event, z.strictObject({ page: z.coerce.number().int().max(10) }).parse)
  return { ok: true }
}))
router.get('/api/denied', defineEventHandler((event) => {
  logSecurity(event, 'permission_denied', { permission: 'tower:read' })
  throw createError({ statusCode: 403, statusMessage: 'Forbidden' })
}))
router.get('/api/multiline-bug', defineEventHandler(() => {
  // A library error with a message of several lines, like a ZodError that quotes the fields of the client.
  throw new Error('[\n  {\n    "path": ["clientSecretField"],\n    "message": "Invalid input: patient-name-x"\n  }\n]')
}))
router.get('/api/ok', defineEventHandler(() => ({ ok: true })))
const fetch = toWebHandler(createApp({ onRequest: (event) => { assignRequestId(event) }, onError: errorHandler }).use(router))
const get = (path: string, headers: Record<string, string> = {}) => fetch(new Request(new URL(path, testRuntimeConfig.public.appOrigin), { headers }))

let errors: ReturnType<typeof vi.spyOn>
let infos: ReturnType<typeof vi.spyOn>
beforeEach(() => {
  errors = vi.spyOn(console, 'error').mockImplementation(() => undefined)
  infos = vi.spyOn(console, 'info').mockImplementation(() => undefined)
})
afterEach(() => vi.restoreAllMocks())

async function body(res: Response) {
  const text = await res.text()
  return { text, json: JSON.parse(text) as Record<string, unknown> }
}

describe('correlation id', () => {
  it('gives every response a new random id in X-Request-Id, and ignores the id of the client', async () => {
    const a = await get('/api/ok', { 'x-request-id': 'client-chosen-id' })
    const b = await get('/api/ok')
    expect(a.headers.get('x-request-id')).toMatch(ID)
    expect(b.headers.get('x-request-id')).toMatch(ID)
    expect(a.headers.get('x-request-id')).not.toBe(b.headers.get('x-request-id'))
    expect(a.headers.get('x-request-id')).not.toBe('client-chosen-id')
  })

  it('writes the id in the security log line of the request, the same as the header and the error body', async () => {
    const res = await get('/api/denied')
    const { json } = await body(res)
    const line = JSON.parse(String(infos.mock.calls.at(-1)?.[0])) as Record<string, unknown>
    expect(line).toMatchObject({ type: 'security', action: 'permission_denied' })
    expect(line.requestId).toBe(res.headers.get('x-request-id'))
    expect(json.correlationId).toBe(line.requestId)
  })
})

describe('JSON error bodies', () => {
  it('keeps the status message and the plain data of a handled error, with the correlation id', async () => {
    const res = await get('/api/conflict')
    const { json } = await body(res)
    expect(res.status).toBe(409)
    expect(json).toEqual({ statusCode: 409, statusMessage: 'Camera busy', message: 'Camera busy', correlationId: res.headers.get('x-request-id'), data: { reason: 'La cámara está ocupada. Intenta de nuevo.' } })
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(res.headers.get('content-type')).toBe('application/json')
  })

  it('answers a bug with a generic 500: no message, no stack, no path, no SQL; the detail goes to the server log', async () => {
    const res = await get('/api/bug')
    const { json, text } = await body(res)
    expect(res.status).toBe(500)
    expect(json).toEqual({ statusCode: 500, statusMessage: 'Server Error', message: 'Server Error', correlationId: res.headers.get('x-request-id') })
    expect(text).not.toMatch(/stack|\/repo|ENOENT|SELECT|url/i)
    const line = JSON.parse(String(errors.mock.calls.at(-1)?.[0])) as Record<string, unknown>
    expect(line).toMatchObject({ type: 'error', requestId: json.correlationId, statusCode: 500, unhandled: true })
  })

  it('answers a validation error with 400 and without the issues of the schema', async () => {
    for (const path of ['/api/strict?page=99', '/api/strict?page=1&x=1']) {
      const res = await get(path)
      const { json } = await body(res)
      expect(res.status).toBe(400)
      expect(json).toEqual({ statusCode: 400, statusMessage: 'Validation Error', message: 'Validation Error', correlationId: res.headers.get('x-request-id') })
    }
  })

  it('answers an unknown route with a generic 404 body', async () => {
    const res = await get('/api/nothing-here')
    const { json, text } = await body(res)
    expect(res.status).toBe(404)
    expect(Object.keys(json).sort()).toEqual(['correlationId', 'message', 'statusCode', 'statusMessage'])
    expect(text).not.toContain('nothing-here')
  })

  it('gives the error page an id that it accepts (shared/errors/error-view.ts)', async () => {
    const res = await get('/api/conflict')
    const json = (await body(res)).json
    expect(String(json.correlationId)).toMatch(PAGE_PATTERN)
    // A failed $fetch puts the body in `data`; useFetch wraps it once more.
    expect(correlationIdOf({ data: json })).toBe(json.correlationId)
    expect(correlationIdOf({ data: { data: json } })).toBe(json.correlationId)
  })

  it('leaves only a page navigation outside /api and /auth to the Nuxt error page', () => {
    const event = (path: string, accept: string) => ({ path, node: { req: { headers: { accept } } }, headers: new Headers({ accept }) }) as never
    expect(wantsJson(event('/app/tower/nope', 'text/html,application/xhtml+xml'))).toBe(false)
    expect(wantsJson(event('/api/tower/points', '*/*'))).toBe(true)
    expect(wantsJson(event('/api/tower/points', 'text/html'))).toBe(true)
    expect(wantsJson(event('/auth/login', 'text/html'))).toBe(true)
    expect(wantsJson(event('/app/x', 'application/json'))).toBe(true)
    expect(wantsJson(event('/_nuxt/x.js', '*/*'))).toBe(true)
  })

  it('gives the Nuxt error page only the safe message and data', async () => {
    const error = createError({ statusCode: 400, statusMessage: 'Validation Error', message: '[{"path":["returnTo"]}]', data: { issues: [] } })
    const event = { path: '/app/x', handled: false, context: {}, node: { req: { headers: { accept: 'text/html' } }, res: { headersSent: true } }, headers: new Headers({ accept: 'text/html' }) } as never
    await errorHandler(error, event)
    expect([error.message, error.statusMessage, error.data]).toEqual(['Validation Error', 'Validation Error', undefined])
  })

  it('logs a 500 without the first line of the stack (it can quote request data)', async () => {
    await get('/api/bug')
    const line = JSON.parse(String(errors.mock.calls.at(-1)?.[0])) as { stack: string }
    // Only text of the message: the frames always hold the path of the test file (/repo/apps/... in the container).
    expect(line.stack).not.toContain('SELECT')
    expect(line.stack).not.toContain('ENOENT')
    expect(line.stack).not.toContain('secret.ts')
  })

  it('logs only the frames of the stack when the message has several lines', async () => {
    await get('/api/multiline-bug')
    const line = JSON.parse(String(errors.mock.calls.at(-1)?.[0])) as { stack: string }
    expect(line.stack).toBeTruthy()
    expect(line.stack).not.toMatch(/clientSecretField|patient-name-x|path|message/)
    for (const frame of line.stack.split('\n')) expect(frame).toMatch(/^at /)
  })

  it('caps the number and the length of the logged frames', () => {
    const stack = ['Error: a', 'b: "field"', ...Array.from({ length: 50 }, (_, i) => `    at f${i} (${'x'.repeat(500)})`)].join('\n')
    const frames = stackFrames(stack)!.split('\n')
    expect(frames).toHaveLength(MAX_STACK_FRAMES)
    for (const frame of frames) expect(frame.length).toBeLessThanOrEqual(200)
    expect(stackFrames('Error: only a message\nsecond line')).toBeUndefined()
    expect(stackFrames(undefined)).toBeUndefined()
  })

  it('drops the path that the router puts in the data of an unserved method', () => {
    expect(errorBodyOf({ statusCode: 404, statusMessage: 'Not Found', data: { path: '/api/tower/points' } }, 'abcd-1234')).not.toHaveProperty('data')
    expect(errorBodyOf({ statusCode: 409, statusMessage: 'Conflict', data: { path: '/x', reason: 'Punto sin enlace' } }, 'abcd-1234').data).toEqual({ reason: 'Punto sin enlace' })
  })

  it('never builds a body with a stack, a URL or the data of an unhandled error', () => {
    const body = errorBodyOf({ statusCode: 500, statusMessage: 'boom /repo/x', unhandled: true, data: { query: 'SELECT 1' }, stack: 'Error\n at /repo' }, 'abcd-1234')
    expect(body).toEqual({ statusCode: 500, statusMessage: 'Server Error', message: 'Server Error', correlationId: 'abcd-1234' })
    expect(errorBodyOf({ statusCode: 42 }, 'abcd-1234').statusCode).toBe(500)
  })
})

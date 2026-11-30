// Test harness for server handlers (ADR 0014). It mounts the real handler files in an h3 app inside
// the Vitest process. There is no Nuxt server, no Valkey and no IdP.
// Only *.spec.ts files import this module. Nitro does not scan `server/tests`, so it never reaches a build.
import { readdirSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import type { EventHandler, RouterMethod } from 'h3'
import { createApp, createRouter, toWebHandler } from 'h3'
import { permissionsFor } from '#shared/auth/permissions'
import type { AuthContext } from '../utils/authz'
import { testRuntimeConfig } from './runtime-config'

export interface TestUser { sub: string, name: string, roles: string[] }

/** The auth context that `server/middleware/01.auth.ts` builds for a session. Uses the real permission matrix. */
export function authFor(user: TestUser): AuthContext {
  return {
    user: { sub: user.sub, name: user.name, email: `${user.sub}@test.invalid`, roles: user.roles },
    sid: `test-${user.sub}`,
    permissions: permissionsFor(user.roles),
  }
}

export interface HandlerRoute {
  /** File path relative to `server/api`, with `/` separators. Example: `tower/findings/[id]/index.get.ts`. */
  file: string
  method: RouterMethod | 'all'
  /** h3 route path. Example: `/api/tower/findings/:id`. */
  path: string
}

const METHOD_SUFFIX = /\.(get|post|put|patch|delete|head|options)$/
/** Nitro reads handlers with these extensions. */
const HANDLER_EXTENSION = /\.(?:ts|mts|js|mjs)$/

/** Same conversion as Nitro: `[id]` -> `:id`, `[...path]` -> `**:path`, `index` -> nothing, `.post.ts` -> POST. */
export function routeOf(file: string): HandlerRoute {
  const base = file.replace(HANDLER_EXTENSION, '')
  const method = (METHOD_SUFFIX.exec(base)?.[1] ?? 'all') as HandlerRoute['method']
  const segments = base.replace(METHOD_SUFFIX, '').split('/')
    .filter(segment => segment !== 'index')
    .map(segment => segment.replace(/\[\.\.\.(\w+)\]/g, '**:$1').replace(/\[(\w+)\]/g, ':$1'))
  return { file, method, path: `/api/${segments.join('/')}` }
}

/** Every handler file below a `server/api` folder. Test files and type files are not handlers. */
export function handlerFiles(apiDir: string): string[] {
  return readdirSync(apiDir, { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile() && HANDLER_EXTENSION.test(entry.name) && !/\.(?:spec|test)\.\w+$/.test(entry.name) && !entry.name.endsWith('.d.ts'))
    .map(entry => relative(apiDir, join(entry.parentPath, entry.name)).split(sep).join('/'))
    .sort()
}

export type TestFetch = (request: Request, context?: Record<string, unknown>) => Promise<Response>

/**
 * Loads every handler of `apiDir` and mounts it at the route that Nitro gives it.
 * `middleware` runs before the handlers, in order, like the files of `server/middleware`.
 */
export async function createHandlerApp(apiDir: string, middleware: EventHandler[] = []): Promise<{ fetch: TestFetch, routes: HandlerRoute[] }> {
  const router = createRouter()
  const routes: HandlerRoute[] = []
  for (const file of handlerFiles(apiDir)) {
    // A path, not a file URL: the handler and the spec must share one instance of every module they import.
    const module = await import(/* @vite-ignore */ join(apiDir, file)) as { default: EventHandler }
    const route = routeOf(file)
    if (route.method === 'all') router.use(route.path, module.default)
    else router.use(route.path, module.default, route.method)
    routes.push(route)
  }
  const app = createApp()
  for (const handler of middleware) app.use(handler)
  app.use(router)
  return { fetch: toWebHandler(app), routes }
}

export interface TestRequest {
  method?: string
  path: string
  query?: Record<string, string | number | boolean>
  body?: unknown
  headers?: Record<string, string>
  /** Session of the request. `null` or missing: no session (the handler must answer 401). */
  as?: TestUser | null
}

export interface TestResponse {
  status: number
  headers: Headers
  text: string
  /** Raw body bytes (the text drops a UTF-8 byte order mark; these bytes keep it). */
  bytes: Uint8Array
  /** Parsed body when the response is JSON, else undefined. */
  json: unknown
}

/** Sends one request to the app. The `auth` context is what the auth middleware sets after it checks the session. */
export async function request(fetch: TestFetch, req: TestRequest): Promise<TestResponse> {
  const url = new URL(req.path, testRuntimeConfig.public.appOrigin)
  for (const [key, value] of Object.entries(req.query ?? {})) url.searchParams.set(key, String(value))
  const headers = new Headers(req.headers)
  let body: string | undefined
  if (req.body !== undefined) {
    body = JSON.stringify(req.body)
    headers.set('content-type', 'application/json')
  }
  const response = await fetch(
    new Request(url, { method: req.method ?? 'GET', headers, body }),
    req.as ? { auth: authFor(req.as) } : {},
  )
  const bytes = new Uint8Array(await response.arrayBuffer())
  // Same decoding as `Response.text()`: UTF-8, without the byte order mark.
  const text = new TextDecoder().decode(bytes)
  let json: unknown
  if ((response.headers.get('content-type') ?? '').includes('application/json') && text) json = JSON.parse(text)
  return { status: response.status, headers: response.headers, text, bytes, json }
}

/** Replaces `:name` segments of a route path. Example: `fill('/api/x/:id', { id: 'P-01' })`. */
export function fill(path: string, params: Record<string, string> = {}): string {
  return path.replace(/:(\w+)/g, (_, name: string) => {
    const value = params[name]
    if (value === undefined) throw new Error(`Missing route param "${name}" for ${path}`)
    return encodeURIComponent(value)
  })
}

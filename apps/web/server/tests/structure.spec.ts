// Guards the list of server entry points (ADR 0014). The auth middleware protects `/api` only, and the
// handler tests cover `server/api` only: a new route, middleware or plugin outside these lists needs a
// review and its own tests. Update the list in the same change.
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { handlerFiles } from './harness'

const dir = (relative: string) => fileURLToPath(new URL(relative, import.meta.url))
const files = (relative: string) => (existsSync(dir(relative)) ? handlerFiles(dir(relative)) : [])
const LAYERS = dir('../../layers')

describe('server entry points', () => {
  it('has only the OIDC routes outside /api', () => {
    expect(files('../routes')).toEqual(['auth/callback.get.ts', 'auth/login.get.ts', 'auth/logout.post.ts'])
  })

  // Nitro runs the global middlewares in file name order, before the layer middlewares and the nuxt-security
  // handlers. The body limit is first: nothing may read a body before it (server/utils/body-limit.ts).
  it('has the four global middlewares in this order: body limit, rate limit, session, origin', () => {
    expect(files('../middleware')).toEqual(['00.body-limit.ts', '00.rate-limit.ts', '01.auth.ts', '02.origin.ts'])
  })

  // The request hook of the correlation id runs before every middleware (AGENTS.md 5.6). No task.
  it('has only the plugins of the correlation id, the database close and the session clear, and no task', () => {
    expect(files('../plugins')).toEqual(['db.ts', 'request-id.ts', 'session-clear.ts'])
    expect(files('../tasks')).toEqual([])
  })

  it('puts the error handler of the app before the Nuxt one (generic JSON error body)', () => {
    expect(existsSync(dir('../error-handler.ts'))).toBe(true)
    expect(readFileSync(dir('../../nuxt.config.ts'), 'utf8')).toMatch(/'nitro:config'\(config\) \{[\s\S]*?config\.errorHandler = \[fileURLToPath\(new URL\('\.\/server\/error-handler\.ts', import\.meta\.url\)\), \.\.\.nuxtHandlers\]/)
  })

  it.each(readdirSync(LAYERS))('layer %s has handlers under server/api only', (layer) => {
    const server = `../../layers/${layer}/server`
    expect(files(`${server}/routes`), 'a layer route outside /api has no session check').toEqual([])
    expect(files(`${server}/tasks`)).toEqual([])
    // Known files of the layers. A new middleware or plugin runs on every request: review it.
    expect({ middleware: files(`${server}/middleware`), plugins: files(`${server}/plugins`) }).toEqual(
      layer === 'tower' ? { middleware: ['tower-no-store.ts'], plugins: ['tower-edge.ts', 'tower-guard.ts', 'tower-store.ts'] } : { middleware: [], plugins: [] },
    )
    expect(existsSync(dir(`${server}/tests/handlers.spec.ts`)) || files(`${server}/api`).length === 0, 'a layer with handlers needs server/tests/handlers.spec.ts').toBe(true)
    // The generated tests of the rows (401, 403, 404, 400 and correct case) live in handlers-rows-*.spec.ts.
    expect(existsSync(dir(`${server}/tests/handlers-rows-1.spec.ts`)) || files(`${server}/api`).length === 0, 'a layer with handlers needs server/tests/handlers-rows-*.spec.ts').toBe(true)
  })
})

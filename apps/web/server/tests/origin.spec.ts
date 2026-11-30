// Tests of the CSRF defense (`server/middleware/02.origin.ts`): a request that changes state must come
// from the origin of the application.
import { createApp, eventHandler, toWebHandler } from 'h3'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import originMiddleware from '../middleware/02.origin'
import { testRuntimeConfig } from './runtime-config'

const app = createApp()
app.use(originMiddleware)
app.use(eventHandler(() => 'passed'))
const fetch = toWebHandler(app)
const ORIGIN = testRuntimeConfig.public.appOrigin

async function status(method: string, path: string, headers: Record<string, string> = {}): Promise<number> {
  return (await fetch(new Request(new URL(path, ORIGIN), { method, headers }))).status
}

beforeAll(() => {
  vi.spyOn(console, 'info').mockImplementation(() => undefined)
})

describe('origin check of state-changing requests', () => {
  it.each(['POST', 'PUT', 'PATCH', 'DELETE'])('rejects %s without Origin and without Sec-Fetch-Site', async (method) => {
    expect(await status(method, '/api/tower/incidents')).toBe(403)
  })

  it('rejects another origin, also when Sec-Fetch-Site says same-origin', async () => {
    expect(await status('POST', '/api/tower/incidents', { origin: 'https://evil.example' })).toBe(403)
    expect(await status('POST', '/api/tower/incidents', { 'origin': 'https://evil.example', 'sec-fetch-site': 'same-origin' })).toBe(403)
    expect(await status('POST', '/api/tower/incidents', { origin: `${ORIGIN}.evil.example` })).toBe(403)
    expect(await status('POST', '/api/tower/incidents', { origin: 'null' })).toBe(403)
  })

  it('rejects a cross-site or same-site request without Origin', async () => {
    expect(await status('POST', '/api/tower/incidents', { 'sec-fetch-site': 'cross-site' })).toBe(403)
    expect(await status('POST', '/api/tower/incidents', { 'sec-fetch-site': 'same-site' })).toBe(403)
  })

  it('accepts the origin of the application', async () => {
    expect(await status('POST', '/api/tower/incidents', { origin: ORIGIN })).toBe(200)
    expect(await status('DELETE', '/api/tower/zones/Z-P02-BER', { 'sec-fetch-site': 'same-origin' })).toBe(200)
  })

  it('checks the auth routes too', async () => {
    expect(await status('POST', '/auth/logout')).toBe(403)
    expect(await status('POST', '/auth/logout', { origin: ORIGIN })).toBe(200)
  })

  it('does not check safe methods', async () => {
    expect(await status('GET', '/api/tower/points')).toBe(200)
    expect(await status('HEAD', '/api/tower/points')).toBe(200)
  })
})

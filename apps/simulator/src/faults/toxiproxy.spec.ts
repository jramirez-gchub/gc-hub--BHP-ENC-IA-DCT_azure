import { afterEach, describe, expect, it } from 'vitest'
import { createToxiproxyClient } from './toxiproxy.ts'
import { FakeToxiproxy, TOKEN } from './test-support.ts'

const servers: FakeToxiproxy[] = []
afterEach(async () => { for (const s of servers.splice(0)) await s.close() })

async function start(): Promise<FakeToxiproxy> {
  const s = new FakeToxiproxy()
  await s.listen()
  servers.push(s)
  return s
}

describe('Toxiproxy client', () => {
  it('sends the bearer token on every request and parses the proxy list', async () => {
    const s = await start()
    const client = createToxiproxyClient({ baseUrl: s.url, token: TOKEN })
    expect((await client.proxies()).map(p => p.name)).toEqual(['mqtt', 'web', 'relay'])
    await client.setEnabled('mqtt', false)
    await client.addToxic('mqtt', { name: 'sim-x-upstream', type: 'latency', stream: 'upstream', attributes: { latency: 5 } })
    await client.removeToxic('mqtt', 'sim-x-upstream')
    await client.removeToxic('mqtt', 'sim-gone')
    expect(s.requests.every(r => r.auth === `Bearer ${TOKEN}`)).toBe(true)
    expect(s.requests.map(r => `${r.method} ${r.path}`)).toEqual([
      'GET /proxies', 'POST /proxies/mqtt', 'POST /proxies/mqtt/toxics', 'DELETE /proxies/mqtt/toxics/sim-x-upstream', 'DELETE /proxies/mqtt/toxics/sim-gone',
    ])
    expect(s.requests[2]?.body).toMatchObject({ name: 'sim-x-upstream', toxicity: 1, attributes: { latency: 5 } })
  })

  it('fails without the right token (401) and when the server is down', async () => {
    const s = await start()
    await expect(createToxiproxyClient({ baseUrl: s.url, token: 'wrong-token-wrong-token-12345' }).proxies()).rejects.toThrow('answered 401')
    await expect(createToxiproxyClient({ baseUrl: s.url }).proxies()).rejects.toThrow('answered 401')
    await s.close()
    await expect(createToxiproxyClient({ baseUrl: s.url, token: TOKEN, timeoutMs: 500 }).proxies()).rejects.toThrow('does not answer')
  })

  it('refuses names that could change the path', async () => {
    const s = await start()
    const client = createToxiproxyClient({ baseUrl: s.url, token: TOKEN })
    await expect(client.setEnabled('../reset', true)).rejects.toThrow(RangeError)
    await expect(client.removeToxic('mqtt', 'a/b')).rejects.toThrow(RangeError)
  })

  it('does not put the token in an error message', async () => {
    const s = await start()
    const error = await createToxiproxyClient({ baseUrl: s.url, token: 'wrong-token-wrong-token-12345' }).proxies().catch((e: Error) => e)
    expect(String((error as Error).message)).not.toContain('wrong-token')
  })
})

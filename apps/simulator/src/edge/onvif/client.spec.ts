import { createServer } from 'node:http'
import type { IncomingMessage, Server, ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { OnvifClient, OnvifClientError } from './client.ts'

/** In-process "cameras" that behave badly. Each test starts one on a free loopback port. */
const servers: Server[] = []
const clients: OnvifClient[] = []

afterEach(async () => {
  for (const client of clients.splice(0)) client.destroy()
  for (const server of servers.splice(0)) {
    server.closeAllConnections()
    await new Promise<void>(resolve => server.close(() => resolve()))
  }
})

async function camera(handler: (req: IncomingMessage, res: ServerResponse) => void): Promise<string> {
  const server = createServer(handler)
  servers.push(server)
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}/onvif/device_service`
}

function client(url: string, extra: Partial<ConstructorParameters<typeof OnvifClient>[0]> = {}): OnvifClient {
  const c = new OnvifClient({ url, username: 'edge', password: 'not-a-real-password', timeoutMs: 5000, ...extra })
  clients.push(c)
  return c
}

/** Runs `action` and measures the longest gap between two ticks of a 10 ms timer: a blocked event loop shows up. */
async function measure(action: () => Promise<unknown>): Promise<{ error: unknown, totalMs: number, maxGapMs: number }> {
  let last = performance.now()
  let maxGapMs = 0
  const ticker = setInterval(() => {
    const now = performance.now()
    maxGapMs = Math.max(maxGapMs, now - last)
    last = now
  }, 10)
  const start = performance.now()
  let error: unknown = null
  try {
    await action()
  }
  catch (caught) {
    error = caught
  }
  const totalMs = performance.now() - start
  clearInterval(ticker)
  return { error, totalMs, maxGapMs }
}

describe('OnvifClient against a hostile camera', () => {
  it('cuts a 1 MB answer made of xmlns attributes at the size cap, fast and without blocking the event loop', async () => {
    const block = '<a xmlns:x="urn:x" xmlns:y="urn:y" xmlns:z="urn:z"/>'
    const body = `<s:Envelope xmlns:s="http://www.w3.org/2003/05/soap-envelope"><s:Body>${block.repeat(Math.ceil(1_000_000 / block.length))}</s:Body></s:Envelope>`
    const url = await camera((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/soap+xml', 'Content-Length': Buffer.byteLength(body) })
      res.end(body)
    })
    const result = await measure(() => client(url).connect())
    expect(result.error).toBeInstanceOf(OnvifClientError)
    expect((result.error as Error).message).toBe('camera response too large')
    expect(result.totalMs).toBeLessThan(1000)
    expect(result.maxGapMs).toBeLessThan(250)
  })

  it('cuts an answer that streams forever', async () => {
    const chunk = Buffer.alloc(16 * 1024, 0x20)
    const url = await camera((req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/soap+xml' })
      const pump = (): void => {
        while (!res.destroyed && res.write(chunk)) { /* fill the socket buffer */ }
        if (!res.destroyed) res.once('drain', pump)
      }
      pump()
      req.socket.on('error', () => undefined)
    })
    const result = await measure(() => client(url).connect())
    expect(result.error).toBeInstanceOf(OnvifClientError)
    expect((result.error as Error).message).toBe('camera response too large')
    expect(result.totalMs).toBeLessThan(1000)
    expect(result.maxGapMs).toBeLessThan(250)
  })

  it('cuts a slow-drip answer at the total time cap', async () => {
    const url = await camera((req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/soap+xml' })
      const timer = setInterval(() => { res.write(' ') }, 20)
      res.on('close', () => clearInterval(timer))
      req.socket.on('error', () => undefined)
    })
    const result = await measure(() => client(url, { maxResponseMs: 300 }).connect())
    expect(result.error).toBeInstanceOf(OnvifClientError)
    expect((result.error as Error).message).toBe('camera response too slow')
    expect(result.totalMs).toBeGreaterThanOrEqual(250)
    expect(result.totalMs).toBeLessThan(1000)
    expect(result.maxGapMs).toBeLessThan(250)
  })
})

describe('OnvifClient Digest policy', () => {
  function challengeCamera(header: string | string[]): { url: Promise<string>, requests: (string | undefined)[] } {
    const requests: (string | undefined)[] = []
    const url = camera((req, res) => {
      requests.push(req.headers.authorization)
      req.resume()
      if (req.headers.authorization === undefined) {
        res.writeHead(401, Array.isArray(header) ? header.map(h => ['WWW-Authenticate', h]) : [['WWW-Authenticate', header]])
        res.end()
      }
      else {
        res.writeHead(500)
        res.end()
      }
    })
    return { url, requests }
  }

  it('refuses a challenge that offers MD5 only (no algorithm means MD5) and sends no answer', async () => {
    const { url, requests } = challengeCamera('Digest realm="cam", nonce="abc123", qop="auth"')
    const error = await client(await url).connect().catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(OnvifClientError)
    expect((error as Error).message).toBe('digest algorithm below the minimum')
    expect(requests).toEqual([undefined])
  })

  it('refuses an explicit MD5 challenge, and MD5-sess', async () => {
    for (const algorithm of ['MD5', 'MD5-sess']) {
      const { url, requests } = challengeCamera(`Digest realm="cam", nonce="abc123", qop="auth", algorithm=${algorithm}`)
      const error = await client(await url).connect().catch((caught: unknown) => caught)
      expect((error as Error).message).toBe('digest algorithm below the minimum')
      expect(requests).toEqual([undefined])
    }
  })

  it('answers a SHA-256 challenge, even when an MD5 challenge comes first', async () => {
    // Two challenge headers (RFC 7616 section 3.7): the MD5 one is dropped, the SHA-256 one is used.
    const { url, requests } = challengeCamera([
      'Digest realm="cam", nonce="n1", qop="auth"',
      'Digest realm="cam", nonce="n2", qop="auth", algorithm=SHA-256',
    ])
    await client(await url).connect().catch(() => undefined)
    expect(requests).toHaveLength(2)
    expect(requests[1]).toMatch(/^Digest .*algorithm=SHA-256/)
    expect(requests[1]).toContain('nonce="n2"')
  })

  it('accepts MD5 only when it is allowed on purpose', async () => {
    const { url, requests } = challengeCamera('Digest realm="cam", nonce="abc123", qop="auth"')
    await client(await url, { allowMd5: true }).connect().catch(() => undefined)
    expect(requests).toHaveLength(2)
  })
})

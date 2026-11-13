import { createHash, randomUUID } from 'node:crypto'
import { readdirSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { IncomingHttpHeaders } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { EvidenceUploader } from './uploader.ts'
import type { FetchFn } from './uploader.ts'
import { silentLogger, tempDir } from './test-support.ts'

const dirs: string[] = []
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })

const TOKEN = 'upload-token-for-tests-only-0000'

function setup(statuses: (number | 'network')[], maxAttempts = 5) {
  const dir = tempDir()
  dirs.push(dir)
  const file = join(dir, 'thumb.jpg')
  const body = Buffer.from('not really a jpeg, just bytes')
  writeFileSync(file, body)
  const calls: { url: string, init: RequestInit }[] = []
  let index = 0
  const fetchFn: FetchFn = (url, init) => {
    calls.push({ url, init })
    const next = statuses[Math.min(index++, statuses.length - 1)]
    return next === 'network' ? Promise.reject(new Error('socket hang up')) : Promise.resolve({ status: next ?? 500 })
  }
  let now = 1_000_000
  const log = silentLogger()
  const make = (): EvidenceUploader => new EvidenceUploader({
    dir: join(dir, 'uploads'), cloudUrl: 'http://web:3100', token: TOKEN, pointId: 'P-01', fetch: fetchFn, now: () => now, log, maxAttempts, baseDelayMs: 1000, maxDelayMs: 8000,
  })
  const job = { findingId: randomUUID(), kind: 'thumbnail' as const, path: file, sha256: createHash('sha256').update(body).digest('hex'), bytes: body.length }
  return { make, job, calls, advance: (ms: number) => { now += ms }, log, dir }
}

describe('EvidenceUploader', () => {
  it('sends the documented PUT request', async () => {
    const t = setup([201])
    const uploader = t.make()
    uploader.enqueue(t.job)
    await uploader.runDue()
    expect(uploader.pending).toBe(0)
    const { url, init } = t.calls[0] as { url: string, init: RequestInit & { duplex?: string } }
    expect(url).toBe(`http://web:3100/api/edge/v1/evidence/${t.job.findingId}/thumbnail`)
    expect(init.method).toBe('PUT')
    expect(init.duplex).toBe('half')
    expect(init.redirect).toBe('error')
    expect(init.headers).toEqual({
      'Authorization': `Bearer ${TOKEN}`,
      'Content-Type': 'image/jpeg',
      'Content-Length': String(t.job.bytes),
      'X-Content-SHA256': t.job.sha256,
      'X-Point-Id': 'P-01',
    })
  })

  it('treats 409 as done', async () => {
    const t = setup([409])
    const uploader = t.make()
    uploader.enqueue(t.job)
    await uploader.runDue()
    expect(uploader.pending).toBe(0)
  })

  it('retries 404, 5xx and network errors with exponential backoff, then succeeds', async () => {
    const t = setup([404, 503, 'network', 200])
    const uploader = t.make()
    uploader.enqueue(t.job)
    await uploader.runDue()
    expect(uploader.pending).toBe(1)
    await uploader.runDue()
    expect(t.calls).toHaveLength(1)
    t.advance(1000)
    await uploader.runDue()
    t.advance(1999)
    await uploader.runDue()
    expect(t.calls).toHaveLength(2)
    t.advance(1)
    await uploader.runDue()
    expect(t.calls).toHaveLength(3)
    t.advance(4000)
    await uploader.runDue()
    expect(t.calls).toHaveLength(4)
    expect(uploader.pending).toBe(0)
  })

  it('gives up after the bounded number of attempts', async () => {
    const t = setup([500], 3)
    const uploader = t.make()
    uploader.enqueue(t.job)
    for (let i = 0; i < 6; i++) {
      await uploader.runDue()
      t.advance(10_000)
    }
    expect(t.calls).toHaveLength(3)
    expect(uploader.pending).toBe(0)
    expect(t.log.errors).toContain('evidence upload gave up')
  })

  it('does not retry a final status such as 401', async () => {
    const t = setup([401])
    const uploader = t.make()
    uploader.enqueue(t.job)
    await uploader.runDue()
    expect(uploader.pending).toBe(0)
    expect(t.log.errors).toContain('evidence upload failed for good')
  })

  it('resumes the pending jobs and the attempt count after a restart', async () => {
    const t = setup([503, 200])
    const first = t.make()
    first.enqueue(t.job)
    await first.runDue()
    const second = t.make()
    expect(second.jobs()).toHaveLength(1)
    expect(second.jobs()[0]?.attempts).toBe(1)
    t.advance(1000)
    await second.runDue()
    expect(second.pending).toBe(0)
    expect(readdirSync(join(t.dir, 'uploads'))).toEqual([])
  })

  it('drops a job whose file changed or is gone, and never logs the token', async () => {
    const t = setup([200])
    const uploader = t.make()
    uploader.enqueue({ ...t.job, bytes: t.job.bytes + 1 })
    await uploader.runDue()
    expect(uploader.pending).toBe(0)
    expect(t.calls).toHaveLength(0)
    expect(JSON.stringify([t.log.warnings, t.log.errors])).not.toContain(TOKEN)
  })

  it('streams the real file over HTTP with the documented headers (real fetch, local server)', async () => {
    const t = setup([])
    const received: { headers: IncomingHttpHeaders, url: string | undefined, body: Buffer }[] = []
    const server = createServer((req, res) => {
      const chunks: Buffer[] = []
      req.on('data', (chunk: Buffer) => chunks.push(chunk))
      req.on('end', () => {
        received.push({ headers: req.headers, url: req.url, body: Buffer.concat(chunks) })
        res.writeHead(201).end()
      })
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    try {
      const { port } = server.address() as AddressInfo
      const uploader = new EvidenceUploader({ dir: join(t.dir, 'real'), cloudUrl: `http://127.0.0.1:${port}`, token: TOKEN, pointId: 'P-01', log: silentLogger() })
      uploader.enqueue(t.job)
      await uploader.runDue()
      expect(uploader.pending).toBe(0)
      const [request] = received
      expect(request?.url).toBe(`/api/edge/v1/evidence/${t.job.findingId}/thumbnail`)
      expect(request?.headers).toMatchObject({ 'authorization': `Bearer ${TOKEN}`, 'content-type': 'image/jpeg', 'content-length': String(t.job.bytes), 'x-content-sha256': t.job.sha256, 'x-point-id': 'P-01' })
      expect(createHash('sha256').update(request?.body ?? Buffer.alloc(0)).digest('hex')).toBe(t.job.sha256)
    }
    finally {
      await new Promise<void>(resolve => server.close(() => resolve()))
    }
  })
})

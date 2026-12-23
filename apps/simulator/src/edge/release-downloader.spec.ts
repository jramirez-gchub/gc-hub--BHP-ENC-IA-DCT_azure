import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { ReleaseDownloader } from './release-downloader.ts'
import type { DownloadFetchFn } from './release-downloader.ts'
import { silentLogger, tempDir } from './test-support.ts'

const dirs: string[] = []
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })

const TOKEN = 'release-token-for-tests-only-000'
const CONTENT = Buffer.from(Array.from({ length: 5000 }, (_, i) => (i * 7) % 256))
const ARTIFACT = { name: 'epp-v1.4.onnx', sha256: createHash('sha256').update(CONTENT).digest('hex'), bytes: CONTENT.length }

type Step = number | 'network' | { status: number, body?: Buffer, headers?: Record<string, string> }

function setup(steps: Step[], maxAttempts = 4) {
  const dir = tempDir()
  dirs.push(dir)
  const calls: { url: string, init: RequestInit }[] = []
  const sleeps: number[] = []
  let index = 0
  const fetchFn: DownloadFetchFn = (url, init) => {
    calls.push({ url, init })
    const step = steps[Math.min(index++, steps.length - 1)] ?? 500
    if (step === 'network') return Promise.reject(new Error('socket hang up'))
    const s = typeof step === 'number' ? { status: step } : step
    return Promise.resolve(new Response(s.body === undefined ? null : new Uint8Array(s.body), { status: s.status, headers: s.headers ?? {} }))
  }
  const log = silentLogger()
  const downloader = new ReleaseDownloader({
    cloudUrl: 'http://web:3100', token: TOKEN, pointId: 'P-01', log, fetch: fetchFn, sleep: (ms) => { sleeps.push(ms); return Promise.resolve() }, maxAttempts, baseDelayMs: 100, maxDelayMs: 1000,
  })
  const releaseId = randomUUID()
  const target = join(dir, 'download')
  return { downloader, calls, sleeps, log, releaseId, target, run: (artifact = ARTIFACT) => downloader.download({ releaseId, artifact, dir: target }) }
}

const headersOf = (init: RequestInit): Record<string, string> => init.headers as Record<string, string>

describe('ReleaseDownloader', () => {
  it('downloads the whole file with the documented request and never follows a redirect', async () => {
    const t = setup([{ status: 200, body: CONTENT }])
    const outcome = await t.run()
    expect(outcome).toEqual({ kind: 'ok', path: join(t.target, ARTIFACT.name) })
    expect(readFileSync(join(t.target, ARTIFACT.name))).toEqual(CONTENT)
    expect(existsSync(join(t.target, `${ARTIFACT.name}.part`))).toBe(false)
    const [call] = t.calls
    expect(call?.url).toBe(`http://web:3100/api/edge/v1/releases/${t.releaseId}/artifacts/epp-v1.4.onnx`)
    expect(call?.init.method).toBe('GET')
    expect(call?.init.redirect).toBe('error')
    expect(headersOf(call!.init)).toEqual({ 'Authorization': `Bearer ${TOKEN}`, 'X-Point-Id': 'P-01' })
  })

  it('treats a redirect status as final and does not retry it', async () => {
    const t = setup([{ status: 302, headers: { location: 'http://evil.example/x' } }])
    expect(await t.run()).toEqual({ kind: 'download_failed', reason: 'status 302' })
    expect(t.calls).toHaveLength(1)
  })

  it('resumes with a Range request from the size of the .part file (206)', async () => {
    const t = setup([{ status: 206, body: CONTENT.subarray(1200), headers: { 'content-range': `bytes 1200-${CONTENT.length - 1}/${CONTENT.length}` } }])
    const part = join(t.target, `${ARTIFACT.name}.part`)
    mkdirSync(t.target, { recursive: true })
    writeFileSync(part, CONTENT.subarray(0, 1200))
    expect((await t.run()).kind).toBe('ok')
    expect(headersOf(t.calls[0]!.init).Range).toBe('bytes=1200-')
    expect(readFileSync(join(t.target, ARTIFACT.name))).toEqual(CONTENT)
  })

  it('starts again from 0 when the server answers 200 to a Range request', async () => {
    const t = setup([{ status: 200, body: CONTENT }])
    mkdirSync(t.target, { recursive: true })
    // A wrong prefix: if the edge appended to it, the hash would not match.
    writeFileSync(join(t.target, `${ARTIFACT.name}.part`), Buffer.alloc(1000, 0xaa))
    expect((await t.run()).kind).toBe('ok')
    expect(headersOf(t.calls[0]!.init).Range).toBe('bytes=1000-')
    expect(readFileSync(join(t.target, ARTIFACT.name))).toEqual(CONTENT)
  })

  it('resumes after a broken transfer: retries 503 and network errors with backoff, then succeeds', async () => {
    let call = 0
    const t = setup([])
    const fetchFn: DownloadFetchFn = (_url, init) => {
      call++
      t.calls.push({ url: _url, init })
      if (call === 1) return Promise.resolve(new Response(null, { status: 503 }))
      if (call === 2) return Promise.reject(new Error('reset'))
      if (call === 3) {
        // Sends 2000 bytes, then the stream breaks.
        let pulls = 0
        const body = new ReadableStream<Uint8Array>({
          pull(controller): Promise<void> | undefined {
            if (pulls++ === 0) {
              controller.enqueue(new Uint8Array(CONTENT.subarray(0, 2000)))
              return undefined
            }
            // The break comes a little later, after the first chunk reached the edge.
            return new Promise<void>((resolve) => { setTimeout(() => { controller.error(new Error('connection reset')); resolve() }, 20) })
          },
        })
        return Promise.resolve(new Response(body, { status: 200 }))
      }
      return Promise.resolve(new Response(new Uint8Array(CONTENT.subarray(2000)), { status: 206, headers: { 'content-range': `bytes 2000-${CONTENT.length - 1}/${CONTENT.length}` } }))
    }
    const downloader = new ReleaseDownloader({ cloudUrl: 'http://web:3100', token: TOKEN, pointId: 'P-01', log: t.log, fetch: fetchFn, sleep: (ms) => { t.sleeps.push(ms); return Promise.resolve() }, maxAttempts: 5, baseDelayMs: 100, maxDelayMs: 1000 })
    const outcome = await downloader.download({ releaseId: t.releaseId, artifact: ARTIFACT, dir: t.target })
    expect([outcome, t.calls.map(c => headersOf(c.init).Range)]).toEqual([{ kind: 'ok', path: join(t.target, ARTIFACT.name) }, [undefined, undefined, undefined, 'bytes=2000-']])
    expect(t.sleeps).toEqual([100, 200, 400])
    expect(headersOf(t.calls[3]!.init).Range).toBe('bytes=2000-')
    expect(readFileSync(join(t.target, ARTIFACT.name))).toEqual(CONTENT)
  })

  it('reports hash_mismatch for wrong content and deletes the partial file', async () => {
    const wrong = Buffer.from(CONTENT)
    wrong[2500] = (wrong[2500] ?? 0) ^ 0xff
    const t = setup([{ status: 200, body: wrong }])
    expect(await t.run()).toEqual({ kind: 'hash_mismatch' })
    expect(existsSync(join(t.target, ARTIFACT.name))).toBe(false)
    expect(existsSync(join(t.target, `${ARTIFACT.name}.part`))).toBe(false)
  })

  it('reports hash_mismatch for a file longer than the release says', async () => {
    const t = setup([{ status: 200, body: Buffer.concat([CONTENT, Buffer.from('extra')]) }])
    expect(await t.run()).toEqual({ kind: 'hash_mismatch' })
  })

  it('gives up after the bounded number of attempts and treats 404 and 401 as final', async () => {
    const busy = setup([429], 3)
    expect(await busy.run()).toEqual({ kind: 'download_failed', reason: 'gave up' })
    expect(busy.calls).toHaveLength(3)
    for (const status of [404, 401]) {
      const t = setup([status])
      expect(await t.run()).toEqual({ kind: 'download_failed', reason: `status ${status}` })
      expect(t.calls).toHaveLength(1)
      expect(JSON.stringify([t.log.warnings, t.log.errors])).not.toContain(TOKEN)
    }
  })

  it('refuses an artifact name with a path', async () => {
    const t = setup([200])
    expect((await t.run({ ...ARTIFACT, name: '../x' })).kind).toBe('download_failed')
    expect(t.calls).toHaveLength(0)
  })

  it('downloads over real HTTP with Range support (real fetch, local server)', async () => {
    const t = setup([])
    const ranges: (string | undefined)[] = []
    const server = createServer((req, res) => {
      ranges.push(req.headers.range)
      expect(req.headers.authorization).toBe(`Bearer ${TOKEN}`)
      const match = /^bytes=(\d+)-$/.exec(req.headers.range ?? '')
      if (match === null) {
        res.writeHead(200, { 'content-length': String(CONTENT.length) }).end(CONTENT)
        return
      }
      const start = Number(match[1])
      res.writeHead(206, { 'content-range': `bytes ${start}-${CONTENT.length - 1}/${CONTENT.length}` }).end(CONTENT.subarray(start))
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    try {
      const { port } = server.address() as AddressInfo
      const downloader = new ReleaseDownloader({ cloudUrl: `http://127.0.0.1:${port}`, token: TOKEN, pointId: 'P-01', log: silentLogger() })
      mkdirSync(t.target, { recursive: true })
      writeFileSync(join(t.target, `${ARTIFACT.name}.part`), CONTENT.subarray(0, 3000))
      const outcome = await downloader.download({ releaseId: t.releaseId, artifact: ARTIFACT, dir: t.target })
      expect(outcome.kind).toBe('ok')
      expect(ranges).toEqual(['bytes=3000-'])
      expect(readFileSync(join(t.target, ARTIFACT.name))).toEqual(CONTENT)
    }
    finally {
      await new Promise<void>(resolve => server.close(() => resolve()))
    }
  })
})

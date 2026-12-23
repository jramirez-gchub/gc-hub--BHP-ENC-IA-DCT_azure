/**
 * Evidence upload of the edge. One persisted job per file. The jobs survive a restart.
 *
 * HTTP contract (cloud side):
 *   PUT {cloudUrl}/api/edge/v1/evidence/{findingId}/{thumbnail|clip}
 *   Authorization: Bearer <upload token>   Content-Type: image/jpeg | video/mp4
 *   Content-Length: <bytes>                X-Content-SHA256: <hex>        X-Point-Id: P-01
 *   Body: the raw file (streamed).
 * 200 and 201 mean stored. 409 means already complete. 404 (finding not known yet), 408, 425, 429, 5xx and
 * network errors are retried with exponential backoff, at most `maxAttempts` times. Other statuses are final.
 * The token is never logged.
 */
import { createReadStream, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { z } from 'zod'
import type { Logger } from '../runtime/context.ts'

export const EVIDENCE_KINDS = ['thumbnail', 'clip'] as const
export type EvidenceFileKind = (typeof EVIDENCE_KINDS)[number]

export const CONTENT_TYPES: Record<EvidenceFileKind, string> = { thumbnail: 'image/jpeg', clip: 'video/mp4' }

const jobSchema = z.strictObject({
  findingId: z.uuid(),
  kind: z.enum(EVIDENCE_KINDS),
  path: z.string().min(1).max(500),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  bytes: z.number().int().min(1),
  attempts: z.number().int().min(0),
  /** Epoch ms of the next attempt. */
  nextAttemptAt: z.number().int().min(0),
})
export type UploadJob = z.infer<typeof jobSchema>

export type FetchFn = (url: string, init: RequestInit & { duplex?: 'half' }) => Promise<Pick<Response, 'status'>>

export interface UploaderOptions {
  /** Folder of the job files. */
  dir: string
  cloudUrl: string
  token: string
  pointId: string
  fetch?: FetchFn
  /** Epoch ms clock. Tests inject a fake one. */
  now?: () => number
  log: Logger
  timeoutMs?: number
  maxAttempts?: number
  baseDelayMs?: number
  maxDelayMs?: number
  /** Called once per job when it ends: stored, refused for good, or given up after the last attempt. */
  onResult?: (job: { findingId: string, kind: EvidenceFileKind }, outcome: 'uploaded' | 'rejected' | 'gave_up') => void
}

export type AttemptOutcome = 'done' | 'retry' | 'failed'

export class EvidenceUploader {
  readonly #o: Required<Omit<UploaderOptions, 'fetch' | 'now' | 'onResult'>> & Pick<UploaderOptions, 'onResult'> & { fetch: FetchFn, now: () => number }
  readonly #jobs = new Map<string, UploadJob>()
  #timer: ReturnType<typeof setInterval> | null = null
  #running = false

  constructor(options: UploaderOptions) {
    this.#o = {
      timeoutMs: 30_000,
      maxAttempts: 8,
      baseDelayMs: 1000,
      maxDelayMs: 60_000,
      ...options,
      fetch: options.fetch ?? ((url, init) => fetch(url, init)),
      now: options.now ?? (() => Date.now()),
    }
    mkdirSync(options.dir, { recursive: true, mode: 0o700 })
    this.#load()
  }

  get pending(): number { return this.#jobs.size }

  jobs(): UploadJob[] { return [...this.#jobs.values()] }

  /** Persists a job. It runs on the next `runDue`. */
  enqueue(job: Omit<UploadJob, 'attempts' | 'nextAttemptAt'>): void {
    const full: UploadJob = jobSchema.parse({ ...job, attempts: 0, nextAttemptAt: 0 })
    this.#jobs.set(key(full), full)
    this.#persist(full)
  }

  start(periodMs = 1000): void {
    if (this.#timer !== null) return
    this.#timer = setInterval(() => { void this.runDue() }, periodMs)
    this.#timer.unref()
  }

  stop(): void {
    if (this.#timer !== null) clearInterval(this.#timer)
    this.#timer = null
  }

  /** Runs every job that is due, one after the other. Never throws. */
  async runDue(): Promise<void> {
    if (this.#running) return
    this.#running = true
    try {
      for (const job of [...this.#jobs.values()]) {
        if (job.nextAttemptAt > this.#o.now()) continue
        await this.#attempt(job)
      }
    }
    finally {
      this.#running = false
    }
  }

  async #attempt(job: UploadJob): Promise<void> {
    const outcome = await this.#send(job)
    const base = { findingId: job.findingId, kind: job.kind }
    if (outcome === 'done') {
      this.#finish(job)
      this.#o.onResult?.(base, 'uploaded')
      this.#o.log.info('evidence uploaded', base)
      return
    }
    if (outcome === 'failed') {
      this.#finish(job)
      this.#o.onResult?.(base, 'rejected')
      this.#o.log.error('evidence upload failed for good', base)
      return
    }
    const attempts = job.attempts + 1
    if (attempts >= this.#o.maxAttempts) {
      this.#finish(job)
      this.#o.onResult?.(base, 'gave_up')
      this.#o.log.error('evidence upload gave up', { ...base, attempts })
      return
    }
    const delay = Math.min(this.#o.maxDelayMs, this.#o.baseDelayMs * 2 ** (attempts - 1))
    const next: UploadJob = { ...job, attempts, nextAttemptAt: this.#o.now() + delay }
    this.#jobs.set(key(next), next)
    this.#persist(next)
    this.#o.log.warn('evidence upload will retry', { ...base, attempts, delayMs: delay })
  }

  async #send(job: UploadJob): Promise<AttemptOutcome> {
    let size: number
    try {
      size = statSync(job.path).size
    }
    catch {
      this.#o.log.warn('evidence file is gone', { findingId: job.findingId, kind: job.kind })
      return 'failed'
    }
    if (size !== job.bytes) return 'failed'
    const url = new URL(`/api/edge/v1/evidence/${job.findingId}/${job.kind}`, this.#o.cloudUrl).toString()
    try {
      const response = await this.#o.fetch(url, {
        method: 'PUT',
        headers: {
          'Authorization': `Bearer ${this.#o.token}`,
          'Content-Type': CONTENT_TYPES[job.kind],
          'Content-Length': String(job.bytes),
          'X-Content-SHA256': job.sha256,
          'X-Point-Id': this.#o.pointId,
        },
        body: Readable.toWeb(createReadStream(job.path)) as unknown as ReadableStream,
        duplex: 'half',
        // The token must never follow a redirect.
        redirect: 'error',
        signal: AbortSignal.timeout(this.#o.timeoutMs),
      })
      const status = response.status
      if (status === 200 || status === 201 || status === 409) return 'done'
      if (status === 404 || status === 408 || status === 425 || status === 429 || status >= 500) return 'retry'
      this.#o.log.warn('evidence upload rejected', { findingId: job.findingId, kind: job.kind, status })
      return 'failed'
    }
    catch {
      return 'retry'
    }
  }

  #finish(job: UploadJob): void {
    this.#jobs.delete(key(job))
    rmSync(this.#file(job), { force: true })
  }

  #file(job: Pick<UploadJob, 'findingId' | 'kind'>): string {
    return join(this.#o.dir, `${job.findingId}-${job.kind}.json`)
  }

  #persist(job: UploadJob): void {
    const target = this.#file(job)
    writeFileSync(`${target}.tmp`, JSON.stringify(job), { mode: 0o600 })
    renameSync(`${target}.tmp`, target)
  }

  #load(): void {
    for (const name of readdirSync(this.#o.dir)) {
      if (!name.endsWith('.json')) continue
      try {
        const job = jobSchema.parse(JSON.parse(readFileSync(join(this.#o.dir, name), 'utf8')))
        this.#jobs.set(key(job), job)
      }
      catch {
        this.#o.log.warn('corrupt upload job removed', { file: name })
        rmSync(join(this.#o.dir, name), { force: true })
      }
    }
  }
}

function key(job: Pick<UploadJob, 'findingId' | 'kind'>): string {
  return `${job.findingId}/${job.kind}`
}

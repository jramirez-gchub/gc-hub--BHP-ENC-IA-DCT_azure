/**
 * Download of one release artifact (edge update, ADR 0028).
 *
 * HTTP contract (cloud side):
 *   GET {cloudUrl}/api/edge/v1/releases/{releaseId}/artifacts/{name}
 *   Authorization: Bearer <upload token>   X-Point-Id: P-01   [Range: bytes=<offset>-]
 * 200 is the whole file. 206 is the rest from `offset` (resume). 404 (release not for this point, or the artifact is
 * not in the release), 401, 403 and other statuses are final. 408, 425, 429, 5xx and network errors are retried with
 * exponential backoff, at most `maxAttempts` times. A redirect is an error: the token never follows one.
 *
 * The bytes go to `<dir>/<name>.part` while the SHA-256 is computed. A later call (also after a restart) resumes from
 * the size of the `.part` file. At the end the size and the hash must match the release, then the file is renamed to
 * `<dir>/<name>`. A mismatch deletes the `.part` file. The token is never logged.
 */
import { createHash } from 'node:crypto'
import type { Hash } from 'node:crypto'
import { createReadStream, createWriteStream, mkdirSync, renameSync, rmSync, statSync } from 'node:fs'
import type { WriteStream } from 'node:fs'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import type { ReadableStream as NodeReadableStream } from 'node:stream/web'
import { RELEASE_ARTIFACT_NAME } from '@gchub/edge-contract'
import type { Logger } from '../runtime/context.ts'

export type DownloadFetchFn = (url: string, init: RequestInit) => Promise<Pick<Response, 'status' | 'headers' | 'body'>>

export interface ReleaseArtifactRef {
  name: string
  sha256: string
  bytes: number
}

export type DownloadOutcome
  = | { kind: 'ok', path: string }
    | { kind: 'hash_mismatch' }
    | { kind: 'download_failed', reason: string }
    /** The disk is full (ENOSPC). */
    | { kind: 'storage_full' }

export interface ReleaseDownloaderOptions {
  cloudUrl: string
  token: string
  pointId: string
  log: Logger
  fetch?: DownloadFetchFn
  /** Waits between attempts. Tests inject one that returns at once. */
  sleep?: (ms: number) => Promise<void>
  /** Bound of one attempt. Default 120 s. */
  timeoutMs?: number
  maxAttempts?: number
  baseDelayMs?: number
  maxDelayMs?: number
}

type Attempt = 'done' | 'retry' | { final: DownloadOutcome }

export class ReleaseDownloader {
  readonly #o: Required<Omit<ReleaseDownloaderOptions, 'fetch' | 'sleep'>> & { fetch: DownloadFetchFn, sleep: (ms: number) => Promise<void> }

  constructor(options: ReleaseDownloaderOptions) {
    this.#o = {
      timeoutMs: 120_000,
      maxAttempts: 6,
      baseDelayMs: 1000,
      maxDelayMs: 30_000,
      ...options,
      fetch: options.fetch ?? ((url, init) => fetch(url, init)),
      sleep: options.sleep ?? (ms => new Promise(resolve => setTimeout(resolve, ms).unref())),
    }
  }

  /**
   * Downloads one artifact into `dir`. `onProgress` gets the bytes on disk after each chunk. Never throws.
   * `shouldStop` ends the work early (the edge stops); the `.part` file stays for the next call.
   */
  async download(request: { releaseId: string, artifact: ReleaseArtifactRef, dir: string, onProgress?: (bytes: number) => void, shouldStop?: () => boolean, signal?: AbortSignal }): Promise<DownloadOutcome> {
    const { artifact, dir } = request
    if (!RELEASE_ARTIFACT_NAME.test(artifact.name)) return { kind: 'download_failed', reason: 'invalid artifact name' }
    const final = join(dir, artifact.name)
    const part = `${final}.part`
    try {
      mkdirSync(dir, { recursive: true, mode: 0o700 })
    }
    catch (error) {
      return isNoSpace(error) ? { kind: 'storage_full' } : { kind: 'download_failed', reason: 'cannot create folder' }
    }
    for (let attempt = 1; ; attempt++) {
      if (request.shouldStop?.() === true) return { kind: 'download_failed', reason: 'stopped' }
      const result = await this.#attempt(request.releaseId, artifact, part, request.onProgress, request.signal)
      if (result === 'done') break
      if (result !== 'retry') return result.final
      if (request.shouldStop?.() === true) return { kind: 'download_failed', reason: 'stopped' }
      if (attempt >= this.#o.maxAttempts) {
        this.#o.log.warn('release download gave up', { releaseId: request.releaseId, artifact: artifact.name, attempts: attempt })
        return { kind: 'download_failed', reason: 'gave up' }
      }
      const delay = Math.min(this.#o.maxDelayMs, this.#o.baseDelayMs * 2 ** (attempt - 1))
      this.#o.log.warn('release download will retry', { releaseId: request.releaseId, artifact: artifact.name, attempt, delayMs: delay })
      await this.#o.sleep(delay)
    }
    // The whole file is in `.part`: check size and hash before it gets its final name.
    const check = await hashFile(part)
    if (check === null || check.bytes !== artifact.bytes || check.sha256 !== artifact.sha256) {
      rmSync(part, { force: true })
      this.#o.log.warn('release artifact does not match the release', { releaseId: request.releaseId, artifact: artifact.name })
      return { kind: 'hash_mismatch' }
    }
    try {
      renameSync(part, final)
    }
    catch {
      return { kind: 'download_failed', reason: 'rename failed' }
    }
    return { kind: 'ok', path: final }
  }

  async #attempt(releaseId: string, artifact: ReleaseArtifactRef, part: string, onProgress?: (bytes: number) => void, stop?: AbortSignal): Promise<Attempt> {
    let offset = sizeOf(part)
    if (offset > artifact.bytes) {
      rmSync(part, { force: true })
      offset = 0
    }
    // Complete from an earlier run: only the check is left.
    if (offset === artifact.bytes) return 'done'
    const url = new URL(`/api/edge/v1/releases/${encodeURIComponent(releaseId)}/artifacts/${encodeURIComponent(artifact.name)}`, this.#o.cloudUrl).toString()
    const headers: Record<string, string> = {
      'Authorization': `Bearer ${this.#o.token}`,
      'X-Point-Id': this.#o.pointId,
    }
    if (offset > 0) headers.Range = `bytes=${offset}-`
    let response: Pick<Response, 'status' | 'headers' | 'body'>
    try {
      response = await this.#o.fetch(url, {
        method: 'GET',
        headers,
        // The token must never follow a redirect.
        redirect: 'error',
        signal: stop === undefined ? AbortSignal.timeout(this.#o.timeoutMs) : AbortSignal.any([AbortSignal.timeout(this.#o.timeoutMs), stop]),
      })
    }
    catch {
      return 'retry'
    }
    const status = response.status
    if (status === 408 || status === 425 || status === 429 || status >= 500) {
      await response.body?.cancel().catch(() => undefined)
      return 'retry'
    }
    let append: boolean
    if (status === 206 && offset > 0 && contentRangeStart(response.headers.get('content-range')) === offset) {
      append = true
    }
    else if (status === 200) {
      // The server sent the whole file (it ignored the Range, or there was none): start again from 0.
      append = false
      offset = 0
    }
    else {
      await response.body?.cancel().catch(() => undefined)
      if (status === 206) {
        // A range we did not ask for: drop the partial file and ask again for the whole file.
        rmSync(part, { force: true })
        return 'retry'
      }
      this.#o.log.warn('release download refused', { releaseId, artifact: artifact.name, status })
      return { final: { kind: 'download_failed', reason: `status ${status}` } }
    }
    if (response.body === null) return 'retry'
    let out: WriteStream
    try {
      out = createWriteStream(part, { flags: append ? 'a' : 'w', mode: 0o600 })
    }
    catch (error) {
      return isNoSpace(error) ? { final: { kind: 'storage_full' } } : { final: { kind: 'download_failed', reason: 'cannot write' } }
    }
    let written = offset
    let writeError: unknown = null
    out.on('error', (error) => { writeError = error })
    try {
      for await (const chunk of Readable.fromWeb(response.body as unknown as NodeReadableStream<Uint8Array>)) {
        const buffer = chunk as Buffer
        written += buffer.length
        if (written > artifact.bytes) {
          // More bytes than the release says: this is not the right file.
          out.destroy()
          rmSync(part, { force: true })
          return { final: { kind: 'hash_mismatch' } }
        }
        if (!out.write(buffer)) await new Promise<void>((resolve) => { out.once('drain', resolve); out.once('error', () => resolve()) })
        if (writeError !== null) break
        onProgress?.(written)
      }
    }
    catch {
      await closeStream(out)
      return 'retry'
    }
    await closeStream(out)
    if (writeError !== null) return isNoSpace(writeError) ? { final: { kind: 'storage_full' } } : 'retry'
    return written === artifact.bytes ? 'done' : 'retry'
  }
}

function closeStream(out: WriteStream): Promise<void> {
  return new Promise((resolve) => {
    if (out.destroyed || out.closed) return resolve()
    out.end(() => resolve())
    out.once('error', () => resolve())
  })
}

function sizeOf(path: string): number {
  try {
    return statSync(path).size
  }
  catch {
    return 0
  }
}

/** Start offset of a `Content-Range: bytes <start>-<end>/<size>` header, or `null`. */
function contentRangeStart(value: string | null): number | null {
  const match = value === null ? null : /^bytes (\d+)-\d+\/(\d+|\*)$/.exec(value.trim())
  return match === null ? null : Number(match[1])
}

function isNoSpace(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'ENOSPC'
}

/** SHA-256 and size of a file, or `null` when it cannot be read. */
export async function hashFile(path: string): Promise<{ sha256: string, bytes: number } | null> {
  const hash: Hash = createHash('sha256')
  let bytes = 0
  try {
    for await (const chunk of createReadStream(path)) {
      const buffer = chunk as Buffer
      hash.update(buffer)
      bytes += buffer.length
    }
  }
  catch {
    return null
  }
  return { sha256: hash.digest('hex'), bytes }
}

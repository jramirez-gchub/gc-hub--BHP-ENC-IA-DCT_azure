/**
 * Disk cache of the rendered evidence: `<cacheDir>/<pointId>/<findingId>.<jpg|mp4>` and a small sidecar
 * `<findingId>.<jpg|mp4>.json` with the result. Bounded size with least-recently-used eviction, files written under
 * a temporary name and renamed, one render at a time per id (single flight).
 * File names come only from validated point ids and UUIDs: no input ever reaches a path unchecked.
 *
 * Every entry carries the render key of what it drew (digest of the recipe, the frame size and the site). The finding
 * ids of the history are stable across seeds (`deterministicUuid(seed, point, index)`), but a new seed gives the same
 * id another episode, and the cache folder outlives the seed. A key that differs is a miss: the file is drawn again,
 * never served for another episode. A sidecar without a key (older cache) is a miss too.
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { z } from 'zod'
import { EpisodeError } from './stage.ts'
import type { EvidenceKind, EvidenceResult } from './types.ts'

export const DEFAULT_CACHE_BYTES = 1024 * 1024 * 1024
const POINT_ID = /^P-\d{2}$/
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const EXTENSION: Readonly<Record<EvidenceKind, string>> = { thumbnail: 'jpg', clip: 'mp4' }

const box = z.tuple([z.number().int().min(0).max(8192), z.number().int().min(0).max(8192), z.number().int().min(0).max(8192), z.number().int().min(0).max(8192)])
const RENDER_KEY = /^[0-9a-f]{64}$/
const sidecarSchema = z.strictObject({
  key: z.string().regex(RENDER_KEY),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  bytes: z.number().int().min(0),
  durationMs: z.number().int().min(0).optional(),
  frame: z.strictObject({ width: z.number().int().min(1).max(8192), height: z.number().int().min(1).max(8192) }),
  boxes: z.array(z.strictObject({ kind: z.enum(['person', 'vehicle']), bbox: box })).max(64),
})
export type Sidecar = z.output<typeof sidecarSchema>

export interface CacheFiles {
  file: string
  sidecar: string
}

interface Entry {
  file: string
  sidecar: string
  bytes: number
  used: number
}

/** The result of a sidecar: the render key stays in the cache. */
function resultOf(path: string, side: Sidecar): EvidenceResult {
  return {
    path, sha256: side.sha256, bytes: side.bytes, ...(side.durationMs === undefined ? {} : { durationMs: side.durationMs }),
    frame: side.frame, boxes: side.boxes,
  }
}

/** What a producer returns: the rendered file is already written at the temporary path. */
export interface Produced {
  durationMs?: number
  frame: { width: number, height: number }
  boxes: EvidenceResult['boxes']
}

export class EpisodeCache {
  readonly dir: string
  maxBytes: number
  readonly #entries = new Map<string, Entry>()
  readonly #inflight = new Map<string, { key: string, job: Promise<EvidenceResult> }>()
  #total = 0
  #clock = 0
  #seq = 0
  #scanned = false

  constructor(dir: string, maxBytes: number = DEFAULT_CACHE_BYTES) {
    this.dir = resolve(dir)
    this.maxBytes = maxBytes
  }

  /** Paths of an evidence file. Throws on an id that is not a point id or a UUID. */
  files(pointId: string, findingId: string, kind: EvidenceKind): CacheFiles {
    if (!POINT_ID.test(pointId) || !UUID.test(findingId)) throw new EpisodeError('invalid evidence id')
    const file = join(this.dir, pointId, `${findingId.toLowerCase()}.${EXTENSION[kind]}`)
    return { file, sidecar: `${file}.json` }
  }

  /**
   * The cached result of the render `key`, or null: no file, its size changed, or it was drawn for another key (another
   * episode with the same finding id). Marks the entry as used.
   */
  lookup(pointId: string, findingId: string, kind: EvidenceKind, key: string): EvidenceResult | null {
    this.#scan()
    const { file, sidecar } = this.files(pointId, findingId, kind)
    try {
      const parsed = sidecarSchema.safeParse(JSON.parse(readFileSync(sidecar, 'utf8')))
      if (!parsed.success || parsed.data.key !== key || !existsSync(file) || statSync(file).size !== parsed.data.bytes) return null
      const entry = this.#entries.get(file)
      if (entry === undefined) this.#add(file, sidecar, parsed.data.bytes + statSync(sidecar).size)
      else entry.used = ++this.#clock
      return resultOf(file, parsed.data)
    } catch {
      return null
    }
  }

  /**
   * Returns the cached result of the render `key` or runs `produce` once, even for concurrent calls with the same id
   * and key. `produce` writes the file at the path it receives. The cache hashes it, renames it and writes the
   * sidecar with the key. A call with another key for the same file waits for the running render, then draws its own.
   */
  getOrCreate(pointId: string, findingId: string, kind: EvidenceKind, key: string, produce: (tmpPath: string) => Promise<Produced>): Promise<EvidenceResult> {
    let file: string
    try {
      file = this.files(pointId, findingId, kind).file
      if (!RENDER_KEY.test(key)) throw new EpisodeError('invalid render key')
    } catch (error) {
      return Promise.reject(error instanceof Error ? error : new EpisodeError('invalid evidence id'))
    }
    const running = this.#inflight.get(file)
    if (running !== undefined) {
      if (running.key === key) return running.job
      // Never two renders of one file at once: the file and its sidecar would mix two episodes.
      return running.job.then(() => undefined, () => undefined).then(() => this.getOrCreate(pointId, findingId, kind, key, produce))
    }
    const hit = this.lookup(pointId, findingId, kind, key)
    if (hit !== null) return Promise.resolve(hit)
    const job = this.#create(pointId, findingId, kind, key, produce).finally(() => {
      if (this.#inflight.get(file)?.job === job) this.#inflight.delete(file)
    })
    this.#inflight.set(file, { key, job })
    return job
  }

  async #create(pointId: string, findingId: string, kind: EvidenceKind, key: string, produce: (tmpPath: string) => Promise<Produced>): Promise<EvidenceResult> {
    const { file, sidecar } = this.files(pointId, findingId, kind)
    mkdirSync(join(this.dir, pointId), { recursive: true })
    const tmp = `${file}.${process.pid}-${++this.#seq}.tmp`
    try {
      const produced = await produce(tmp)
      const data = readFileSync(tmp)
      const sha256 = createHash('sha256').update(data).digest('hex')
      const side: Sidecar = {
        key, sha256, bytes: data.length, ...(produced.durationMs === undefined ? {} : { durationMs: produced.durationMs }),
        frame: produced.frame, boxes: produced.boxes,
      }
      renameSync(tmp, file)
      const sidecarTmp = `${sidecar}.${process.pid}-${this.#seq}.tmp`
      writeFileSync(sidecarTmp, JSON.stringify(side))
      renameSync(sidecarTmp, sidecar)
      this.#scan()
      this.#add(file, sidecar, data.length + statSync(sidecar).size)
      this.#evict(file)
      return resultOf(file, side)
    } catch (error) {
      rmSync(tmp, { force: true })
      throw error
    }
  }

  #add(file: string, sidecar: string, bytes: number): void {
    const previous = this.#entries.get(file)
    if (previous !== undefined) this.#total -= previous.bytes
    this.#entries.set(file, { file, sidecar, bytes, used: ++this.#clock })
    this.#total += bytes
  }

  /** Deletes the least recently used files until the cache fits. The file just written stays. */
  #evict(keep: string): void {
    if (this.#total <= this.maxBytes) return
    const order = [...this.#entries.values()].filter(e => e.file !== keep).sort((a, b) => a.used - b.used)
    for (const entry of order) {
      if (this.#total <= this.maxBytes) break
      if (this.#inflight.has(entry.file)) continue
      rmSync(entry.file, { force: true })
      rmSync(entry.sidecar, { force: true })
      this.#entries.delete(entry.file)
      this.#total -= entry.bytes
    }
  }

  /** Reads the files that already are on disk (once), oldest first. */
  #scan(): void {
    if (this.#scanned) return
    this.#scanned = true
    if (!existsSync(this.dir)) return
    const found: { file: string, sidecar: string, bytes: number, mtime: number }[] = []
    for (const point of readdirSync(this.dir)) {
      if (!POINT_ID.test(point)) continue
      for (const name of readdirSync(join(this.dir, point))) {
        const match = /^([0-9a-f-]{36})\.(jpg|mp4)$/.exec(name)
        if (match === null) continue
        const file = join(this.dir, point, name)
        const sidecar = `${file}.json`
        try {
          const info = statSync(file)
          const side = existsSync(sidecar) ? statSync(sidecar).size : 0
          found.push({ file, sidecar, bytes: info.size + side, mtime: info.mtimeMs })
        } catch { /* removed meanwhile */ }
      }
    }
    found.sort((a, b) => a.mtime - b.mtime)
    for (const f of found) this.#add(f.file, f.sidecar, f.bytes)
  }

  /** Total size of the cached files in bytes. */
  get totalBytes(): number {
    this.#scan()
    return this.#total
  }
}

const caches = new Map<string, EpisodeCache>()

/** One cache object per folder in the process, so that concurrent calls share the single-flight table. */
export function cacheFor(dir: string, maxBytes?: number): EpisodeCache {
  const key = resolve(dir)
  let cache = caches.get(key)
  if (cache === undefined) {
    cache = new EpisodeCache(key, maxBytes)
    caches.set(key, cache)
  } else if (maxBytes !== undefined) cache.maxBytes = maxBytes
  return cache
}

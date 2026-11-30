// Evidence files of live findings (sim mode). The edge uploads them with PUT /api/edge/v1/evidence.
// The file name never comes from the request: it is the finding UUID plus the kind.
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, open, readdir, realpath, rename, rm, stat } from 'node:fs/promises'
import { dirname, join, resolve, sep } from 'node:path'
import type { H3Event } from 'h3'
import { z } from 'zod'
import { edgeConfig } from './config'
import type { EvidenceKind, ExpectedFile } from './live'

/** Lowercase UUID, the same pattern as the exception of the session middleware (machine-routes.ts). */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const SHA256 = /^[a-f0-9]{64}$/

export const EVIDENCE_CONTENT_TYPES: Record<EvidenceKind, string> = { thumbnail: 'image/jpeg', clip: 'video/mp4' }

/** Route params of PUT /api/edge/v1/evidence/:findingId/:kind. */
export const edgeEvidenceParamsSchema = z.strictObject({
  findingId: z.string().regex(UUID),
  kind: z.enum(['thumbnail', 'clip']),
})

/** Headers of the upload. The body is the raw file: no multipart, no JSON. */
export const edgeUploadHeadersSchema = z.strictObject({
  contentType: z.enum(['image/jpeg', 'video/mp4']),
  contentLength: z.string().regex(/^\d{1,9}$/).transform(Number).pipe(z.number().int().min(1).max(500_000_000)),
  sha256: z.string().regex(SHA256),
  pointId: z.string().max(8).regex(/^P-\d{2}$/),
})

/** `<uuid>.thumbnail.jpg` or `<uuid>.clip.mp4`. Throws on any other input (programming error). */
export function evidenceFileName(findingId: string, kind: EvidenceKind): string {
  if (!UUID.test(findingId)) throw new RangeError('Invalid finding id')
  if (kind !== 'thumbnail' && kind !== 'clip') throw new RangeError('Invalid evidence kind')
  return `${findingId}.${kind}.${kind === 'clip' ? 'mp4' : 'jpg'}`
}

/** Creates the folder (owner only) and returns its real path. */
export async function prepareEvidenceDir(dir: string): Promise<string> {
  await mkdir(dir, { recursive: true, mode: 0o700 })
  return realpath(dir)
}

export type UploadFailure = 'too_large' | 'size_mismatch' | 'hash_mismatch' | 'quota_exceeded'

export class UploadError extends Error {
  constructor(readonly reason: UploadFailure) {
    super(reason)
    this.name = 'UploadError'
  }
}

// ---------------------------------------------------------------- quota of the evidence folder
// Two budgets (one server process owns the folder):
// - the quota of the whole folder (`NUXT_TOWER_EDGE_EVIDENCE_QUOTA_BYTES`): live evidence, snapshots and fetched files;
// - a smaller budget for the files of `evidence.fetch` (`NUXT_TOWER_EDGE_EVIDENCE_FETCHED_BYTES`). The edge renders
//   them again on demand, so they leave the folder least recently used first when a new file needs room. Live evidence
//   and snapshots never leave the folder to make room: over the quota without a fetched file to evict, `507`.
/** Bytes of the evidence folder: verified files, uploads in progress, and the part of both that fetched files use. */
const usage = { stored: 0, reserved: 0, fetched: 0, fetchedReserved: 0 }
/** Fetched files, least recently used first (a view moves a file to the end). */
const fetchedFiles = new Map<string, { bytes: number, findingId: string, kind: EvidenceKind }>()
const evictionListeners = new Set<(findingId: string, kind: EvidenceKind, file: string) => void>()

/** Bytes counted in the evidence folder (tests and logs). */
export function evidenceUsage(): { stored: number, reserved: number, fetched: number, fetchedFiles: number } {
  return { stored: usage.stored, reserved: usage.reserved, fetched: usage.fetched, fetchedFiles: fetchedFiles.size }
}

/** Runs when a fetched file leaves the folder: the store forgets it, and the next view fetches it again. */
export function onFetchedEvidenceEvicted(listener: (findingId: string, kind: EvidenceKind, file: string) => void): void {
  evictionListeners.add(listener)
}

/** A view of a file: a fetched file becomes the most recently used one. */
export function touchEvidenceFile(file: string): void {
  const entry = fetchedFiles.get(file)
  if (!entry) return
  fetchedFiles.delete(file)
  fetchedFiles.set(file, entry)
}

/**
 * Deletes the least recently used fetched file. False when there is none. The delete runs under the lock of the file
 * name, like a rename of an upload: an upload of the same name never loses its new file, and the bytes count once.
 */
async function evictOldestFetched(): Promise<boolean> {
  const oldest = fetchedFiles.entries().next()
  if (oldest.done) return false
  const [file, entry] = oldest.value
  await withNameLock(file, async () => {
    // Another upload replaced or another eviction removed this entry while we waited: nothing to do here.
    if (fetchedFiles.get(file) !== entry) return
    fetchedFiles.delete(file)
    usage.fetched = Math.max(0, usage.fetched - entry.bytes)
    usage.stored = Math.max(0, usage.stored - entry.bytes)
    await rm(file, { force: true })
    for (const listener of evictionListeners) listener(entry.findingId, entry.kind, file)
  })
  return true
}

/**
 * After a seed reload: deletes the evidence files that are not in use (`inUse`: what the new store uses and, with a
 * database, every file that a row references), under the lock of each name, and takes their bytes out of the quota. A
 * file renamed after `sinceMs` (an upload that ended during the reload) stays. Snapshots stay: each camera replaces its
 * own file. `inUse` null (the files in use are not known): it deletes nothing.
 */
export async function pruneEvidenceFiles(dir: string, inUse: ReadonlySet<string> | null, sinceMs: number): Promise<{ removed: number, bytes: number }> {
  const result = { removed: 0, bytes: 0 }
  if (!inUse) return result
  let root: string
  let entries
  try {
    root = await realpath(dir)
    entries = await readdir(root, { withFileTypes: true })
  }
  catch {
    return result
  }
  const used = underRoot(inUse, dir, root)
  for (const entry of entries) {
    if (!entry.isFile() || !EVIDENCE_FILE.test(entry.name)) continue
    const file = join(root, entry.name)
    if (used.has(file)) continue
    await withNameLock(file, async () => {
      const info = await stat(file).catch(() => null)
      if (!info || info.ctimeMs > sinceMs) return
      await rm(file, { force: true })
      usage.stored = Math.max(0, usage.stored - info.size)
      const fetched = fetchedFiles.get(file)
      if (fetched) {
        fetchedFiles.delete(file)
        usage.fetched = Math.max(0, usage.fetched - fetched.bytes)
      }
      result.removed++
      result.bytes += info.size
    })
  }
  return result
}

/**
 * Deletes a verified file that no record uses (its commit failed), under the lock of its name, and takes its bytes out
 * of the quota (and out of the fetched budget). A missing file changes nothing.
 */
export async function discardEvidenceFile(file: string): Promise<void> {
  await withNameLock(file, async () => {
    const info = await stat(file).catch(() => null)
    if (!info) return
    await rm(file, { force: true })
    usage.stored = Math.max(0, usage.stored - info.size)
    const fetched = fetchedFiles.get(file)
    if (fetched) {
      fetchedFiles.delete(file)
      usage.fetched = Math.max(0, usage.fetched - fetched.bytes)
    }
  })
}

/**
 * The paths of `inUse` with the configured folder (`dir`, as a load resolves it) written as its real path (`root`): a
 * folder reached through a symbolic link names the same files.
 */
function underRoot(inUse: ReadonlySet<string>, dir: string, root: string): ReadonlySet<string> {
  const alias = resolve(dir)
  if (alias === root) return inUse
  return new Set([...inUse].map(file => (file.startsWith(alias + sep) ? root + file.slice(alias.length) : file)))
}

/** Temp file of an upload in progress: `.<uuid>.part`. */
const PART_FILE = /^\.[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.part$/
/** Files that this module writes: the evidence of a finding, and the last snapshot of a camera. */
export const EVIDENCE_FILE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(?:thumbnail\.jpg|clip\.mp4)$/
export const SNAPSHOT_FILE = /^P-\d{2}-[A-Z0-9-]{1,40}\.jpg$/

/**
 * What the startup clean-up does with one file of the evidence folder (or of its `snapshots` folder, `owned`: the
 * names of that folder that this module writes): `part` (an interrupted upload: deleted), `orphan` (a file of this
 * module that nothing references: deleted) or `keep`. `inUse` null: the references are not known, so no file of this
 * module is an orphan.
 */
export function reconcileDecision(name: string, file: string, owned: RegExp, inUse: ReadonlySet<string> | null): 'part' | 'orphan' | 'keep' {
  if (PART_FILE.test(name)) return 'part'
  if (inUse && owned.test(name) && !inUse.has(file)) return 'orphan'
  return 'keep'
}

/**
 * Startup of the sim mode. In the evidence folder and its `snapshots` folder, it deletes:
 * - the temp files of uploads that a crash or a stop interrupted (`.part`);
 * - the files of this module that nothing references (`inUse`: what the memory uses and, with a database, every file
 *   that a row of `finding_evidence` or `camera_snapshot` references, with no time window). A file of a finding older
 *   than the load window stays: the evidence of a preserved finding is never deleted (DAT-05); a retention purge of the
 *   others is a separate job (DAT-06). A stored file that is missing on disk loads as "not stored" (persistence/sql/load.ts).
 * `inUse` null (the database could not say which files it references): only the `.part` files go.
 * Other files stay and count in the quota. Returns what it did; sets the stored bytes of the quota.
 */
export async function reconcileEvidenceDir(dir: string, inUse: ReadonlySet<string> | null): Promise<{ removedParts: number, removedOrphans: number, storedBytes: number }> {
  const root = await prepareEvidenceDir(dir)
  const result = { removedParts: 0, removedOrphans: 0, storedBytes: 0 }
  const used = inUse && underRoot(inUse, dir, root)
  for (const [folder, owned] of [[root, EVIDENCE_FILE], [join(root, 'snapshots'), SNAPSHOT_FILE]] as const) {
    let entries
    try {
      entries = await readdir(folder, { withFileTypes: true })
    }
    catch {
      continue
    }
    for (const entry of entries) {
      if (!entry.isFile()) continue
      const file = join(folder, entry.name)
      const decision = reconcileDecision(entry.name, file, owned, used)
      if (decision !== 'keep') {
        await rm(file, { force: true })
        if (decision === 'part') result.removedParts++
        else result.removedOrphans++
        continue
      }
      result.storedBytes += (await stat(file)).size
    }
  }
  usage.stored = result.storedBytes
  usage.fetched = 0
  fetchedFiles.clear()
  return result
}

/** Tests: forget the counted bytes. */
export function resetEvidenceUsage(): void {
  usage.stored = 0
  usage.reserved = 0
  usage.fetched = 0
  usage.fetchedReserved = 0
  fetchedFiles.clear()
}

/**
 * Streams the body to a temp file in the evidence folder. It stops when the body passes the size of
 * the manifest, checks the size and the SHA-256, and then renames the temp file to its final name.
 * On any failure the temp file is deleted. Returns the absolute path of the final file.
 */
export async function storeEvidence(chunks: AsyncIterable<Uint8Array>, target: { dir: string, findingId: string, kind: EvidenceKind, expected: ExpectedFile, fetched?: boolean, quotaBytes?: number, fetchedBudgetBytes?: number }): Promise<string> {
  return storeVerified(chunks, {
    dir: target.dir,
    name: evidenceFileName(target.findingId, target.kind),
    expected: target.expected,
    ...(target.fetched ? { fetched: { findingId: target.findingId, kind: target.kind } } : {}),
    ...(target.quotaBytes === undefined ? {} : { quotaBytes: target.quotaBytes }),
    ...(target.fetchedBudgetBytes === undefined ? {} : { fetchedBudgetBytes: target.fetchedBudgetBytes }),
  })
}

/**
 * Same as `storeEvidence`, with a file name fixed by the caller (never from the request).
 * Before it reads the body, it reserves the expected bytes in the quota of the evidence folder
 * (`NUXT_TOWER_EDGE_EVIDENCE_QUOTA_BYTES`). A file of `evidence.fetch` (`fetched`) also stays inside its own budget
 * (`NUXT_TOWER_EDGE_EVIDENCE_FETCHED_BYTES`). To make room, only fetched files leave the folder, least recently used
 * first. Still over: `UploadError('quota_exceeded')`, no byte read.
 */
export async function storeVerified(chunks: AsyncIterable<Uint8Array>, target: { dir: string, name: string, expected: ExpectedFile, quotaBytes?: number, fetchedBudgetBytes?: number, fetched?: { findingId: string, kind: EvidenceKind } }): Promise<string> {
  if (!/^[\w.-]{1,80}$/.test(target.name) || target.name.startsWith('.')) throw new RangeError('Invalid file name')
  const root = await prepareEvidenceDir(target.dir)
  const final = join(root, target.name)
  if (dirname(final) !== root) throw new RangeError('Invalid evidence path')
  const quotaBytes = target.quotaBytes ?? edgeConfig().evidenceQuotaBytes
  const bytes = target.expected.bytes
  const budget = target.fetched ? Math.min(quotaBytes, target.fetchedBudgetBytes ?? edgeConfig().evidenceFetchedBytes) : Number.POSITIVE_INFINITY
  // Both limits in one loop. The last check and the reservation run in the same synchronous step (no await between).
  for (;;) {
    const overBudget = target.fetched !== undefined && usage.fetched + usage.fetchedReserved + bytes > budget
    const overQuota = usage.stored + usage.reserved + bytes > quotaBytes
    if (!overBudget && !overQuota) break
    if (!(await evictOldestFetched())) throw new UploadError('quota_exceeded')
  }
  usage.reserved += bytes
  if (target.fetched) usage.fetchedReserved += bytes
  const fetched = target.fetched
  try {
    // Under the lock of the name: an older entry of the same file (a fetched file of a store before a reload) leaves
    // the fetched list, so its bytes never count twice.
    return await streamVerified(chunks, root, final, target.expected, (size) => {
      const old = fetchedFiles.get(final)
      if (old) {
        fetchedFiles.delete(final)
        usage.fetched = Math.max(0, usage.fetched - old.bytes)
      }
      if (fetched) {
        fetchedFiles.set(final, { bytes: size, findingId: fetched.findingId, kind: fetched.kind })
        usage.fetched += size
      }
    })
  }
  finally {
    usage.reserved -= bytes
    if (target.fetched) usage.fetchedReserved -= bytes
  }
}

/** Final names with a rename in progress. One chain per name; the entry leaves when the chain is idle. */
const nameLocks = new Map<string, Promise<void>>()

async function withNameLock(name: string, work: () => Promise<void>): Promise<void> {
  const previous = nameLocks.get(name) ?? Promise.resolve()
  const current = previous.then(work, work)
  const tail = current.catch(() => undefined)
  nameLocks.set(name, tail)
  try {
    await current
  }
  finally {
    if (nameLocks.get(name) === tail) nameLocks.delete(name)
  }
}

async function streamVerified(chunks: AsyncIterable<Uint8Array>, root: string, final: string, expected: ExpectedFile, onRenamed?: (size: number) => void): Promise<string> {
  const temp = join(root, `.${randomUUID()}.part`)
  const handle = await open(temp, 'wx', 0o600)
  let isOpen = true
  const hash = createHash('sha256')
  let size = 0
  try {
    for await (const chunk of chunks) {
      size += chunk.byteLength
      if (size > expected.bytes) throw new UploadError('too_large')
      hash.update(chunk)
      await handle.write(chunk)
    }
    await handle.close()
    isOpen = false
    if (size !== expected.bytes) throw new UploadError('size_mismatch')
    if (hash.digest('hex') !== expected.sha256) throw new UploadError('hash_mismatch')
    // A snapshot replaces the last file of its camera: the quota counts the difference. Two uploads to the same
    // name are serialized here, so each one sees the size that the other one wrote.
    await withNameLock(final, async () => {
      const previous = await stat(final).then(s => s.size, () => 0)
      await rename(temp, final)
      usage.stored = Math.max(0, usage.stored + size - previous)
      onRenamed?.(size)
    })
    return final
  }
  catch (error) {
    if (isOpen) await handle.close().catch(() => undefined)
    await rm(temp, { force: true })
    throw error
  }
}

/**
 * Reads a small request body with a byte counter. It stops reading and answers 413 when the body passes `maxBytes`.
 * The global body-limit middleware already refused a chunked body and a Content-Length over the route limit; this is
 * the second limit, enforced while reading (never `readRawBody` without a limit).
 */
export async function readBoundedText(event: H3Event, maxBytes: number): Promise<string> {
  const parts: Uint8Array[] = []
  let size = 0
  for await (const chunk of bodyChunks(event)) {
    size += chunk.byteLength
    if (size > maxBytes) throw createError({ statusCode: 413, statusMessage: 'Payload too large' })
    parts.push(chunk)
  }
  return Buffer.concat(parts, size).toString('utf8')
}

/** Raw request body as chunks. In Nitro it is the Node stream (with back pressure). */
export async function* bodyChunks(event: H3Event): AsyncGenerator<Uint8Array> {
  const web = event.web?.request?.body
  if (!web) {
    yield* event.node.req as AsyncIterable<Uint8Array>
    return
  }
  const reader = web.getReader()
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) return
      yield value
    }
  }
  finally {
    await reader.cancel().catch(() => undefined)
  }
}

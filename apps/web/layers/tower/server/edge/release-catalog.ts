// Release catalog of the edge update (ADR 0028): `catalog.json` and the artifact files in the release folder
// (`NUXT_TOWER_RELEASE_DIR`). The simulator writes them in development; the app only reads them.
// This folder is not scanned by Nitro: nothing here becomes an auto-import of the handlers.
//
// Rules:
// - Only two kinds of file names: `catalog.json`, and an artifact name that matches `RELEASE_ARTIFACT_NAME` (no path,
//   no dot segment). A file is opened with `O_NOFOLLOW` (a symbolic link is refused) and `O_NONBLOCK` (a FIFO cannot
//   block the open), and the open handle must be a regular file.
// - The catalog is validated with a strict schema and kept in memory while its modification time and size stay the same.
// - Never log a path or a value of the catalog: only fixed reasons.
import { constants } from 'node:fs'
import type { FileHandle } from 'node:fs/promises'
import { open } from 'node:fs/promises'
import { join } from 'node:path'
import { MAX_RELEASE_ARTIFACT_BYTES, RELEASE_ARTIFACT_NAME } from '@gchub/edge-contract'
import { z } from 'zod'
import { edgeLog } from './live'

export const RELEASE_CATALOG_FILE = 'catalog.json'
/** Largest `catalog.json`, in bytes. */
export const MAX_CATALOG_BYTES = 64 * 1024
/** Most versions of each list of the catalog. */
export const MAX_CATALOG_ENTRIES = 50

const artifactSchema = z.strictObject({
  name: z.string().regex(RELEASE_ARTIFACT_NAME),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  bytes: z.number().int().min(1).max(MAX_RELEASE_ARTIFACT_BYTES),
})
const entrySchema = z.strictObject({ version: z.string().min(1).max(40), artifact: artifactSchema })
const uniqueVersions = (list: readonly { version: string }[]) => new Set(list.map(e => e.version)).size === list.length

export const releaseCatalogSchema = z.strictObject({
  generatedAt: z.iso.datetime(),
  software: z.array(entrySchema).max(MAX_CATALOG_ENTRIES).refine(uniqueVersions, 'Duplicate version'),
  models: z.array(entrySchema).max(MAX_CATALOG_ENTRIES).refine(uniqueVersions, 'Duplicate version'),
}).superRefine((value, ctx) => {
  const names = [...value.software, ...value.models].map(e => e.artifact.name)
  if (new Set(names).size !== names.length) ctx.addIssue({ code: 'custom', message: 'Duplicate artifact name' })
})
export type ReleaseCatalog = z.infer<typeof releaseCatalogSchema>
export type CatalogEntry = ReleaseCatalog['software'][number]

type OpenResult = { ok: true, handle: FileHandle, size: number, mtimeMs: number } | { ok: false, reason: 'missing' | 'not_a_file' }

/** Opens a regular file without following a symbolic link. The caller closes the handle. Never throws. */
export async function openRegularFile(file: string): Promise<OpenResult> {
  let handle: FileHandle
  try {
    handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  }
  catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    return { ok: false, reason: code === 'ELOOP' || code === 'EMLINK' ? 'not_a_file' : 'missing' }
  }
  try {
    const info = await handle.stat()
    if (!info.isFile()) {
      await handle.close()
      return { ok: false, reason: 'not_a_file' }
    }
    return { ok: true, handle, size: info.size, mtimeMs: info.mtimeMs }
  }
  catch {
    await handle.close().catch(() => undefined)
    return { ok: false, reason: 'missing' }
  }
}

let cached: { dir: string, mtimeMs: number, size: number, catalog: ReleaseCatalog } | null = null
/** The last reason that was logged, so a missing catalog writes one line, not one per request. */
let lastLogged: string | null = null

function logOnce(reason: string): void {
  if (lastLogged === reason) return
  lastLogged = reason
  edgeLog('edge_release_catalog_unavailable', { reason })
}

/**
 * The validated release catalog of `dir`, or null (no folder, no file, a link, too large, or invalid). Cached while the
 * modification time and the size of the file stay the same. Never throws.
 */
export async function readReleaseCatalog(dir: string): Promise<ReleaseCatalog | null> {
  if (!dir) return null
  const opened = await openRegularFile(join(dir, RELEASE_CATALOG_FILE))
  if (!opened.ok) {
    logOnce(opened.reason)
    return null
  }
  const { handle } = opened
  try {
    if (cached && cached.dir === dir && cached.mtimeMs === opened.mtimeMs && cached.size === opened.size) return cached.catalog
    if (opened.size > MAX_CATALOG_BYTES) {
      logOnce('too_large')
      return null
    }
    // One byte more than the limit: a file that grew after the check is too large.
    const buffer = Buffer.alloc(MAX_CATALOG_BYTES + 1)
    let size = 0
    for (;;) {
      const { bytesRead } = await handle.read(buffer, size, buffer.length - size, null)
      if (bytesRead === 0) break
      size += bytesRead
      if (size > MAX_CATALOG_BYTES) {
        logOnce('too_large')
        return null
      }
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(buffer.subarray(0, size).toString('utf8'))
    }
    catch {
      logOnce('invalid_json')
      return null
    }
    const result = releaseCatalogSchema.safeParse(parsed)
    if (!result.success) {
      logOnce('invalid')
      return null
    }
    cached = { dir, mtimeMs: opened.mtimeMs, size: opened.size, catalog: result.data }
    lastLogged = null
    return result.data
  }
  catch {
    logOnce('missing')
    return null
  }
  finally {
    await handle.close().catch(() => undefined)
  }
}

/** Forgets the cached catalog (tests). */
export function resetReleaseCatalogCache(): void {
  cached = null
  lastLogged = null
}

/**
 * Opens an artifact of the release folder. `name` must match `RELEASE_ARTIFACT_NAME` (checked again here: never a
 * path). The caller checks the size against the release and closes the handle.
 */
export async function openReleaseArtifact(dir: string, name: string): Promise<OpenResult> {
  if (!dir || !RELEASE_ARTIFACT_NAME.test(name)) return { ok: false, reason: 'missing' }
  return openRegularFile(join(dir, name))
}

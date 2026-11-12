// Evidence files of live findings (sim mode). The edge uploads them with PUT /api/edge/v1/evidence.
// The file name never comes from the request: it is the finding UUID plus the kind.
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, open, realpath, rename, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { H3Event } from 'h3'
import { z } from 'zod'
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

export type UploadFailure = 'too_large' | 'size_mismatch' | 'hash_mismatch'

export class UploadError extends Error {
  constructor(readonly reason: UploadFailure) {
    super(reason)
    this.name = 'UploadError'
  }
}

/**
 * Streams the body to a temp file in the evidence folder. It stops when the body passes the size of
 * the manifest, checks the size and the SHA-256, and then renames the temp file to its final name.
 * On any failure the temp file is deleted. Returns the absolute path of the final file.
 */
export async function storeEvidence(chunks: AsyncIterable<Uint8Array>, target: { dir: string, findingId: string, kind: EvidenceKind, expected: ExpectedFile }): Promise<string> {
  return storeVerified(chunks, { dir: target.dir, name: evidenceFileName(target.findingId, target.kind), expected: target.expected })
}

/** Same as `storeEvidence`, with a file name fixed by the caller (never from the request). */
export async function storeVerified(chunks: AsyncIterable<Uint8Array>, target: { dir: string, name: string, expected: ExpectedFile }): Promise<string> {
  if (!/^[\w.-]{1,80}$/.test(target.name) || target.name.startsWith('.')) throw new RangeError('Invalid file name')
  const root = await prepareEvidenceDir(target.dir)
  const final = join(root, target.name)
  if (dirname(final) !== root) throw new RangeError('Invalid evidence path')
  const temp = join(root, `.${randomUUID()}.part`)
  const handle = await open(temp, 'wx', 0o600)
  let isOpen = true
  const hash = createHash('sha256')
  let size = 0
  try {
    for await (const chunk of chunks) {
      size += chunk.byteLength
      if (size > target.expected.bytes) throw new UploadError('too_large')
      hash.update(chunk)
      await handle.write(chunk)
    }
    await handle.close()
    isOpen = false
    if (size !== target.expected.bytes) throw new UploadError('size_mismatch')
    if (hash.digest('hex') !== target.expected.sha256) throw new UploadError('hash_mismatch')
    await rename(temp, final)
    return final
  }
  catch (error) {
    if (isOpen) await handle.close().catch(() => undefined)
    await rm(temp, { force: true })
    throw error
  }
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

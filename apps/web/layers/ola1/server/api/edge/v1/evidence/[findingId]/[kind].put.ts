import type { H3Event } from 'h3'
import { requireEdgeUploader } from '../../../../../edge/auth'
import { edgeConfig } from '../../../../../edge/config'
import { EVIDENCE_CONTENT_TYPES, edgeEvidenceParamsSchema, edgeUploadHeadersSchema, storeEvidence, UploadError } from '../../../../../edge/evidence'
import { edgeLog, liveFindingOf, markStored } from '../../../../../edge/live'
import { logSecurity } from '~~/server/utils/security-log'
import { ola1Dataset } from '../../../../../utils/ola1-mock'

/** Raw request body as chunks. In Nitro it is the Node stream (with back pressure). */
async function* bodyChunks(event: H3Event): AsyncGenerator<Uint8Array> {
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

/**
 * Evidence upload of the edge (sim mode, 04_contrato_api.md §8). Machine endpoint: a bearer token,
 * not a user session. 404 for an unknown finding or manifest: the edge retries later.
 */
export default defineEventHandler(async (event) => {
  requireEdgeUploader(event)
  const { findingId, kind } = await getValidatedRouterParams(event, edgeEvidenceParamsSchema.parse)
  if (getRequestHeader(event, 'content-length') === undefined) throw createError({ statusCode: 411, statusMessage: 'Length required' })
  const headers = edgeUploadHeadersSchema.safeParse({
    contentType: getRequestHeader(event, 'content-type'),
    contentLength: getRequestHeader(event, 'content-length'),
    sha256: getRequestHeader(event, 'x-content-sha256'),
    pointId: getRequestHeader(event, 'x-point-id'),
  })
  if (!headers.success) throw createError({ statusCode: 400, statusMessage: 'Bad request' })
  const { contentType, contentLength, sha256, pointId } = headers.data
  if (contentType !== EVIDENCE_CONTENT_TYPES[kind]) throw createError({ statusCode: 415, statusMessage: 'Unsupported media type' })

  const ds = await ola1Dataset()
  const target = liveFindingOf(ds, findingId, pointId)
  const expected = target?.live.manifest[kind]
  if (!target || !expected) throw createError({ statusCode: 404, statusMessage: 'Not found' })
  const { finding, live } = target
  const where = { findingId, kind, pointId }

  if (live.stored[kind]) {
    // Idempotent repeat of the same file: 200. Another file for a stored kind: 409.
    if (sha256 !== expected.sha256) throw createError({ statusCode: 409, statusMessage: 'Conflict' })
    return { findingId, kind, status: 'complete' }
  }
  if (live.uploading.has(kind)) throw createError({ statusCode: 409, statusMessage: 'Conflict' })
  if (contentLength > expected.bytes) throw createError({ statusCode: 413, statusMessage: 'Payload too large' })
  if (sha256 !== expected.sha256 || contentLength !== expected.bytes) {
    logSecurity(event, 'edge_evidence_rejected', { ...where, reason: sha256 !== expected.sha256 ? 'hash_differs_from_manifest' : 'size_differs_from_manifest' })
    throw createError({ statusCode: 422, statusMessage: 'Unprocessable content' })
  }

  live.uploading.add(kind)
  try {
    const file = await storeEvidence(bodyChunks(event), { dir: edgeConfig().evidenceDir, findingId, kind, expected })
    markStored(finding, live, kind, file)
  }
  catch (error) {
    if (!(error instanceof UploadError)) throw error
    if (error.reason === 'too_large') throw createError({ statusCode: 413, statusMessage: 'Payload too large' })
    // Evidence altered on the way or on the edge: a security event (02_propuesta §6).
    logSecurity(event, 'edge_evidence_rejected', { ...where, reason: error.reason })
    throw createError({ statusCode: 422, statusMessage: 'Unprocessable content' })
  }
  finally {
    live.uploading.delete(kind)
  }
  edgeLog('edge_evidence_stored', where)
  setResponseStatus(event, 201)
  return { findingId, kind, status: 'stored' }
})

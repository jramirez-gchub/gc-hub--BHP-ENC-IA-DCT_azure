import { requireEdgeUploader } from '../../../../../edge/auth'
import { edgeConfig } from '../../../../../edge/config'
import { bodyChunks, EVIDENCE_CONTENT_TYPES, edgeEvidenceParamsSchema, edgeUploadHeadersSchema, storeEvidence, UploadError } from '../../../../../edge/evidence'
import { notifyEvidenceStored } from '../../../../../edge/evidence-fetch'
import { edgeLog, markStored, uploadTarget } from '../../../../../edge/live'
import { logSecurity } from '~~/server/utils/security-log'
import { ola1Store } from '../../../../../store/store'

/**
 * Evidence upload of the edge (04_contrato_api.md §8). Machine endpoint: a bearer token, not a user session.
 * The expected size and SHA-256 come from the evidence manifest of a live finding, or from the response of an
 * `evidence.fetch` command (evidence on demand). 404 for an unknown finding, another point or no expectation yet:
 * the edge retries later.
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

  const ds = ola1Store()
  const target = uploadTarget(ds, findingId, pointId, kind)
  if (!target) throw createError({ statusCode: 404, statusMessage: 'Not found' })
  const { finding, expected } = target
  const evidence = ds.evidenceOf(findingId)
  const where = { findingId, kind, pointId }

  if (evidence.stored[kind]) {
    // Idempotent repeat of the same file: 200. Another file for a stored kind: 409.
    if (sha256 !== expected.sha256) throw createError({ statusCode: 409, statusMessage: 'Conflict' })
    return { findingId, kind, status: 'complete' }
  }
  if (evidence.uploading.has(kind)) throw createError({ statusCode: 409, statusMessage: 'Conflict' })
  if (contentLength > expected.bytes) throw createError({ statusCode: 413, statusMessage: 'Payload too large' })
  if (sha256 !== expected.sha256 || contentLength !== expected.bytes) {
    logSecurity(event, 'edge_evidence_rejected', { ...where, reason: sha256 !== expected.sha256 ? 'hash_differs_from_manifest' : 'size_differs_from_manifest' })
    throw createError({ statusCode: 422, statusMessage: 'Unprocessable content' })
  }

  evidence.uploading.add(kind)
  try {
    // A file of `evidence.fetch` can be rendered again: it uses its own budget and may leave the folder later.
    const file = await storeEvidence(bodyChunks(event), { dir: edgeConfig().evidenceDir, findingId, kind, expected, fetched: expected.source === 'fetch' })
    markStored(ds, finding, kind, file)
  }
  catch (error) {
    if (!(error instanceof UploadError)) throw error
    if (error.reason === 'too_large') throw createError({ statusCode: 413, statusMessage: 'Payload too large' })
    if (error.reason === 'quota_exceeded') {
      logSecurity(event, 'edge_storage_quota_exceeded', where)
      throw createError({ statusCode: 507, statusMessage: 'Insufficient storage' })
    }
    // Evidence altered on the way or on the edge: a security event (02_propuesta §6).
    logSecurity(event, 'edge_evidence_rejected', { ...where, reason: error.reason })
    throw createError({ statusCode: 422, statusMessage: 'Unprocessable content' })
  }
  finally {
    evidence.uploading.delete(kind)
  }
  notifyEvidenceStored(findingId, kind)
  edgeLog('edge_evidence_stored', where)
  setResponseStatus(event, 201)
  return { findingId, kind, status: 'stored' }
})

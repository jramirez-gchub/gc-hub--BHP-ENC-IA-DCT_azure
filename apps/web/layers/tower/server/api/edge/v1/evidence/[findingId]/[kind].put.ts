import { noQuerySchema } from '#shared/http/query'
import { requireEdgeUploader } from '../../../../../edge/auth'
import { edgeConfig } from '../../../../../edge/config'
import { bodyChunks, discardEvidenceFile, EVIDENCE_CONTENT_TYPES, edgeEvidenceParamsSchema, edgeUploadHeadersSchema, storeEvidence, UploadError } from '../../../../../edge/evidence'
import { notifyEvidenceRejected, notifyEvidenceStored } from '../../../../../edge/evidence-fetch'
import { edgeLog, planMarkStored, uploadTarget } from '../../../../../edge/live'
import { logSecurity } from '~~/server/utils/security-log'
import { persistThenApply } from '../../../../../persistence/journal'
import { CommitTimeoutError } from '../../../../../persistence/port'
import { towerStore } from '../../../../../store/store'

/**
 * Evidence upload of the edge (04_contrato_api.md §8). Machine endpoint: a bearer token, not a user session.
 * The expected size and SHA-256 come from the evidence manifest of a live finding, or from the response of an
 * `evidence.fetch` command (evidence on demand). 404 for an unknown finding, another point or no expectation yet:
 * the edge retries later. A refused file (size, hash, quota) ends the wait of the viewers: the evidence status answers
 * 409 with the reason instead of `pending` (notifyEvidenceRejected).
 * Persist then apply: the verified file is committed first (in the ingest chain), then marked in the store. A failed
 * commit answers 503 and changes nothing in memory: the edge sends the file again. The verified file leaves the disk and
 * the quota, except after a commit timeout: then the database may have the record, so the file stays (a retry
 * replaces it, and the quota counts the difference; a restart deletes it when no finding uses it).
 */
export default defineEventHandler(async (event) => {
  requireEdgeUploader(event)
  await getValidatedQuery(event, noQuerySchema.parse)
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

  const ds = towerStore()
  const target = uploadTarget(ds, findingId, pointId, kind)
  if (!target) throw createError({ statusCode: 404, statusMessage: 'Not found' })
  const { expected } = target
  const evidence = ds.evidence.get(findingId)
  const where = { findingId, kind, pointId }

  if (evidence?.stored[kind]) {
    // Idempotent repeat of the same file: 200. Another file for a stored kind: 409.
    if (sha256 !== expected.sha256) throw createError({ statusCode: 409, statusMessage: 'Conflict' })
    return { findingId, kind, status: 'complete' }
  }
  if (evidence?.uploading.has(kind)) throw createError({ statusCode: 409, statusMessage: 'Conflict' })
  if (contentLength > expected.bytes) {
    notifyEvidenceRejected(findingId, kind, 'integrity')
    throw createError({ statusCode: 413, statusMessage: 'Payload too large' })
  }
  if (sha256 !== expected.sha256 || contentLength !== expected.bytes) {
    logSecurity(event, 'edge_evidence_rejected', { ...where, reason: sha256 !== expected.sha256 ? 'hash_differs_from_manifest' : 'size_differs_from_manifest' })
    notifyEvidenceRejected(findingId, kind, 'integrity')
    throw createError({ statusCode: 422, statusMessage: 'Unprocessable content' })
  }

  // Stores the verified file, then commits it and marks it in the store (persist then apply).
  const storeAndCommit = async (): Promise<void> => {
    let file: string
    try {
      // A file of `evidence.fetch` can be rendered again: it uses its own budget and may leave the folder later.
      file = await storeEvidence(bodyChunks(event), { dir: edgeConfig().evidenceDir, findingId, kind, expected, fetched: expected.source === 'fetch' })
    }
    catch (error) {
      if (!(error instanceof UploadError)) throw error
      if (error.reason === 'too_large') {
        notifyEvidenceRejected(findingId, kind, 'integrity')
        throw createError({ statusCode: 413, statusMessage: 'Payload too large' })
      }
      if (error.reason === 'quota_exceeded') {
        logSecurity(event, 'edge_storage_quota_exceeded', where)
        notifyEvidenceRejected(findingId, kind, 'no_space')
        throw createError({ statusCode: 507, statusMessage: 'Insufficient storage' })
      }
      // Evidence altered on the way or on the edge: a security event (02_propuesta §6).
      logSecurity(event, 'edge_evidence_rejected', { ...where, reason: error.reason })
      notifyEvidenceRejected(findingId, kind, 'integrity')
      throw createError({ statusCode: 422, statusMessage: 'Unprocessable content' })
    }
    try {
      // The boxes of the render go with the expectation this file matched, in the same step as the file.
      await persistThenApply(async () => ds, store => planMarkStored(store, findingId, kind, file, expected))
    }
    catch (error) {
      if (!(error instanceof CommitTimeoutError)) await discardEvidenceFile(file)
      edgeLog('edge_message_failed', { reason: 'persist_error', ...where })
      throw createError({ statusCode: 503, statusMessage: 'Service unavailable' })
    }
  }

  ds.beginEvidenceUpload(findingId, kind)
  try {
    await storeAndCommit()
  }
  finally {
    ds.endEvidenceUpload(findingId, kind)
  }

  notifyEvidenceStored(findingId, kind)
  edgeLog('edge_evidence_stored', where)
  setResponseStatus(event, 201)
  return { findingId, kind, status: 'stored' }
})

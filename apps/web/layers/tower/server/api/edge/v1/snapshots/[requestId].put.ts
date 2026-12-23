import { noQuerySchema } from '#shared/http/query'
import { z } from 'zod'
import { requireEdgeUploader } from '../../../../edge/auth'
import { edgeConfig } from '../../../../edge/config'
import { bodyChunks, edgeUploadHeadersSchema, storeVerified, UploadError } from '../../../../edge/evidence'
import { edgeLog, planLiveSnapshot } from '../../../../edge/live'
import { consumeSnapshotExpectation, restoreSnapshotExpectation, snapshotExpectation } from '../../../../edge/snapshots'
import { logSecurity } from '~~/server/utils/security-log'
import { persistThenApply } from '../../../../persistence/journal'
import { towerStore } from '../../../../store/store'

const paramsSchema = z.strictObject({ requestId: z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/) })

/**
 * Snapshot upload of the edge (ADR 0019). Machine endpoint: the bearer token of the evidence upload.
 * The manifest is the response of the signed `snapshot` command: size and SHA-256 must match it.
 * 404 while the response is not applied yet (the edge retries) and for an unknown or expired request.
 * Persist then apply: the verified file is committed first (in the ingest chain), then set in the store. A failed commit
 * answers 503, changes nothing in memory and gives the expectation back: the retry of the edge is accepted. The file
 * on disk keeps the new bytes (the name of the camera is fixed; the store still points to the same name).
 */
export default defineEventHandler(async (event) => {
  requireEdgeUploader(event)
  await getValidatedQuery(event, noQuerySchema.parse)
  const { requestId } = await getValidatedRouterParams(event, paramsSchema.parse)
  if (getRequestHeader(event, 'content-length') === undefined) throw createError({ statusCode: 411, statusMessage: 'Length required' })
  const headers = edgeUploadHeadersSchema.safeParse({
    contentType: getRequestHeader(event, 'content-type'),
    contentLength: getRequestHeader(event, 'content-length'),
    sha256: getRequestHeader(event, 'x-content-sha256'),
    pointId: getRequestHeader(event, 'x-point-id'),
  })
  if (!headers.success) throw createError({ statusCode: 400, statusMessage: 'Bad request' })
  const { contentType, contentLength, sha256, pointId } = headers.data
  if (contentType !== 'image/jpeg') throw createError({ statusCode: 415, statusMessage: 'Unsupported media type' })
  const expected = snapshotExpectation(requestId, pointId)
  if (!expected) throw createError({ statusCode: 404, statusMessage: 'Not found' })
  const where = { requestId, cameraId: expected.cameraId, pointId }
  if (contentLength > expected.bytes) throw createError({ statusCode: 413, statusMessage: 'Payload too large' })
  if (sha256 !== expected.sha256 || contentLength !== expected.bytes) {
    logSecurity(event, 'edge_snapshot_rejected', { ...where, reason: sha256 !== expected.sha256 ? 'hash_differs_from_response' : 'size_differs_from_response' })
    throw createError({ statusCode: 422, statusMessage: 'Unprocessable content' })
  }
  // One upload per response: a second one gets 404 (until a failed commit gives the expectation back).
  consumeSnapshotExpectation(requestId)
  let file: string
  try {
    file = await storeVerified(bodyChunks(event), {
      dir: `${edgeConfig().evidenceDir}/snapshots`,
      name: `${expected.cameraId}.jpg`,
      expected: { sha256: expected.sha256, bytes: expected.bytes },
    })
  }
  catch (error) {
    if (!(error instanceof UploadError)) throw error
    if (error.reason === 'too_large') throw createError({ statusCode: 413, statusMessage: 'Payload too large' })
    if (error.reason === 'quota_exceeded') {
      logSecurity(event, 'edge_storage_quota_exceeded', where)
      throw createError({ statusCode: 507, statusMessage: 'Insufficient storage' })
    }
    logSecurity(event, 'edge_snapshot_rejected', { ...where, reason: error.reason })
    throw createError({ statusCode: 422, statusMessage: 'Unprocessable content' })
  }
  try {
    await persistThenApply(async () => towerStore(), ds => planLiveSnapshot(ds, expected.cameraId, file, expected.capturedWallMs))
  }
  catch {
    restoreSnapshotExpectation(requestId, expected)
    edgeLog('edge_message_failed', { reason: 'persist_error', ...where })
    throw createError({ statusCode: 503, statusMessage: 'Service unavailable' })
  }
  edgeLog('edge_snapshot_stored', where)
  setResponseStatus(event, 201)
  return { requestId, cameraId: expected.cameraId, status: 'stored' }
})

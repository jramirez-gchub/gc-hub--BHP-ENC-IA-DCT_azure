import { noQuerySchema } from '#shared/http/query'
import { RELEASE_ARTIFACT_NAME } from '@gchub/edge-contract'
import { z } from 'zod'
import { logSecurity } from '~~/server/utils/security-log'
import { requireEdgeUploader } from '../../../../../../edge/auth'
import { edgeConfig } from '../../../../../../edge/config'
import { edgeLog } from '../../../../../../edge/live'
import { openReleaseArtifact } from '../../../../../../edge/release-catalog'
import { findRelease } from '../../../../../../utils/tower-releases'

const paramsSchema = z.strictObject({
  releaseId: z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/),
  name: z.string().regex(RELEASE_ARTIFACT_NAME),
})
const pointIdSchema = z.string().max(8).regex(/^P-\d{2}$/)
/** The only accepted range: from byte N to the end (resume of a download). */
const OPEN_RANGE = /^bytes=(\d{1,15})-$/

const notFound = () => createError({ statusCode: 404, statusMessage: 'Not found' })

/**
 * Download of a release artifact by the edge (edge update, ADR 0028). Machine endpoint: the bearer token of the
 * evidence upload, and `X-Point-Id`. 404 when the release does not exist, is not a release of that point, or `name` is
 * not one of its 2 artifacts. 200 with the whole file; `Range: bytes=N-` gives 206 from byte N (any other range, or
 * N at or past the end, 416). The file is opened without following a link, and its size must be the size of the
 * release: a different file is never sent (404 and a security event). The edge checks the SHA-256 of the release.
 */
export default defineEventHandler(async (event) => {
  requireEdgeUploader(event)
  await getValidatedQuery(event, noQuerySchema.parse)
  const { releaseId, name } = await getValidatedRouterParams(event, paramsSchema.parse)
  const pointId = pointIdSchema.safeParse(getRequestHeader(event, 'x-point-id'))
  if (!pointId.success) throw createError({ statusCode: 400, statusMessage: 'Bad request' })
  const release = findRelease(releaseId)
  if (!release) throw notFound()
  const where = { pointId: pointId.data, releaseId }
  if (release.pointId !== pointId.data) {
    logSecurity(event, 'edge_release_point_mismatch', where)
    throw notFound()
  }
  const artifact = [release.artifacts.software, release.artifacts.model].find(a => a.name === name)
  if (!artifact) throw notFound()
  const range = getRequestHeader(event, 'range')
  let start = 0
  if (range !== undefined) {
    const match = OPEN_RANGE.exec(range)
    start = match ? Number(match[1]) : Number.NaN
    if (!Number.isSafeInteger(start) || start >= artifact.bytes) {
      setResponseHeader(event, 'Content-Range', `bytes */${artifact.bytes}`)
      throw createError({ statusCode: 416, statusMessage: 'Range not satisfiable' })
    }
  }
  const opened = await openReleaseArtifact(edgeConfig().releaseDir, artifact.name)
  if (!opened.ok) {
    edgeLog('edge_release_artifact_missing', { ...where, reason: opened.reason })
    throw notFound()
  }
  if (opened.size !== artifact.bytes) {
    await opened.handle.close().catch(() => undefined)
    logSecurity(event, 'edge_release_artifact_mismatch', { ...where, reason: 'size_differs_from_release' })
    throw notFound()
  }
  setResponseHeaders(event, {
    'Content-Type': 'application/octet-stream',
    'Content-Length': artifact.bytes - start,
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'no-store',
    'X-Content-SHA256': artifact.sha256,
    'X-Content-Type-Options': 'nosniff',
  })
  if (start > 0) {
    setResponseStatus(event, 206)
    setResponseHeader(event, 'Content-Range', `bytes ${start}-${artifact.bytes - 1}/${artifact.bytes}`)
  }
  edgeLog('edge_release_artifact_sent', { ...where, name: artifact.name, start })
  // Streamed from the open handle (never the whole file in memory); the stream closes the handle at its end.
  return sendStream(event, opened.handle.createReadStream({ start, end: artifact.bytes - 1 }))
})

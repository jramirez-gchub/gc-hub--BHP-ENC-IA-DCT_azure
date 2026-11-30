import { noQuerySchema } from '#shared/http/query'
import { requirePermission } from '~~/server/utils/authz'
import type { EvidenceStatus } from '../../../../../../shared/tower'
import { evidenceParamsSchema } from '../../../../../../shared/tower'
import { ensureEvidence, evidenceReasonCode } from '../../../../../edge/evidence-fetch'
import { audit, findingInScope, userRef } from '../../../../../utils/tower-data'
import { sendImage, sendVideo } from '../../../../../utils/tower-files'

/**
 * Anonymized evidence of a finding. Every view of a file writes an audit entry, thumbnails included (PR-4, 05 §4.4).
 * The file comes from the edge (ADR 0020): when the cloud does not have it, the app asks the edge (`evidence.fetch`)
 * and waits a few seconds. Without the file yet it answers the JSON state of
 * GET .../evidence/:kind/status (202 with Retry-After, 409, 404, 410, 429 or 503) and writes no view entry.
 */
export default defineEventHandler(async (event) => {
  const auth = requirePermission(event, 'tower:read')
  await getValidatedQuery(event, noQuerySchema.parse)
  const { id, kind } = await getValidatedRouterParams(event, evidenceParamsSchema.parse)
  const { finding } = await findingInScope(id, auth, event)
  // A new command to the edge leaves only after its audit entry committed (SEG-04).
  const result = await ensureEvidence(finding, kind, userRef(auth), { beforeRequest: () => audit(event, auth, 'evidence_request', { kind: 'finding', id, code: finding.code }, kind) })
  const file = result.file
  if (result.state !== 'ready' || !file) {
    setResponseStatus(event, result.status === 200 ? 202 : result.status)
    if (result.retryAfterSeconds !== null) setResponseHeader(event, 'Retry-After', result.retryAfterSeconds)
    const body: EvidenceStatus = { findingId: id, kind, state: result.state === 'rate_limited' ? 'unavailable' : result.state, reason: result.reason, code: evidenceReasonCode(result.reason), url: null, retryAfterSeconds: result.retryAfterSeconds, boxes: (result.finding ?? finding).evidence.boxes }
    return body
  }
  await audit(event, auth, `evidence_view_${kind}`, { kind: 'finding', id, code: finding.code })
  return kind === 'clip' ? sendVideo(event, file) : sendImage(event, file)
})

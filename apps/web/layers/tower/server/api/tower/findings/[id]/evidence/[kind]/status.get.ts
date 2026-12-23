import { noQuerySchema } from '#shared/http/query'
import { requirePermission } from '~~/server/utils/authz'
import type { EvidenceStatus } from '../../../../../../../shared/tower'
import { evidenceParamsSchema } from '../../../../../../../shared/tower'
import { ensureEvidence, evidenceReasonCode } from '../../../../../../edge/evidence-fetch'
import { audit, findingInScope, userRef } from '../../../../../../utils/tower-data'

/**
 * State of the evidence of a finding, for the viewer (ADR 0020, 04_contrato_api.md §8.6). It asks the edge for the file
 * when the cloud does not have it (`evidence.fetch`, one command per finding and kind) and waits at most 3 s.
 * - 200 `ready`: `url` serves the file (the GET of the file writes the view entry of the audit).
 * - 202 `pending`: the file is on its way. Ask again after `Retry-After` seconds.
 * - 409 `unavailable`: the point has no link, or the edge failed. 503: the cloud has no link to the edges.
 * - 404 `not_found` and 410 `gone`: the edge does not have the file, or its retention expired.
 * - 429: too many new requests of this user (30 per minute, 400 per UTC day).
 * `boxes` are the boxes of the stored file as fractions of the frame. While the file is on its way (`pending`) they are
 * the boxes of the file the cloud already has (none for a finding of the history): the boxes of a render reach the
 * finding only with its verified file.
 */
export default defineEventHandler(async (event): Promise<EvidenceStatus> => {
  const auth = requirePermission(event, 'tower:read')
  await getValidatedQuery(event, noQuerySchema.parse)
  const { id, kind } = await getValidatedRouterParams(event, evidenceParamsSchema.parse)
  const { finding } = await findingInScope(id, auth, event)
  // A new command to the edge leaves only after its audit entry committed (SEG-04).
  const result = await ensureEvidence(finding, kind, userRef(auth), { beforeRequest: () => audit(event, auth, 'evidence_request', { kind: 'finding', id, code: finding.code }, kind) })
  if (result.status !== 200) setResponseStatus(event, result.status)
  if (result.retryAfterSeconds !== null) setResponseHeader(event, 'Retry-After', result.retryAfterSeconds)
  const current = result.finding
  return {
    findingId: id,
    kind,
    state: result.state === 'rate_limited' ? 'unavailable' : result.state,
    reason: result.reason, code: evidenceReasonCode(result.reason),
    url: result.state === 'ready' ? `/api/tower/findings/${id}/evidence/${kind}` : null,
    retryAfterSeconds: result.retryAfterSeconds,
    boxes: current?.evidence.boxes ?? finding.evidence.boxes,
  }
})

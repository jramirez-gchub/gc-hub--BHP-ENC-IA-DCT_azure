import { requirePermission } from '~~/server/utils/authz'
import type { EvidenceStatus } from '../../../../../../../shared/ola1'
import { evidenceParamsSchema } from '../../../../../../../shared/ola1'
import { ensureEvidence } from '../../../../../../edge/evidence-fetch'
import { audit, findingInScope, userRef } from '../../../../../../utils/ola1-data'

/**
 * State of the evidence of a finding, for the viewer (ADR 0020, 04_contrato_api.md §8.6). It asks the edge for the file
 * when the cloud does not have it (`evidence.fetch`, one command per finding and kind) and waits at most 3 s.
 * - 200 `ready`: `url` serves the file (the GET of the file writes the view entry of the audit).
 * - 202 `pending`: the file is on its way. Ask again after `Retry-After` seconds.
 * - 409 `unavailable`: the point has no link, or the edge failed. 503: the cloud has no link to the edges.
 * - 404 `not_found` and 410 `gone`: the edge does not have the file, or its retention expired.
 * - 429: too many new requests of this user (30 per minute).
 * `boxes` are the boxes of the image as fractions of the frame (known once the edge answered).
 */
export default defineEventHandler(async (event): Promise<EvidenceStatus> => {
  const auth = requirePermission(event, 'ola1:read')
  const { id, kind } = await getValidatedRouterParams(event, evidenceParamsSchema.parse)
  const { ds, finding } = await findingInScope(id, auth)
  const result = await ensureEvidence(ds, finding, kind, userRef(auth))
  if (result.requested) audit(event, auth, 'evidence_request', { kind: 'finding', id, code: finding.code }, kind)
  if (result.status !== 200) setResponseStatus(event, result.status)
  if (result.retryAfterSeconds !== null) setResponseHeader(event, 'Retry-After', result.retryAfterSeconds)
  const current = ds.findingsById.get(id)
  return {
    findingId: id,
    kind,
    state: result.state === 'rate_limited' ? 'unavailable' : result.state,
    reason: result.reason,
    url: result.state === 'ready' ? `/api/ola1/findings/${id}/evidence/${kind}` : null,
    retryAfterSeconds: result.retryAfterSeconds,
    boxes: current?.evidence.boxes ?? finding.evidence.boxes,
  }
})

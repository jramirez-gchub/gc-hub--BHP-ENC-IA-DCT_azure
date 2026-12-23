import { noQuerySchema } from '#shared/http/query'
import { requirePermission } from '~~/server/utils/authz'
import type { FindingReview } from '../../../../../shared/tower'
import { decisionBodySchema, findingIdParamsSchema } from '../../../../../shared/tower'
import { auditChange, currentFinding, findingInScope, publish, requirePointInScopeNow, runAction, userRef } from '../../../../utils/tower-data'
import { findingDetail } from '../../../../utils/tower-views'

/**
 * Human decision (RH-1 to RH-3). The first decision wins; a second one gets 409 with the existing review.
 * Persist then apply: the review and its audit entry commit together, one decision per finding at a time
 * (`runAction`, key `finding:<id>`), so two requests can never both pass the "pending" check. The point scope is
 * checked again inside the queue, right before the commit.
 */
export default defineEventHandler(async (event) => {
  const auth = requirePermission(event, 'tower-findings:review')
  await getValidatedQuery(event, noQuerySchema.parse)
  const { id } = await getValidatedRouterParams(event, findingIdParamsSchema.parse)
  const body = await readValidatedBody(event, decisionBodySchema.parse)
  const { ds, finding: found } = await findingInScope(id, auth, event)
  const { finding, review } = await runAction(`finding:${id}`, async (commit) => {
    await requirePointInScopeNow(ds, auth, found.pointId, event, `finding:${id}`)
    // The review of now: another decision may have committed while this request waited.
    const finding = currentFinding(ds.findingsById.get(id) ?? found)
    if (finding.review.status !== 'pending') {
      throw createError({ statusCode: 409, statusMessage: 'Finding already decided', data: { review: finding.review } })
    }
    const review: FindingReview = {
      status: body.decision === 'confirm' ? 'confirmed' : body.decision === 'dismiss' ? 'dismissed' : 'escalated',
      decidedAt: new Date(ds.now).toISOString(),
      decidedBy: userRef(auth),
      reason: body.decision === 'dismiss' ? body.reason : null,
      note: body.note ?? null,
      escalatedTo: body.decision === 'escalate' ? body.escalatedTo : null,
    }
    await commit([
      { kind: 'review.set', findingId: id, review },
      auditChange(event, auth, `finding_${review.status}`, { kind: 'finding', id, code: finding.code }, review.reason ?? review.escalatedTo),
    ])
    return { finding, review }
  })
  publish({ event: 'finding.updated', data: { id, reviewStatus: review.status, decidedBy: review.decidedBy, decidedAt: review.decidedAt } })
  return findingDetail(ds, { ...finding, review })
})

import { noQuerySchema } from '#shared/http/query'
import { requirePermission } from '~~/server/utils/authz'
import type { FindingReview } from '../../../../../shared/ola1'
import { decisionBodySchema, findingIdParamsSchema } from '../../../../../shared/ola1'
import { audit, findingInScope, ola1State, publish, userRef } from '../../../../utils/ola1-data'
import { findingDetail } from '../../../../utils/ola1-views'

/** Human decision (RH-1 to RH-3). The first decision wins; a second one gets 409 with the existing review. */
export default defineEventHandler(async (event) => {
  const auth = requirePermission(event, 'ola1-findings:review')
  await getValidatedQuery(event, noQuerySchema.parse)
  const { id } = await getValidatedRouterParams(event, findingIdParamsSchema.parse)
  const body = await readValidatedBody(event, decisionBodySchema.parse)
  const { ds, finding } = await findingInScope(id, auth, event)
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
  ola1State().reviews.set(id, review)
  audit(event, auth, `finding_${review.status}`, { kind: 'finding', id, code: finding.code }, review.reason ?? review.escalatedTo)
  publish({ event: 'finding.updated', data: { id, reviewStatus: review.status, decidedBy: review.decidedBy, decidedAt: review.decidedAt } })
  return findingDetail(ds, { ...finding, review })
})

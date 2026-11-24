import { noQuerySchema } from '#shared/http/query'
import { requirePermission } from '~~/server/utils/authz'
import { findingIdParamsSchema, PRESERVE_REASON_LABELS, preserveBodySchema } from '../../../../../shared/ola1'
import { auditChange, commitChanges, currentFinding, findingInScope, oneAtATime, userRef } from '../../../../utils/ola1-data'
import { findingDetail } from '../../../../utils/ola1-views'

/**
 * Keeps the evidence after the 60-day retention (DAT-05). Needs a reason from the list. Persist then apply: the mark, the
 * trace step and the audit entry commit together, one preservation at a time (a second one gets 409).
 */
export default defineEventHandler(async (event) => {
  const auth = requirePermission(event, 'ola1-evidence:preserve')
  await getValidatedQuery(event, noQuerySchema.parse)
  const { id } = await getValidatedRouterParams(event, findingIdParamsSchema.parse)
  const { reason } = await readValidatedBody(event, preserveBodySchema.parse)
  const { ds, finding: found } = await findingInScope(id, auth, event)
  const finding = await oneAtATime(async () => {
    const finding = currentFinding(ds.findingsById.get(id) ?? found)
    if (finding.preserved) throw createError({ statusCode: 409, statusMessage: 'Evidence already preserved' })
    await commitChanges([
      { kind: 'preserved.added', findingId: id },
      { kind: 'trace.added', findingId: id, entry: { step: 'preserved', label: `Evidencia preservada · ${PRESERVE_REASON_LABELS[reason]}`, at: new Date(ds.now).toISOString(), actor: { kind: 'user', ...userRef(auth) }, detail: { reason } } },
      auditChange(event, auth, 'evidence_preserve', { kind: 'finding', id, code: finding.code }, reason),
    ])
    return finding
  })
  return findingDetail(ds, { ...finding, preserved: true })
})

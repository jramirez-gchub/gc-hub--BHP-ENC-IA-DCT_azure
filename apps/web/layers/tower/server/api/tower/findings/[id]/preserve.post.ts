import { noQuerySchema } from '#shared/http/query'
import { requirePermission } from '~~/server/utils/authz'
import { findingIdParamsSchema, PRESERVE_REASON_LABELS, preserveBodySchema } from '../../../../../shared/tower'
import { auditChange, currentFinding, findingInScope, requirePointInScopeNow, runAction, userRef } from '../../../../utils/tower-data'
import { findingDetail } from '../../../../utils/tower-views'

/**
 * Keeps the evidence after the 60-day retention (DAT-05). Needs a reason from the list. Persist then apply: the mark, the
 * trace step and the audit entry commit together, one action per finding at a time (key `finding:<id>`; a second
 * preservation gets 409). The point scope is checked again inside the queue, right before the commit.
 */
export default defineEventHandler(async (event) => {
  const auth = requirePermission(event, 'tower-evidence:preserve')
  await getValidatedQuery(event, noQuerySchema.parse)
  const { id } = await getValidatedRouterParams(event, findingIdParamsSchema.parse)
  const { reason } = await readValidatedBody(event, preserveBodySchema.parse)
  const { ds, finding: found } = await findingInScope(id, auth, event)
  const finding = await runAction(`finding:${id}`, async (commit) => {
    await requirePointInScopeNow(ds, auth, found.pointId, event, `finding:${id}`)
    const finding = currentFinding(ds.findingsById.get(id) ?? found)
    if (finding.preserved) throw createError({ statusCode: 409, statusMessage: 'Evidence already preserved' })
    const at = new Date(ds.now).toISOString()
    await commit([
      { kind: 'preserved.added', findingId: id, reason, at, by: userRef(auth) },
      { kind: 'trace.added', findingId: id, entry: { step: 'preserved', label: `Evidencia preservada · ${PRESERVE_REASON_LABELS[reason]}`, at, actor: { kind: 'user', ...userRef(auth) }, detail: { reason } } },
      auditChange(event, auth, 'evidence_preserve', { kind: 'finding', id, code: finding.code }, reason),
    ])
    return finding
  })
  return findingDetail(ds, { ...finding, preserved: true })
})

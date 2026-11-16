import { noQuerySchema } from '#shared/http/query'
import { requirePermission } from '~~/server/utils/authz'
import { findingIdParamsSchema, PRESERVE_REASON_LABELS, preserveBodySchema } from '../../../../../shared/ola1'
import { addTrace, audit, findingInScope, ola1State, userRef } from '../../../../utils/ola1-data'
import { findingDetail } from '../../../../utils/ola1-views'

/** Keeps the evidence after the 60-day retention (DAT-05). Needs a reason from the list. */
export default defineEventHandler(async (event) => {
  const auth = requirePermission(event, 'ola1-evidence:preserve')
  await getValidatedQuery(event, noQuerySchema.parse)
  const { id } = await getValidatedRouterParams(event, findingIdParamsSchema.parse)
  const { reason } = await readValidatedBody(event, preserveBodySchema.parse)
  const { ds, finding } = await findingInScope(id, auth, event)
  if (finding.preserved) throw createError({ statusCode: 409, statusMessage: 'Evidence already preserved' })
  ola1State().preserved.add(id)
  addTrace(id, { step: 'preserved', label: `Evidencia preservada · ${PRESERVE_REASON_LABELS[reason]}`, at: new Date(ds.now).toISOString(), actor: { kind: 'user', ...userRef(auth) }, detail: { reason } })
  audit(event, auth, 'evidence_preserve', { kind: 'finding', id, code: finding.code }, reason)
  return findingDetail(ds, { ...finding, preserved: true })
})

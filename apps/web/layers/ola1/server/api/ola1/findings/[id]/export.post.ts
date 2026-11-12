import { requirePermission } from '~~/server/utils/authz'
import { exportBodySchema, findingIdParamsSchema } from '../../../../../shared/ola1'
import { addTrace, audit, findingInScope, userRef } from '../../../../utils/ola1-mock'

/** Evidence export with a reason (PR-5, DAT-11). Mock mode: the link points to the anonymized image. */
export default defineEventHandler(async (event) => {
  const auth = requirePermission(event, 'ola1-evidence:export')
  const { id } = await getValidatedRouterParams(event, findingIdParamsSchema.parse)
  const { reason } = await readValidatedBody(event, exportBodySchema.parse)
  const { ds, finding } = await findingInScope(id, auth)
  addTrace(id, { step: 'exported', label: 'Evidencia exportada', at: new Date(ds.now).toISOString(), actor: { kind: 'user', ...userRef(auth) } })
  audit(event, auth, 'evidence_export', { kind: 'finding', id, code: finding.code }, reason)
  return { downloadUrl: finding.evidence.imageUrl, expiresAt: new Date(Date.now() + 10 * 60_000).toISOString() }
})

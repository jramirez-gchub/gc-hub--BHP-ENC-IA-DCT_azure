import { noQuerySchema } from '#shared/http/query'
import { requirePermission } from '~~/server/utils/authz'
import { findingIdParamsSchema, noteBodySchema } from '../../../../../shared/tower'
import { auditChange, findingInScope, requirePointInScopeNow, runAction, userRef } from '../../../../utils/tower-data'
import { findingDetail } from '../../../../utils/tower-views'

/**
 * A note of a reviewer in the trace of a finding. Persist then apply: the trace step and its audit entry commit together,
 * in the queue of the finding (key `finding:<id>`). The point scope is checked again right before the commit.
 */
export default defineEventHandler(async (event) => {
  const auth = requirePermission(event, 'tower-findings:review')
  await getValidatedQuery(event, noQuerySchema.parse)
  const { id } = await getValidatedRouterParams(event, findingIdParamsSchema.parse)
  const { note } = await readValidatedBody(event, noteBodySchema.parse)
  const { ds, finding } = await findingInScope(id, auth, event)
  await runAction(`finding:${id}`, async (commit) => {
    await requirePointInScopeNow(ds, auth, finding.pointId, event, `finding:${id}`)
    await commit([
      { kind: 'trace.added', findingId: id, entry: { step: 'noted', label: `Nota: ${note}`, at: new Date(ds.now).toISOString(), actor: { kind: 'user', ...userRef(auth) } } },
      auditChange(event, auth, 'finding_note', { kind: 'finding', id, code: finding.code }),
    ])
  })
  return findingDetail(ds, finding)
})

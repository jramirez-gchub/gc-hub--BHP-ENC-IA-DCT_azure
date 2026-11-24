import { requirePermission } from '~~/server/utils/authz'
import { auditQuerySchema } from '../../../../shared/ola1-config'
import { auditPage } from '../../../utils/ola1-config'
import { audit, ola1Data, requireFullScope } from '../../../utils/ola1-data'

/** Audit log: accesses, evidence views, exports, PTZ and configuration changes (P9-1 "Auditoría"). */
export default defineEventHandler(async (event) => {
  const auth = requirePermission(event, 'ola1-audit:read')
  const query = await getValidatedQuery(event, auditQuerySchema.parse)
  const ds = await ola1Data()
  requireFullScope(ds, auth, event)
  // One entry per opening of the log (first page), not per page or filter change.
  if (query.page === 1 && !query.action && !query.user && !query.result) await audit(event, auth, 'audit_view', { kind: 'audit', id: 'log' })
  return auditPage(ds, query)
})

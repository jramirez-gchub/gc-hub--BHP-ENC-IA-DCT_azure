import { requirePermission } from '~~/server/utils/authz'
import { auditQuerySchema } from '../../../../shared/tower-config'
import { auditPage } from '../../../utils/tower-config'
import { audit, towerData, requireFullScope } from '../../../utils/tower-data'

/** Audit log: accesses, evidence views, exports, PTZ and configuration changes (P9-1 "Auditoría"). */
export default defineEventHandler(async (event) => {
  const auth = requirePermission(event, 'tower-audit:read')
  const query = await getValidatedQuery(event, auditQuerySchema.parse)
  const ds = await towerData()
  requireFullScope(ds, auth, event)
  // One entry per opening of the log (first page), not per page or filter change.
  if (query.page === 1 && !query.action && !query.user && !query.result) await audit(event, auth, 'audit_view', { kind: 'audit', id: 'log' })
  return auditPage(ds, query)
})

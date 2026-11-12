import { requirePermission } from '~~/server/utils/authz'
import type { EventRulesResponse } from '../../../../shared/ola1-config'
import { eventRules } from '../../../utils/ola1-config'
import { envelope, ola1Dataset } from '../../../utils/ola1-mock'

/** Event types with severity, rule, minimum confidence and state (P9-5). The list is a proposal (TBD-02). */
export default defineEventHandler(async (event): Promise<EventRulesResponse> => {
  requirePermission(event, 'ola1:read')
  const ds = await ola1Dataset()
  return { ...envelope(ds), status: ds.api.eventRules.status, tbdId: ds.api.eventRules.tbdId, note: ds.api.eventRules.note, items: eventRules(ds) }
})

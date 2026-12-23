import { noQuerySchema } from '#shared/http/query'
import { requirePermission } from '~~/server/utils/authz'
import { EVENT_RULES_META } from '../../../../shared/tower-catalog'
import type { EventRulesResponse } from '../../../../shared/tower-config'
import { eventRules } from '../../../utils/tower-config'
import { envelope, towerData } from '../../../utils/tower-data'

/** Event types with severity, rule, minimum confidence and state (P9-5). The list is a proposal (TBD-02). */
export default defineEventHandler(async (event): Promise<EventRulesResponse> => {
  requirePermission(event, 'tower:read')
  await getValidatedQuery(event, noQuerySchema.parse)
  const ds = await towerData()
  return { ...envelope(ds), ...EVENT_RULES_META, items: eventRules() }
})

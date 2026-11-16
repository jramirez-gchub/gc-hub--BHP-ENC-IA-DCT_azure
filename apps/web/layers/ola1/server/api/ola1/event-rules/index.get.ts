import { noQuerySchema } from '#shared/http/query'
import { requirePermission } from '~~/server/utils/authz'
import { EVENT_RULES_META } from '../../../../shared/ola1-catalog'
import type { EventRulesResponse } from '../../../../shared/ola1-config'
import { eventRules } from '../../../utils/ola1-config'
import { envelope, ola1Data } from '../../../utils/ola1-data'

/** Event types with severity, rule, minimum confidence and state (P9-5). The list is a proposal (TBD-02). */
export default defineEventHandler(async (event): Promise<EventRulesResponse> => {
  requirePermission(event, 'ola1:read')
  await getValidatedQuery(event, noQuerySchema.parse)
  const ds = await ola1Data()
  return { ...envelope(ds), ...EVENT_RULES_META, items: eventRules() }
})

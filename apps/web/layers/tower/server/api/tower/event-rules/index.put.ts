import { noQuerySchema } from '#shared/http/query'
import { requirePermission } from '~~/server/utils/authz'
import { EVENT_RULES_META } from '../../../../shared/tower-catalog'
import type { EventRulesResponse } from '../../../../shared/tower-config'
import { eventRuleUpdateSchema } from '../../../../shared/tower-config'
import { eventRules } from '../../../utils/tower-config'
import { auditChange, envelope, towerData, requireFullScope, requireFullScopeNow, runAction } from '../../../utils/tower-data'

/** Changes severity, minimum confidence, state and parameters of one event rule (P9-5). Writes audit. */
export default defineEventHandler(async (event): Promise<EventRulesResponse> => {
  const auth = requirePermission(event, 'tower-config:write')
  await getValidatedQuery(event, noQuerySchema.parse)
  const body = await readValidatedBody(event, eventRuleUpdateSchema.parse)
  const ds = await towerData()
  requireFullScope(ds, auth, event)
  // Persist then apply: the rule and its audit entry commit together. One at a time (key `event-rules`): the change
  // carries the whole rule. The full scope is checked again inside the queue, right before the commit.
  await runAction('event-rules', async (commit) => {
    await requireFullScopeNow(ds, auth, event)
    const rule = eventRules().find(r => r.id === body.id)
    if (!rule) throw createError({ statusCode: 404, statusMessage: 'Not found' })
    Object.assign(rule, { severity: body.severity, minConfidence: body.minConfidence, active: body.active })
    if (body.distanceM !== undefined && rule.params?.distanceM !== undefined) rule.params = { ...rule.params, distanceM: body.distanceM }
    await commit([
      { kind: 'event-rule.set', rule },
      auditChange(event, auth, 'event_rule_update', { kind: 'event_rule', id: rule.id }),
    ])
  })
  return { ...envelope(ds), ...EVENT_RULES_META, items: eventRules() }
})

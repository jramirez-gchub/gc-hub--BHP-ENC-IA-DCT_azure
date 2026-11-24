import { noQuerySchema } from '#shared/http/query'
import { requirePermission } from '~~/server/utils/authz'
import { EVENT_RULES_META } from '../../../../shared/ola1-catalog'
import type { EventRulesResponse } from '../../../../shared/ola1-config'
import { eventRuleUpdateSchema } from '../../../../shared/ola1-config'
import { eventRules } from '../../../utils/ola1-config'
import { auditChange, commitChanges, envelope, ola1Data, oneAtATime, requireFullScope } from '../../../utils/ola1-data'

/** Changes severity, minimum confidence, state and parameters of one event rule (P9-5). Writes audit. */
export default defineEventHandler(async (event): Promise<EventRulesResponse> => {
  const auth = requirePermission(event, 'ola1-config:write')
  await getValidatedQuery(event, noQuerySchema.parse)
  const body = await readValidatedBody(event, eventRuleUpdateSchema.parse)
  const ds = await ola1Data()
  requireFullScope(ds, auth, event)
  // Persist then apply: the rule and its audit entry commit together. One at a time: the change carries the whole rule.
  await oneAtATime(async () => {
    const rule = eventRules().find(r => r.id === body.id)
    if (!rule) throw createError({ statusCode: 404, statusMessage: 'Not found' })
    Object.assign(rule, { severity: body.severity, minConfidence: body.minConfidence, active: body.active })
    if (body.distanceM !== undefined && rule.params?.distanceM !== undefined) rule.params = { ...rule.params, distanceM: body.distanceM }
    await commitChanges([
      { kind: 'event-rule.set', rule },
      auditChange(event, auth, 'event_rule_update', { kind: 'event_rule', id: rule.id }),
    ])
  })
  return { ...envelope(ds), ...EVENT_RULES_META, items: eventRules() }
})

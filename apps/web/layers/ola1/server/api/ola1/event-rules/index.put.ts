import { requirePermission } from '~~/server/utils/authz'
import type { EventRulesResponse } from '../../../../shared/ola1-config'
import { eventRuleUpdateSchema } from '../../../../shared/ola1-config'
import { eventRules } from '../../../utils/ola1-config'
import { audit, envelope, ola1Dataset, requireFullScope } from '../../../utils/ola1-mock'

/** Changes severity, minimum confidence, state and parameters of one event rule (P9-5). Writes audit. */
export default defineEventHandler(async (event): Promise<EventRulesResponse> => {
  const auth = requirePermission(event, 'ola1-config:write')
  const body = await readValidatedBody(event, eventRuleUpdateSchema.parse)
  const ds = await ola1Dataset()
  requireFullScope(ds, auth)
  const items = eventRules(ds)
  const rule = items.find(r => r.id === body.id)
  if (!rule) throw createError({ statusCode: 404, statusMessage: 'Not found' })
  Object.assign(rule, { severity: body.severity, minConfidence: body.minConfidence, active: body.active })
  if (body.distanceM !== undefined && rule.params?.distanceM !== undefined) rule.params = { ...rule.params, distanceM: body.distanceM }
  audit(event, auth, 'event_rule_update', { kind: 'event_rule', id: rule.id })
  return { ...envelope(ds), status: ds.api.eventRules.status, tbdId: ds.api.eventRules.tbdId, note: ds.api.eventRules.note, items }
})

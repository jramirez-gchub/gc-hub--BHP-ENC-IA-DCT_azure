import { requirePermission } from '~~/server/utils/authz'
import type { EventRulesResponse } from '../../../../shared/ola1-config'
import { eventRuleCreateSchema } from '../../../../shared/ola1-config'
import { eventRules } from '../../../utils/ola1-config'
import { audit, envelope, ola1Dataset, requireFullScope } from '../../../utils/ola1-mock'

const MAX_DRAFTS = 20

/** New use case in draft state (P9-5). It is inactive: it has no detector until a model supports it. */
export default defineEventHandler(async (event): Promise<EventRulesResponse> => {
  const auth = requirePermission(event, 'ola1-config:write')
  const body = await readValidatedBody(event, eventRuleCreateSchema.parse)
  const ds = await ola1Dataset()
  requireFullScope(ds, auth)
  const items = eventRules(ds)
  const drafts = items.filter(r => r.draft).length
  if (drafts >= MAX_DRAFTS) throw createError({ statusCode: 409, statusMessage: 'Too many draft event types' })
  const rule = { id: `draft_${drafts + 1}`, label: body.label, severity: body.severity, rule: body.rule, minConfidence: 0.8, active: false, requirementIds: [], draft: true }
  items.push(rule)
  audit(event, auth, 'event_rule_create', { kind: 'event_rule', id: rule.id })
  setResponseStatus(event, 201)
  return { ...envelope(ds), status: ds.api.eventRules.status, tbdId: ds.api.eventRules.tbdId, note: ds.api.eventRules.note, items }
})

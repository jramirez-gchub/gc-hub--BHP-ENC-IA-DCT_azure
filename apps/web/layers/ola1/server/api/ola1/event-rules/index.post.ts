import { noQuerySchema } from '#shared/http/query'
import { requirePermission } from '~~/server/utils/authz'
import { EVENT_RULES_META } from '../../../../shared/ola1-catalog'
import type { EventRulesResponse } from '../../../../shared/ola1-config'
import { eventRuleCreateSchema } from '../../../../shared/ola1-config'
import { eventRules } from '../../../utils/ola1-config'
import { audit, envelope, ola1Data, requireFullScope } from '../../../utils/ola1-data'

const MAX_DRAFTS = 20

/** New use case in draft state (P9-5). It is inactive: it has no detector until a model supports it. */
export default defineEventHandler(async (event): Promise<EventRulesResponse> => {
  const auth = requirePermission(event, 'ola1-config:write')
  await getValidatedQuery(event, noQuerySchema.parse)
  const body = await readValidatedBody(event, eventRuleCreateSchema.parse)
  const ds = await ola1Data()
  requireFullScope(ds, auth, event)
  const items = eventRules()
  const drafts = items.filter(r => r.draft).length
  if (drafts >= MAX_DRAFTS) throw createError({ statusCode: 409, statusMessage: 'Too many draft event types' })
  const rule = { id: `draft_${drafts + 1}`, label: body.label, severity: body.severity, rule: body.rule, minConfidence: 0.8, active: false, requirementIds: [], draft: true }
  items.push(rule)
  await audit(event, auth, 'event_rule_create', { kind: 'event_rule', id: rule.id })
  setResponseStatus(event, 201)
  return { ...envelope(ds), ...EVENT_RULES_META, items }
})

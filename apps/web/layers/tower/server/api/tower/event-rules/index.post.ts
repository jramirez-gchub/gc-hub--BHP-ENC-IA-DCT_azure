import { noQuerySchema } from '#shared/http/query'
import { requirePermission } from '~~/server/utils/authz'
import { EVENT_RULES_META } from '../../../../shared/tower-catalog'
import type { EventRulesResponse } from '../../../../shared/tower-config'
import { eventRuleCreateSchema } from '../../../../shared/tower-config'
import { eventRules, nextDraftRuleId } from '../../../utils/tower-config'
import { auditChange, envelope, towerData, requireFullScope, requireFullScopeNow, runAction } from '../../../utils/tower-data'

const MAX_DRAFTS = 20

/** New use case in draft state (P9-5). It is inactive: it has no detector until a model supports it. */
export default defineEventHandler(async (event): Promise<EventRulesResponse> => {
  const auth = requirePermission(event, 'tower-config:write')
  await getValidatedQuery(event, noQuerySchema.parse)
  const body = await readValidatedBody(event, eventRuleCreateSchema.parse)
  const ds = await towerData()
  requireFullScope(ds, auth, event)
  // Persist then apply: the rule and its audit entry commit together. One at a time (key `event-rules`): the id comes
  // from the list. The full scope is checked again inside the queue, right before the commit.
  await runAction('event-rules', async (commit) => {
    await requireFullScopeNow(ds, auth, event)
    const items = eventRules()
    if (items.filter(r => r.draft).length >= MAX_DRAFTS) throw createError({ statusCode: 409, statusMessage: 'Too many draft event types' })
    const rule = { id: nextDraftRuleId(items), label: body.label, severity: body.severity, rule: body.rule, minConfidence: 0.8, active: false, requirementIds: [], draft: true }
    await commit([
      { kind: 'event-rule.set', rule },
      auditChange(event, auth, 'event_rule_create', { kind: 'event_rule', id: rule.id }),
    ])
  })
  setResponseStatus(event, 201)
  return { ...envelope(ds), ...EVENT_RULES_META, items: eventRules() }
})

import { noQuerySchema } from '#shared/http/query'
import { requirePermission } from '~~/server/utils/authz'
import { zoneDiscardSchema } from '../../../../shared/tower-config'
import { discardDraft, zonesView } from '../../../utils/tower-config'
import { auditChange, pointInScope, requirePointInScopeNow } from '../../../utils/tower-data'

/** Deletes the draft of a point. The published version stays. */
export default defineEventHandler(async (event) => {
  const auth = requirePermission(event, 'tower-config:write')
  await getValidatedQuery(event, noQuerySchema.parse)
  const { pointId } = await readValidatedBody(event, zoneDiscardSchema.parse)
  const { ds } = await pointInScope(pointId, auth, event)
  // Persist then apply: the discard and its audit entry commit together (no audit when there is no draft).
  // The point scope is checked again in the queue of the point, right before the commit.
  await discardDraft(ds, pointId, {
    audit: () => auditChange(event, auth, 'zone_draft_discard', { kind: 'point', id: pointId }),
    recheck: () => requirePointInScopeNow(ds, auth, pointId, event, `point:${pointId}`),
  })
  return zonesView(ds, pointId)
})

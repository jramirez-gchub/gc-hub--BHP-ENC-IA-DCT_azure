import { noQuerySchema } from '#shared/http/query'
import { requirePermission } from '~~/server/utils/authz'
import { zoneDiscardSchema } from '../../../../shared/ola1-config'
import { discardDraft, zonesView } from '../../../utils/ola1-config'
import { auditChange, pointInScope } from '../../../utils/ola1-data'

/** Deletes the draft of a point. The published version stays. */
export default defineEventHandler(async (event) => {
  const auth = requirePermission(event, 'ola1-config:write')
  await getValidatedQuery(event, noQuerySchema.parse)
  const { pointId } = await readValidatedBody(event, zoneDiscardSchema.parse)
  const { ds } = await pointInScope(pointId, auth, event)
  // Persist then apply: the discard and its audit entry commit together (no audit when there is no draft).
  await discardDraft(ds, pointId, () => auditChange(event, auth, 'zone_draft_discard', { kind: 'point', id: pointId }))
  return zonesView(ds, pointId)
})

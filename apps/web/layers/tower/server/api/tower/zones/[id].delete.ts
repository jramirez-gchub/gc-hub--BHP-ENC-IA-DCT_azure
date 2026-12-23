import { noQuerySchema } from '#shared/http/query'
import { requirePermission } from '~~/server/utils/authz'
import { zoneIdParamsSchema } from '../../../../shared/tower-config'
import { deleteZone, zonePointId, zonesView } from '../../../utils/tower-config'
import { auditChange, pointInScope, requirePointInScopeNow, userRef } from '../../../utils/tower-data'

/** Removes a zone from the draft (P9-2 "Eliminar zona"). The point keeps the zone until "Publicar". */
export default defineEventHandler(async (event) => {
  const auth = requirePermission(event, 'tower-config:write')
  await getValidatedQuery(event, noQuerySchema.parse)
  const { id } = await getValidatedRouterParams(event, zoneIdParamsSchema.parse)
  const { ds } = await pointInScope(zonePointId(id), auth, event)
  // Persist then apply: the draft and its audit entry commit together.
  // The point scope is checked again in the queue of the point, right before the commit.
  const deleted = await deleteZone(ds, id, userRef(auth), {
    audit: () => auditChange(event, auth, 'zone_draft_save', { kind: 'zone', id }, 'delete'),
    recheck: () => requirePointInScopeNow(ds, auth, zonePointId(id), event, `point:${zonePointId(id)}`),
  })
  if (!deleted) throw createError({ statusCode: 404, statusMessage: 'Not found' })
  return zonesView(ds, zonePointId(id))
})

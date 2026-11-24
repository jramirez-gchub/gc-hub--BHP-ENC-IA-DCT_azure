import { noQuerySchema } from '#shared/http/query'
import { requirePermission } from '~~/server/utils/authz'
import { zoneIdParamsSchema } from '../../../../shared/ola1-config'
import { deleteZone, zonePointId, zonesView } from '../../../utils/ola1-config'
import { auditChange, pointInScope, userRef } from '../../../utils/ola1-data'

/** Removes a zone from the draft (P9-2 "Eliminar zona"). The point keeps the zone until "Publicar". */
export default defineEventHandler(async (event) => {
  const auth = requirePermission(event, 'ola1-config:write')
  await getValidatedQuery(event, noQuerySchema.parse)
  const { id } = await getValidatedRouterParams(event, zoneIdParamsSchema.parse)
  const { ds } = await pointInScope(zonePointId(id), auth, event)
  // Persist then apply: the draft and its audit entry commit together.
  if (!await deleteZone(ds, id, userRef(auth), () => auditChange(event, auth, 'zone_draft_save', { kind: 'zone', id }, 'delete'))) throw createError({ statusCode: 404, statusMessage: 'Not found' })
  return zonesView(ds, zonePointId(id))
})

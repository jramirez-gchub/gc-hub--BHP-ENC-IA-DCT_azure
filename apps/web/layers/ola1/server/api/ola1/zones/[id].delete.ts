import { noQuerySchema } from '#shared/http/query'
import { requirePermission } from '~~/server/utils/authz'
import { zoneIdParamsSchema } from '../../../../shared/ola1-config'
import { deleteZone, zonePointId, zonesView } from '../../../utils/ola1-config'
import { audit, pointInScope, userRef } from '../../../utils/ola1-data'

/** Removes a zone from the draft (P9-2 "Eliminar zona"). The point keeps the zone until "Publicar". */
export default defineEventHandler(async (event) => {
  const auth = requirePermission(event, 'ola1-config:write')
  await getValidatedQuery(event, noQuerySchema.parse)
  const { id } = await getValidatedRouterParams(event, zoneIdParamsSchema.parse)
  const { ds } = await pointInScope(zonePointId(id), auth, event)
  if (!deleteZone(ds, id, userRef(auth))) throw createError({ statusCode: 404, statusMessage: 'Not found' })
  await audit(event, auth, 'zone_draft_save', { kind: 'zone', id }, 'delete')
  return zonesView(ds, zonePointId(id))
})

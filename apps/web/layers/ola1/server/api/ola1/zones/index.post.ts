import { noQuerySchema } from '#shared/http/query'
import { requirePermission } from '~~/server/utils/authz'
import { zoneCreateSchema } from '../../../../shared/ola1-config'
import { createZone, polygonInsidePlan, zonesView } from '../../../utils/ola1-config'
import { audit, pointInScope, userRef } from '../../../utils/ola1-data'

/**
 * New zone in the draft of the point (P9-2 "Dibujar polígono"). The point applies it after "Publicar".
 * A vertex outside the site plan of the point answers 400.
 */
export default defineEventHandler(async (event) => {
  const auth = requirePermission(event, 'ola1-config:write')
  await getValidatedQuery(event, noQuerySchema.parse)
  const body = await readValidatedBody(event, zoneCreateSchema.parse)
  const { ds } = await pointInScope(body.pointId, auth, event)
  if (!polygonInsidePlan(ds, body.pointId, body.polygon)) throw createError({ statusCode: 400, statusMessage: 'Polygon outside the site plan' })
  const zone = createZone(ds, body, userRef(auth))
  if (!zone) throw createError({ statusCode: 409, statusMessage: 'Too many zones' })
  await audit(event, auth, 'zone_draft_save', { kind: 'zone', id: zone.id })
  setResponseStatus(event, 201)
  return zonesView(ds, body.pointId)
})

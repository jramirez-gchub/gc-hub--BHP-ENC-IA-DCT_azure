import { noQuerySchema } from '#shared/http/query'
import { requirePermission } from '~~/server/utils/authz'
import { zoneCreateSchema } from '../../../../shared/tower-config'
import { createZone, polygonInsidePlan, zonesView } from '../../../utils/tower-config'
import { auditChange, pointInScope, requirePointInScopeNow, userRef } from '../../../utils/tower-data'

/**
 * New zone in the draft of the point (P9-2 "Dibujar polígono"). The point applies it after "Publicar".
 * A vertex outside the site plan of the point answers 400.
 */
export default defineEventHandler(async (event) => {
  const auth = requirePermission(event, 'tower-config:write')
  await getValidatedQuery(event, noQuerySchema.parse)
  const body = await readValidatedBody(event, zoneCreateSchema.parse)
  const { ds } = await pointInScope(body.pointId, auth, event)
  if (!polygonInsidePlan(ds, body.pointId, body.polygon)) throw createError({ statusCode: 400, statusMessage: 'Polygon outside the site plan' })
  // Persist then apply: the draft and its audit entry commit together.
  // The point scope is checked again in the queue of the point, right before the commit.
  const zone = await createZone(ds, body, userRef(auth), {
    audit: created => auditChange(event, auth, 'zone_draft_save', { kind: 'zone', id: created.id }),
    recheck: () => requirePointInScopeNow(ds, auth, body.pointId, event, `point:${body.pointId}`),
  })
  if (!zone) throw createError({ statusCode: 409, statusMessage: 'Too many zones' })
  setResponseStatus(event, 201)
  return zonesView(ds, body.pointId)
})

import { noQuerySchema } from '#shared/http/query'
import { requirePermission } from '~~/server/utils/authz'
import { zoneIdParamsSchema, zoneUpdateSchema } from '../../../../shared/tower-config'
import { polygonInsidePlan, saveZone, zonePointId, zonesView } from '../../../utils/tower-config'
import { auditChange, pointInScope, requirePointInScopeNow, userRef } from '../../../utils/tower-data'

/**
 * Saves a zone as a draft (P9-4 "Guardar borrador"). The published version does not change.
 * A vertex outside the site plan of the point answers 400.
 */
export default defineEventHandler(async (event) => {
  const auth = requirePermission(event, 'tower-config:write')
  await getValidatedQuery(event, noQuerySchema.parse)
  const { id } = await getValidatedRouterParams(event, zoneIdParamsSchema.parse)
  const body = await readValidatedBody(event, zoneUpdateSchema.parse)
  const { ds } = await pointInScope(zonePointId(id), auth, event)
  if (!polygonInsidePlan(ds, zonePointId(id), body.polygon)) throw createError({ statusCode: 400, statusMessage: 'Polygon outside the site plan' })
  // Persist then apply: the draft and its audit entry commit together.
  // The point scope is checked again in the queue of the point, right before the commit.
  const saved = await saveZone(ds, id, body, userRef(auth), {
    audit: () => auditChange(event, auth, 'zone_draft_save', { kind: 'zone', id }),
    recheck: () => requirePointInScopeNow(ds, auth, zonePointId(id), event, `point:${zonePointId(id)}`),
  })
  if (!saved) throw createError({ statusCode: 404, statusMessage: 'Not found' })
  return zonesView(ds, zonePointId(id))
})

import { noQuerySchema } from '#shared/http/query'
import { requirePermission } from '~~/server/utils/authz'
import { zoneIdParamsSchema, zoneUpdateSchema } from '../../../../shared/ola1-config'
import { polygonInsidePlan, saveZone, zonePointId, zonesView } from '../../../utils/ola1-config'
import { audit, pointInScope, userRef } from '../../../utils/ola1-data'

/**
 * Saves a zone as a draft (P9-4 "Guardar borrador"). The published version does not change.
 * A vertex outside the site plan of the point answers 400.
 */
export default defineEventHandler(async (event) => {
  const auth = requirePermission(event, 'ola1-config:write')
  await getValidatedQuery(event, noQuerySchema.parse)
  const { id } = await getValidatedRouterParams(event, zoneIdParamsSchema.parse)
  const body = await readValidatedBody(event, zoneUpdateSchema.parse)
  const { ds } = await pointInScope(zonePointId(id), auth, event)
  if (!polygonInsidePlan(ds, zonePointId(id), body.polygon)) throw createError({ statusCode: 400, statusMessage: 'Polygon outside the site plan' })
  if (!saveZone(ds, id, body, userRef(auth))) throw createError({ statusCode: 404, statusMessage: 'Not found' })
  await audit(event, auth, 'zone_draft_save', { kind: 'zone', id })
  return zonesView(ds, zonePointId(id))
})

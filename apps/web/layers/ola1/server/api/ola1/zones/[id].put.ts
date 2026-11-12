import { requirePermission } from '~~/server/utils/authz'
import { zoneIdParamsSchema, zoneUpdateSchema } from '../../../../shared/ola1-config'
import { saveZone, zonePointId, zonesView } from '../../../utils/ola1-config'
import { audit, pointInScope } from '../../../utils/ola1-mock'

/** Saves a zone as a draft (P9-4 "Guardar borrador"). The published version does not change. */
export default defineEventHandler(async (event) => {
  const auth = requirePermission(event, 'ola1-config:write')
  const { id } = await getValidatedRouterParams(event, zoneIdParamsSchema.parse)
  const body = await readValidatedBody(event, zoneUpdateSchema.parse)
  const { ds } = await pointInScope(zonePointId(id), auth)
  if (!saveZone(ds, id, body)) throw createError({ statusCode: 404, statusMessage: 'Not found' })
  audit(event, auth, 'zone_draft_save', { kind: 'zone', id })
  return zonesView(ds, zonePointId(id))
})

import { requirePermission } from '~~/server/utils/authz'
import { zoneCreateSchema } from '../../../../shared/ola1-config'
import { createZone, zonesView } from '../../../utils/ola1-config'
import { audit, pointInScope } from '../../../utils/ola1-mock'

/** New zone in the draft of the point (P9-2 "Dibujar polígono"). The point applies it after "Publicar". */
export default defineEventHandler(async (event) => {
  const auth = requirePermission(event, 'ola1-config:write')
  const body = await readValidatedBody(event, zoneCreateSchema.parse)
  const { ds } = await pointInScope(body.pointId, auth)
  const zone = createZone(ds, body)
  if (!zone) throw createError({ statusCode: 409, statusMessage: 'Too many zones' })
  audit(event, auth, 'zone_draft_save', { kind: 'zone', id: zone.id })
  setResponseStatus(event, 201)
  return zonesView(ds, body.pointId)
})

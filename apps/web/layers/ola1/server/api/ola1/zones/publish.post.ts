import { requirePermission } from '~~/server/utils/authz'
import { zonePublishSchema } from '../../../../shared/ola1-config'
import { publishZones, zonesView } from '../../../utils/ola1-config'
import { audit, pointInScope } from '../../../utils/ola1-mock'

/**
 * Publishes the draft as a new version and sends it to the edge (P9-4). The reason is mandatory.
 * If the point has no link, the version stays "pending_delivery". Without changes: 409.
 */
export default defineEventHandler(async (event) => {
  const auth = requirePermission(event, 'ola1-config:write')
  const { pointId, reason } = await readValidatedBody(event, zonePublishSchema.parse)
  const { ds } = await pointInScope(pointId, auth)
  const version = publishZones(ds, auth, pointId, reason)
  if (!version) throw createError({ statusCode: 409, statusMessage: 'No changes to publish' })
  audit(event, auth, 'zone_publish', { kind: 'zone_version', id: `${pointId}:v${version.version}` }, reason)
  return zonesView(ds, pointId)
})

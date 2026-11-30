import { noQuerySchema } from '#shared/http/query'
import { requirePermission } from '~~/server/utils/authz'
import { zonePublishSchema } from '../../../../shared/tower-config'
import { publishZones, zonesView } from '../../../utils/tower-config'
import { auditChange, pointInScope, requirePointInScopeNow } from '../../../utils/tower-data'
import { isEdgePoint } from '../../../edge/cloud'
import { deliverZones } from '../../../edge/zones'

/**
 * Publishes the draft as a new version and sends it to the edge (P9-4). The reason is mandatory.
 * If the point has no link, the version stays "pending_delivery". Without changes: 409.
 * Sim mode: the version stays "pending_delivery" until the edge acks it on cfg/ack.
 */
export default defineEventHandler(async (event) => {
  const auth = requirePermission(event, 'tower-config:write')
  await getValidatedQuery(event, noQuerySchema.parse)
  const { pointId, reason } = await readValidatedBody(event, zonePublishSchema.parse)
  const { ds } = await pointInScope(pointId, auth, event)
  // Persist then apply: the publication and its audit entry commit together.
  // The point scope is checked again in the queue of the point, right before the commit.
  const version = await publishZones(ds, auth, pointId, reason, {
    audit: published => auditChange(event, auth, 'zone_publish', { kind: 'zone_version', id: `${pointId}:v${published.version}` }, reason),
    recheck: () => requirePointInScopeNow(ds, auth, pointId, event, `point:${pointId}`),
  })
  if (!version) throw createError({ statusCode: 409, statusMessage: 'No changes to publish' })
  // Sim mode: the retained cfg/zones goes to the edge. The cfg/ack moves the version to "delivered".
  if (isEdgePoint(pointId)) await deliverZones(ds, pointId)
  return zonesView(ds, pointId)
})

import { requirePermission } from '~~/server/utils/authz'
import { spatialQuerySchema } from '../../../shared/tower-spatial'
import { pointInScope, pointScope } from '../../utils/tower-data'
import { spatial } from '../../utils/tower-spatial'

/** Plan of one point with zones, camera coverage, events and heat map (P3). From the inventory and the findings. */
export default defineEventHandler(async (event) => {
  const auth = requirePermission(event, 'tower:read')
  const query = await getValidatedQuery(event, spatialQuerySchema.parse)
  const { ds, inventory } = await pointInScope(query.pointId, auth, event)
  return spatial(ds, inventory, query, pointScope(ds, auth))
})

import { requirePermission } from '~~/server/utils/authz'
import { spatialQuerySchema } from '../../../shared/ola1-spatial'
import { pointInScope, pointScope } from '../../utils/ola1-data'
import { spatial } from '../../utils/ola1-spatial'

/** Plan of one point with zones, camera coverage, events and heat map (P3). From the inventory and the findings. */
export default defineEventHandler(async (event) => {
  const auth = requirePermission(event, 'ola1:read')
  const query = await getValidatedQuery(event, spatialQuerySchema.parse)
  const { ds, inventory } = await pointInScope(query.pointId, auth, event)
  return spatial(ds, inventory, query, pointScope(ds, auth))
})

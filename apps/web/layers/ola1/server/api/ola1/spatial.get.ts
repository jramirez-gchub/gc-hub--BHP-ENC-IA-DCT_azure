import { requirePermission } from '~~/server/utils/authz'
import { spatialQuerySchema } from '../../../shared/ola1-spatial'
import { pointInScope, pointScope } from '../../utils/ola1-mock'
import { spatial } from '../../utils/ola1-spatial'

/** Plan of one point with zones, coverage, equipment, events and heat map (P3). */
export default defineEventHandler(async (event) => {
  const auth = requirePermission(event, 'ola1:read')
  const query = await getValidatedQuery(event, spatialQuerySchema.parse)
  const { ds } = await pointInScope(query.pointId, auth)
  const base = ds.api.spatial.get(query.pointId)
  if (!base) throw createError({ statusCode: 404, statusMessage: 'Not found' })
  return spatial(ds, base, query, pointScope(ds, auth))
})

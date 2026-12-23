import { requirePermission } from '~~/server/utils/authz'
import type { ZoneVersionsResponse } from '../../../../shared/tower-config'
import { zonesQuerySchema } from '../../../../shared/tower-config'
import { zoneVersions } from '../../../utils/tower-config'
import { envelope, pointInScope } from '../../../utils/tower-data'

/** Version history of the zones of one point, newest first (P9-4). */
export default defineEventHandler(async (event): Promise<ZoneVersionsResponse> => {
  const auth = requirePermission(event, 'tower:read')
  const { pointId } = await getValidatedQuery(event, zonesQuerySchema.parse)
  const { ds } = await pointInScope(pointId, auth, event)
  return { ...envelope(ds), pointId, items: zoneVersions(ds, pointId, auth.permissions.includes('tower-config:write')) }
})

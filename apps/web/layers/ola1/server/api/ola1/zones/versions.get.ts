import { requirePermission } from '~~/server/utils/authz'
import type { ZoneVersionsResponse } from '../../../../shared/ola1-config'
import { zonesQuerySchema } from '../../../../shared/ola1-config'
import { zoneVersions } from '../../../utils/ola1-config'
import { envelope, pointInScope } from '../../../utils/ola1-data'

/** Version history of the zones of one point, newest first (P9-4). */
export default defineEventHandler(async (event): Promise<ZoneVersionsResponse> => {
  const auth = requirePermission(event, 'ola1:read')
  const { pointId } = await getValidatedQuery(event, zonesQuerySchema.parse)
  const { ds } = await pointInScope(pointId, auth, event)
  return { ...envelope(ds), pointId, items: zoneVersions(ds, pointId, auth.permissions.includes('ola1-config:write')) }
})

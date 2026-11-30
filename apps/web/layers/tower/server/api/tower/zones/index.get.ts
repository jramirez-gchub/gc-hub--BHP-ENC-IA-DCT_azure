import { requirePermission } from '~~/server/utils/authz'
import { zonesQuerySchema } from '../../../../shared/tower-config'
import { zonesView } from '../../../utils/tower-config'
import { pointInScope } from '../../../utils/tower-data'

/** Zones of one point: the draft if it exists, plus the published version as reference (P9-2 to P9-4). */
export default defineEventHandler(async (event) => {
  const auth = requirePermission(event, 'tower:read')
  const { pointId } = await getValidatedQuery(event, zonesQuerySchema.parse)
  const { ds } = await pointInScope(pointId, auth, event)
  return zonesView(ds, pointId, auth.permissions.includes('tower-config:write'))
})

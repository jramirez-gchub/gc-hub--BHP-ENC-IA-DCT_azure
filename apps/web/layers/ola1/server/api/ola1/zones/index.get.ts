import { requirePermission } from '~~/server/utils/authz'
import { zonesQuerySchema } from '../../../../shared/ola1-config'
import { zonesView } from '../../../utils/ola1-config'
import { pointInScope } from '../../../utils/ola1-data'

/** Zones of one point: the draft if it exists, plus the published version as reference (P9-2 to P9-4). */
export default defineEventHandler(async (event) => {
  const auth = requirePermission(event, 'ola1:read')
  const { pointId } = await getValidatedQuery(event, zonesQuerySchema.parse)
  const { ds } = await pointInScope(pointId, auth, event)
  return zonesView(ds, pointId, auth.permissions.includes('ola1-config:write'))
})

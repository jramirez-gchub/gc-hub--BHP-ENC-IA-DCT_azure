import { requirePermission } from '~~/server/utils/authz'
import { zoneRestoreSchema } from '../../../../shared/ola1-config'
import { restoreVersion, zonesView } from '../../../utils/ola1-config'
import { audit, pointInScope } from '../../../utils/ola1-mock'

/**
 * Copies an old version to the draft (P9-4 "Ver historial"). The point changes only after "Publicar".
 * A version without stored zones cannot be restored: 409.
 */
export default defineEventHandler(async (event) => {
  const auth = requirePermission(event, 'ola1-config:write')
  const { pointId, version } = await readValidatedBody(event, zoneRestoreSchema.parse)
  const { ds } = await pointInScope(pointId, auth)
  if (!restoreVersion(ds, pointId, version)) throw createError({ statusCode: 409, statusMessage: 'Version cannot be restored' })
  audit(event, auth, 'zone_restore', { kind: 'zone_version', id: `${pointId}:v${version}` })
  return zonesView(ds, pointId)
})

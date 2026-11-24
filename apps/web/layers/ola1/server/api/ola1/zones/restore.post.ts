import { noQuerySchema } from '#shared/http/query'
import { requirePermission } from '~~/server/utils/authz'
import { zoneRestoreSchema } from '../../../../shared/ola1-config'
import { restoreVersion, zonesView } from '../../../utils/ola1-config'
import { audit, pointInScope, userRef } from '../../../utils/ola1-data'

/**
 * Copies an old version to the draft (P9-4 "Ver historial"). The point changes only after "Publicar".
 * A version without stored zones, and the published version, cannot be restored: 409 (the history marks both
 * `restorable: false`).
 */
export default defineEventHandler(async (event) => {
  const auth = requirePermission(event, 'ola1-config:write')
  await getValidatedQuery(event, noQuerySchema.parse)
  const { pointId, version } = await readValidatedBody(event, zoneRestoreSchema.parse)
  const { ds } = await pointInScope(pointId, auth, event)
  if (!restoreVersion(ds, pointId, version, userRef(auth))) throw createError({ statusCode: 409, statusMessage: 'Version cannot be restored' })
  await audit(event, auth, 'zone_restore', { kind: 'zone_version', id: `${pointId}:v${version}` })
  return zonesView(ds, pointId)
})

import { noQuerySchema } from '#shared/http/query'
import { requirePermission } from '~~/server/utils/authz'
import { zoneRestoreSchema } from '../../../../shared/ola1-config'
import { restoreVersion, zonesView } from '../../../utils/ola1-config'
import { auditChange, pointInScope, requirePointInScopeNow, userRef } from '../../../utils/ola1-data'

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
  // Persist then apply: the draft and its audit entry commit together.
  // The point scope is checked again in the queue of the point, right before the commit.
  const restored = await restoreVersion(ds, pointId, version, userRef(auth), {
    audit: () => auditChange(event, auth, 'zone_restore', { kind: 'zone_version', id: `${pointId}:v${version}` }),
    recheck: () => requirePointInScopeNow(ds, auth, pointId, event, `point:${pointId}`),
  })
  if (!restored) throw createError({ statusCode: 409, statusMessage: 'Version cannot be restored' })
  return zonesView(ds, pointId)
})

import { noQuerySchema } from '#shared/http/query'
import { requirePermission } from '~~/server/utils/authz'
import { usersView } from '../../../utils/tower-config'
import { towerData, requireFullScope } from '../../../utils/tower-data'

/** Users with their IdP roles and their point scope (P9-1 "Usuarios y roles"). */
export default defineEventHandler(async (event) => {
  const auth = requirePermission(event, 'tower-users:admin')
  await getValidatedQuery(event, noQuerySchema.parse)
  const ds = await towerData()
  requireFullScope(ds, auth, event)
  return usersView(ds, auth)
})

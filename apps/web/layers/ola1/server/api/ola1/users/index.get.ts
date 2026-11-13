import { noQuerySchema } from '#shared/http/query'
import { requirePermission } from '~~/server/utils/authz'
import { usersView } from '../../../utils/ola1-config'
import { ola1Data, requireFullScope } from '../../../utils/ola1-data'

/** Users with their IdP roles and their point scope (P9-1 "Usuarios y roles"). */
export default defineEventHandler(async (event) => {
  const auth = requirePermission(event, 'ola1-users:admin')
  await getValidatedQuery(event, noQuerySchema.parse)
  const ds = await ola1Data()
  requireFullScope(ds, auth, event)
  return usersView(ds, auth)
})

import { requirePermission } from '~~/server/utils/authz'
import { usersView } from '../../../utils/ola1-config'
import { ola1Dataset, requireFullScope } from '../../../utils/ola1-mock'

/** Users with their IdP roles and their point scope (P9-1 "Usuarios y roles"). */
export default defineEventHandler(async (event) => {
  const auth = requirePermission(event, 'ola1-users:admin')
  const ds = await ola1Dataset()
  requireFullScope(ds, auth)
  return usersView(ds)
})

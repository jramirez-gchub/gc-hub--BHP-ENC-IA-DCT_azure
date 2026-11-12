import { requirePermission } from '~~/server/utils/authz'
import { modelsView } from '../../utils/ola1-config'
import { ola1Dataset, pointScope } from '../../utils/ola1-mock'

/** Model and rule versions, and the active version of each point (P9-1 "Modelos y versiones"). */
export default defineEventHandler(async (event) => {
  const auth = requirePermission(event, 'ola1:read')
  const ds = await ola1Dataset()
  return modelsView(ds, pointScope(ds, auth))
})

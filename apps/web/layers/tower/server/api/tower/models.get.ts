import { noQuerySchema } from '#shared/http/query'
import { requirePermission } from '~~/server/utils/authz'
import { modelsView } from '../../utils/tower-config'
import { towerData, pointScope } from '../../utils/tower-data'

/** Model and rule versions, and the active version of each point (P9-1 "Modelos y versiones"). */
export default defineEventHandler(async (event) => {
  const auth = requirePermission(event, 'tower:read')
  await getValidatedQuery(event, noQuerySchema.parse)
  const ds = await towerData()
  return modelsView(ds, pointScope(ds, auth))
})

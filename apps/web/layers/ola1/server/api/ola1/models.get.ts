import { noQuerySchema } from '#shared/http/query'
import { requirePermission } from '~~/server/utils/authz'
import { modelsView } from '../../utils/ola1-config'
import { ola1Data, pointScope } from '../../utils/ola1-data'

/** Model and rule versions, and the active version of each point (P9-1 "Modelos y versiones"). */
export default defineEventHandler(async (event) => {
  const auth = requirePermission(event, 'ola1:read')
  await getValidatedQuery(event, noQuerySchema.parse)
  const ds = await ola1Data()
  return modelsView(ds, pointScope(ds, auth))
})

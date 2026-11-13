import { requirePermission } from '~~/server/utils/authz'
import { pointsQuerySchema } from '../../../../shared/ola1'
import { ola1Data, pointScope } from '../../../utils/ola1-data'
import { pointsList } from '../../../utils/ola1-views'

export default defineEventHandler(async (event) => {
  const auth = requirePermission(event, 'ola1:read')
  await getValidatedQuery(event, pointsQuerySchema.parse)
  const ds = await ola1Data()
  return pointsList(ds, pointScope(ds, auth))
})

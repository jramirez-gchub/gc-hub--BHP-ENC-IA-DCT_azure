import { requirePermission } from '~~/server/utils/authz'
import { pointsQuerySchema } from '../../../../shared/ola1'
import { ola1Dataset, pointScope } from '../../../utils/ola1-mock'
import { pointsList } from '../../../utils/ola1-views'

export default defineEventHandler(async (event) => {
  const auth = requirePermission(event, 'ola1:read')
  await getValidatedQuery(event, pointsQuerySchema.parse)
  const ds = await ola1Dataset()
  return pointsList(ds, pointScope(ds, auth))
})

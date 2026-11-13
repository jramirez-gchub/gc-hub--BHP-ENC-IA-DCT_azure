import { requirePermission } from '~~/server/utils/authz'
import { summaryQuerySchema } from '../../../shared/ola1'
import { ola1Data, pointScope } from '../../utils/ola1-data'
import { summary } from '../../utils/ola1-views'

export default defineEventHandler(async (event) => {
  const auth = requirePermission(event, 'ola1:read')
  const query = await getValidatedQuery(event, summaryQuerySchema.parse)
  const ds = await ola1Data()
  return summary(ds, query, pointScope(ds, auth))
})

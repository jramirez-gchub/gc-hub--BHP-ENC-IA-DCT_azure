import { requirePermission } from '~~/server/utils/authz'
import { complianceQuerySchema } from '../../../../../shared/ola1-compliance'
import { compliance } from '../../../../utils/ola1-compliance'
import { ola1Dataset, pointScope } from '../../../../utils/ola1-mock'

/** PPE compliance and behaviour analytics by zone, shift, hour and condition (P6). Never by person. */
export default defineEventHandler(async (event) => {
  const auth = requirePermission(event, 'ola1:read')
  const query = await getValidatedQuery(event, complianceQuerySchema.parse)
  const ds = await ola1Dataset()
  return compliance(ds, query, pointScope(ds, auth))
})

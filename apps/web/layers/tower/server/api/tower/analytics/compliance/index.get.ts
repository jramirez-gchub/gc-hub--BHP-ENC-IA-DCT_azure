import { requirePermission } from '~~/server/utils/authz'
import { complianceQuerySchema } from '../../../../../shared/tower-compliance'
import { compliance } from '../../../../utils/tower-compliance'
import { towerData, pointScope } from '../../../../utils/tower-data'

/** PPE compliance and behaviour analytics by zone, shift, hour and condition (P6). Never by person. */
export default defineEventHandler(async (event) => {
  const auth = requirePermission(event, 'tower:read')
  const query = await getValidatedQuery(event, complianceQuerySchema.parse)
  const ds = await towerData()
  return compliance(ds, query, pointScope(ds, auth))
})

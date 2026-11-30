import { noQuerySchema } from '#shared/http/query'
import { requirePermission } from '~~/server/utils/authz'
import type { ReleasesResponse } from '../../../../shared/ola1-releases'
import { edgeConfig } from '../../../edge/config'
import { readReleaseCatalog } from '../../../edge/release-catalog'
import { ola1Data, pointScope } from '../../../utils/ola1-data'
import { releasesView } from '../../../utils/ola1-releases'

/**
 * Versions of the edge of every point of the scope (P9 "Versiones del borde", ADR 0028): the versions that run now,
 * the desired release and its progress, and the versions of the release catalog. Points outside the scope never appear.
 */
export default defineEventHandler(async (event): Promise<ReleasesResponse> => {
  const auth = requirePermission(event, 'ola1:read')
  await getValidatedQuery(event, noQuerySchema.parse)
  const ds = await ola1Data()
  return releasesView(ds, pointScope(ds, auth), await readReleaseCatalog(edgeConfig().releaseDir))
})

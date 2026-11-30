import { noQuerySchema } from '#shared/http/query'
import { requirePermission } from '~~/server/utils/authz'
import type { ReleasesResponse } from '../../../../shared/tower-releases'
import { releasePublishSchema } from '../../../../shared/tower-releases'
import { edgeCloud } from '../../../edge/cloud'
import { edgeConfig, edgeModeActive } from '../../../edge/config'
import { readReleaseCatalog } from '../../../edge/release-catalog'
import { deliverRelease } from '../../../edge/releases'
import { auditChange, pointInScope, pointScope, requirePointInScopeNow } from '../../../utils/tower-data'
import { publishRelease, releasesView } from '../../../utils/tower-releases'

/**
 * Publishes a release of the edge (ADR 0028): the software and model versions of the catalog for one or more points.
 * Every point gets its own release, with the next sequence of the point, and its own audit entry in the same commit.
 * Every check runs before the first write: a point outside the scope (or not activated) answers 404, a version that
 * the catalog does not have 400, and no catalog (or, in sim mode, no release signing key) 503.
 * Sim mode: the retained, signed `cfg/release` goes to the broker for each point (an edge without link gets it when it
 * connects). The release stays "pending_delivery" until the edge reports it on `evt/update`.
 */
export default defineEventHandler(async (event): Promise<ReleasesResponse> => {
  const auth = requirePermission(event, 'tower-config:write')
  await getValidatedQuery(event, noQuerySchema.parse)
  const body = await readValidatedBody(event, releasePublishSchema.parse)
  const [first, ...others] = body.pointIds
  const { ds } = await pointInScope(first!, auth, event)
  for (const pointId of others) await pointInScope(pointId, auth, event)
  const catalog = await readReleaseCatalog(edgeConfig().releaseDir)
  if (!catalog) throw createError({ statusCode: 503, statusMessage: 'Release catalog not available' })
  // A release that a live edge could never verify is not stored.
  if (edgeModeActive() && !edgeCloud()?.signRelease) throw createError({ statusCode: 503, statusMessage: 'Release signing not available' })
  const software = catalog.software.find(e => e.version === body.softwareVersion)
  const model = catalog.models.find(e => e.version === body.modelVersion)
  if (!software || !model) throw createError({ statusCode: 400, statusMessage: 'Unknown version' })
  for (const pointId of body.pointIds) {
    // Persist then apply: the release and its audit entry commit together, in the queue of the point. The point scope
    // is checked again right before the commit.
    const release = await publishRelease(auth, { pointId, software, model, minBatteryPct: body.minBatteryPct, reason: body.reason }, {
      audit: published => auditChange(event, auth, 'release_publish', { kind: 'edge_release', id: `${pointId}:r${published.sequence}` }, body.reason),
      recheck: () => requirePointInScopeNow(ds, auth, pointId, event, `point:${pointId}`),
    })
    // Sim mode: the retained, signed cfg/release goes to the broker. The evt/update of the edge moves the release forward.
    if (edgeCloud()) await deliverRelease(ds, release.pointId)
  }
  return releasesView(ds, pointScope(ds, auth), catalog)
})

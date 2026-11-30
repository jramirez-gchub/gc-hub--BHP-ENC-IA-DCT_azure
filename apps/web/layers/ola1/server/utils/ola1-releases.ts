// P9 · Versiones del borde (edge update, ADR 0028). A release is the desired software and model version of one point.
// It is user state: SQL Server keeps every release, the memory keeps the newest `MAX_RELEASES_PER_POINT` per point, and
// the startup loads them again (ADR 0025). The edge reports the progress on `evt/update` (edge/releases.ts).
import type { AuthContext } from '~~/server/utils/authz'
import type { PointScope } from '../../shared/ola1-compute'
import { inScope } from '../../shared/ola1-compute'
import type { CatalogVersion, EdgeRelease, ReleasesResponse } from '../../shared/ola1-releases'
import { MAX_RELEASE_HISTORY_VIEW } from '../../shared/ola1-releases'
import type { ReleaseCatalog } from '../edge/release-catalog'
import type { Ola1Store } from '../store/store'
import { ola1Now } from '../store/store'
import type { ActionUser } from './ola1-data'
import { commitNumbered, envelope, mutableCopy, ola1State, runAction, storedSequenceFloor, userRef } from './ola1-data'
import { pointOnline } from './ola1-views'

/** Releases of a point, newest first (a copy). */
export function pointReleases(pointId: string): EdgeRelease[] {
  return mutableCopy<EdgeRelease[]>(ola1State().releases.get(pointId) ?? [])
}

/** The newest release of a point (its desired version), or null. */
export function latestRelease(pointId: string): EdgeRelease | null {
  return pointReleases(pointId)[0] ?? null
}

const catalogVersions = (entries: ReleaseCatalog['software']): CatalogVersion[] => entries.map(e => ({ version: e.version, bytes: e.artifact.bytes }))

/** The view of P9 "Versiones del borde": the activated points of the scope, their versions and their releases. */
export function releasesView(ds: Ola1Store, scope: PointScope, catalog: ReleaseCatalog | null): ReleasesResponse {
  return {
    ...envelope(ds),
    catalog: catalog ? { software: catalogVersions(catalog.software), models: catalogVersions(catalog.models) } : null,
    items: ds.points.filter(p => ds.isActivated(p.id) && inScope(scope, p.id)).map((p) => {
      const inventory = ds.inventory.get(p.id)!.data
      const state = ds.presence.get(p.id)?.state
      const [latest, ...older] = pointReleases(p.id)
      return {
        pointId: p.id,
        name: p.name,
        online: pointOnline(ds, p.id),
        softwareVersion: state?.softwareVersion ?? inventory.softwareVersion,
        modelVersion: state?.modelVersion ?? inventory.modelVersion,
        latest: latest ?? null,
        history: older.slice(0, MAX_RELEASE_HISTORY_VIEW),
      }
    }),
  }
}

export interface ReleaseRequest {
  pointId: string
  software: ReleaseCatalog['software'][number]
  model: ReleaseCatalog['models'][number]
  minBatteryPct: number
  reason: string
}

/**
 * Publishes a release of one point in its queue (key `releases:<pointId>`): the scope check of now (`user.recheck`),
 * the next sequence of the point, then one commit with the release and its audit entry. The sequence is one more than
 * the newest release in memory and the stored one after a failed commit (`storedSequenceFloor`), like the zone versions.
 */
export function publishRelease(auth: AuthContext, request: ReleaseRequest, user: ActionUser<EdgeRelease>): Promise<EdgeRelease> {
  const { pointId } = request
  return runAction(`releases:${pointId}`, async (commit) => {
    await user.recheck()
    const sequence = { kind: 'release', pointId } as const
    const next = Math.max(latestRelease(pointId)?.sequence ?? 0, await storedSequenceFloor(sequence)) + 1
    const now = new Date(ola1Now()).toISOString()
    const release: EdgeRelease = {
      releaseId: crypto.randomUUID(),
      pointId,
      sequence: next,
      softwareVersion: request.software.version,
      modelVersion: request.model.version,
      artifacts: { software: { ...request.software.artifact }, model: { ...request.model.artifact } },
      minBatteryPct: request.minBatteryPct,
      publishedAt: now,
      by: userRef(auth),
      reason: request.reason,
      status: 'pending_delivery',
      phase: null,
      progressPct: null,
      errorCode: null,
      updatedAt: now,
    }
    await commitNumbered(sequence, commit, [{ kind: 'release.published', release }, user.audit(release)])
    return release
  })
}

/** A release by id, of any point (a copy), or null. The releases of the memory only (the newest of each point). */
export function findRelease(releaseId: string): EdgeRelease | null {
  for (const list of ola1State().releases.values()) {
    const found = list.find(r => r.releaseId === releaseId)
    if (found) return mutableCopy<EdgeRelease>(found)
  }
  return null
}

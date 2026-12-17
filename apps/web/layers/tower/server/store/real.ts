// Which points a real device feeds (not the simulator). The decision is server side and explicit: the configured list
// `NUXT_TOWER_REAL_POINT_IDS` (default `P-11`). It does not read anything a device sends, so a simulated edge cannot
// claim to be real, and P-01..P-04 stay simulated although they also receive live messages (`presence.live`).
import type { TowerStore } from './store'
import { sourceConfig } from './config'

export function isRealPoint(pointId: string): boolean {
  return sourceConfig().realPointIds.includes(pointId)
}

/** Real points that exist (are activated) in the store: the UI dims the simulated data only next to real data. */
export function realPointIdsOf(ds: TowerStore): string[] {
  return sourceConfig().realPointIds.filter(id => ds.isActivated(id))
}

/**
 * True when a real point is activated and no other point exists (ADR 0038). Points that are not activated count too: the
 * activation comes from the inventory that the device sends, so a simulated point cannot leave this check.
 */
export function onlyRealPoints(ds: TowerStore): boolean {
  return realPointIdsOf(ds).length > 0 && ds.points.every(p => isRealPoint(p.id))
}

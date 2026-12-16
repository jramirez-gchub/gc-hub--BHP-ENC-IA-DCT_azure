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

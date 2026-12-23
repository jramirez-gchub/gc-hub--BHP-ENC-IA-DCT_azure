// Replacement of the whole durable user state by a load from the database (ADR 0025 sections 3.4 and 9). This folder
// is not scanned by Nitro: no request handler gets these functions as an auto-import (utils/tower-data.ts is, so the
// functions are not there). Callers: the load (`swapLoadedTower`, sql/load.ts) and the tests.
//
// The state itself stays in utils/tower-data.ts, its only owner (tests/seam.spec.ts, rule A): that file binds the one
// function that replaces it (`bindDurableStateReplacer`) when it loads, and nothing can bind another one.
import type { TowerDurableState } from '../utils/tower-data'

/** Durable fields with no user data: what a new process has before any change. */
export function emptyDurableState(): TowerDurableState {
  return {
    reviews: new Map(),
    extraTrace: new Map(),
    preserved: new Set(),
    incidents: [],
    audit: [],
    reports: [],
    schedules: null,
    scheduleVersions: [],
    zones: null,
    rules: null,
    scopes: new Map(),
    exportSequence: null,
    incidentSequence: 0,
    releases: new Map(),
  }
}

type Replacer = (next: TowerDurableState) => void
let replacer: Replacer | null = null

/** Called once, by utils/tower-data.ts when it loads. A second call throws: the replacer cannot be swapped. */
export function bindDurableStateReplacer(fn: Replacer): void {
  if (replacer) throw new Error('the durable state replacer is already bound')
  replacer = fn
}

/**
 * Replaces every durable field of the user state with the ones of a load from the database (startup, or the reload
 * after a failure of the database). The ephemeral fields (locks, live sessions, streams, download budget) stay. Besides
 * `applyStateChange()`, this is the only writer of the durable fields. Call it together with the swap of the store
 * (`swapLoadedTower`), never alone: the state overlays the records of the store.
 */
export function replaceDurableState(next: TowerDurableState): void {
  if (!replacer) throw new Error('the durable state replacer is not bound')
  replacer(next)
}

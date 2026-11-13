// Test helper: clears the in-memory state of the mock mode between cases.
// It is in the tests folder on purpose: Nitro auto-imports every export of `server/utils`, and no handler
// may get a function that deletes the audit log.
import { resetEvidenceUsage } from '../edge/evidence'
import { clearLiveMedia, emptyStats, liveStore } from '../edge/live'
import { clearSnapshotExpectations } from '../edge/snapshots'
import { clearVideoSessions } from '../edge/video'
import type { Ola1Dataset } from '../utils/ola1-mock'
import { ola1State } from '../utils/ola1-mock'

export function resetOla1State(): void {
  const state = ola1State()
  for (const closers of state.streamClosers.values()) {
    for (const close of closers) close()
  }
  state.reviews.clear()
  state.extraTrace.clear()
  state.preserved.clear()
  state.ptzLocks.clear()
  state.liveSessions.clear()
  state.incidents = []
  state.audit = []
  state.listeners.clear()
  state.streams.clear()
  state.streamClosers.clear()
  state.reports = []
  state.schedules = null
  state.zones = null
  state.rules = null
  state.liveDataAsOf = null
}

/** Sim mode: removes the live findings from the dataset and clears the live store. */
export function resetOla1Live(ds: Ola1Dataset): void {
  const store = liveStore()
  if (store.findings.size) {
    ds.findings.splice(0, ds.findings.length, ...ds.findings.filter(f => !store.findings.has(f.id)))
    for (const id of store.findings.keys()) ds.findingsById.delete(id)
  }
  store.findings.clear()
  store.points.clear()
  store.pendingManifests.clear()
  store.nextCode = null
  Object.assign(store.stats, emptyStats())
  clearLiveMedia()
  clearVideoSessions()
  clearSnapshotExpectations()
  resetEvidenceUsage()
}

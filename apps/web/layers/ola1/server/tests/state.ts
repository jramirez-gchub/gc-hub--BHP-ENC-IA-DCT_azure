// Test helper: clears the in-memory state of the mock mode between cases.
// It is in the tests folder on purpose: Nitro auto-imports every export of `server/utils`, and no handler
// may get a function that deletes the audit log.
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
}

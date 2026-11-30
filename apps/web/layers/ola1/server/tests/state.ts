// Test helpers: a fresh store with the frozen seed, and a clean user state, between cases.
// It is in the tests folder on purpose: Nitro auto-imports every export of `server/utils`, and no handler
// may get a function that deletes the audit log or replaces the store.
import { resetEvidenceUsage } from '../edge/evidence'
import { resetEvidenceFetches } from '../edge/evidence-fetch'
import { resetIngestMemory } from '../edge/live'
import { clearSnapshotExpectations } from '../edge/snapshots'
import { clearVideoSessions } from '../edge/video'
import { ingestIdle } from '../persistence/journal'
import { setOla1Persistence } from '../persistence/port'
import { ensureSeedLoader } from '../store/loader'
import type { SeedBundle } from '../store/seed'
import { applySeedBundle, readSeedBundle, readSeedManifest } from '../store/seed'
import { Ola1Store, replaceOla1Store, setOla1Clock } from '../store/store'
import type { Ola1State } from '../utils/ola1-data'
import { ola1State } from '../utils/ola1-data'
import { SEED_DIR, SEED_NOW } from './seed-data'

let bundle: Promise<SeedBundle> | undefined

/**
 * Tests only: the user state with its mutable type. `ola1State()` gives a read-only view of the durable fields on
 * purpose (only `applyStateChange()` writes them); a test sets up or clears them through this function.
 */
export function writableOla1State(): Ola1State {
  return ola1State() as Ola1State
}

/** The validated records of `fixtures/seed`, read once per test file. */
export function frozenBundle(): Promise<SeedBundle> {
  bundle ??= readSeedManifest(SEED_DIR).then((m) => {
    if (!m.ok) throw new Error(`The frozen seed is not ready: ${m.reason}`)
    return readSeedBundle(SEED_DIR, m.manifest)
  })
  return bundle
}

/**
 * A new store with the frozen seed. `clock`: a fixed time (default: the `now` of the bundle), or `null` for the real
 * clock (the live ingestion tests). It waits first for the seed loader of the process, so the loader never writes into
 * the new store.
 */
export async function resetOla1Store(clock: number | null = SEED_NOW): Promise<Ola1Store> {
  await ensureSeedLoader()?.loaded
  // Steps of the ingest chain of the last test (a timer, an upload) finish in the old store first.
  await ingestIdle()
  setOla1Clock(clock === null ? null : () => clock)
  const store = new Ola1Store()
  // The journal of the seed is dropped (the default sink of `applySeedBundle`): the new store starts with none.
  await applySeedBundle(store, await frozenBundle())
  store.drainChanges()
  replaceOla1Store(store)
  resetIngestMemory()
  resetEvidenceFetches()
  clearVideoSessions()
  clearSnapshotExpectations()
  resetEvidenceUsage()
  return store
}

/**
 * Clears the user state (decisions, audit, locks, sessions, zones, rules, schedules, scopes, export sequence, download
 * budget, incident numbers) and goes back to the null persistence.
 */
export function resetOla1State(): void {
  setOla1Persistence(null)
  const state = writableOla1State()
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
  state.scheduleVersions = []
  state.zones = null
  state.releases.clear()
  state.rules = null
  state.scopes.clear()
  state.exportSequence = null
  state.reportDownloads.clear()
  state.incidentSequence = 0
}

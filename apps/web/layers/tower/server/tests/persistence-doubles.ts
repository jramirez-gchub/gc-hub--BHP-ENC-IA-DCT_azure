// Test doubles of the persistence port (persistence/port.ts). They live in the tests folder: production code keeps only
// `nullPersistence`, `towerPersistence` and `setTowerPersistence`.
import type { TowerChange, TowerCommitOptions, TowerPersistence } from '../persistence/port'

export interface RecordingPersistence extends TowerPersistence {
  /** One entry per successful `commit` call, with a copy of its list. */
  readonly commits: TowerChange[][]
  /** True: the next calls reject (nothing is recorded). */
  fail: boolean
  /**
   * Calls that wait until `release()` (or forever without it): each one takes one from this count. A held call records
   * its changes only when it is released, and it records them also after the caller stopped waiting (a late commit).
   * Only a commit of a user action (one with an `audit.added` change) is held: the commits of the ingest chain (for
   * example the derived outages of the presence timer, every 5 s) and the best-effort write of a known user are not.
   */
  hold: number
  /** Ends every held call: `true` records them, `false` rejects them. */
  release: (commit?: boolean) => void
  /** Signals of the held calls, in order (`aborted` after a timeout of the caller). */
  readonly heldSignals: (AbortSignal | undefined)[]
  /** Every committed change, in order. */
  changes: () => TowerChange[]
}

/** Keeps what was committed in memory, and can be told to fail or to hold calls. It has no access to the store or the state. */
export function recordingPersistence(): RecordingPersistence {
  const commits: TowerChange[][] = []
  const held: ((commit: boolean) => void)[] = []
  const heldSignals: (AbortSignal | undefined)[] = []
  const persistence: RecordingPersistence = {
    commits,
    fail: false,
    hold: 0,
    heldSignals,
    commit: async (changes: readonly TowerChange[], options?: TowerCommitOptions) => {
      if (persistence.fail) throw new Error('persistence_failed')
      if (persistence.hold > 0 && changes.some(c => c.kind === 'audit.added')) {
        persistence.hold--
        heldSignals.push(options?.signal)
        const commit = await new Promise<boolean>(resolve => held.push(resolve))
        if (!commit) throw new Error('persistence_failed')
      }
      if (changes.length) commits.push([...changes])
    },
    release: (commit = true) => {
      for (const resolve of held.splice(0)) resolve(commit)
    },
    changes: () => commits.flat(),
  }
  return persistence
}

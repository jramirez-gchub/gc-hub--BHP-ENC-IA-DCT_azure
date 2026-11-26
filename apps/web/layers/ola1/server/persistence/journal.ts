// The ingest chain: every durable write of edge data runs here, one step at a time (apply then persist, port.ts).
// A step applies its work to the store, then drains the journal of the store and commits it as one unit. Users of the
// chain: each MQTT message (edge/runtime.ts), the presence timer, the start of the snapshot scheduler, the expected file
// of an `evidence.fetch` response and the eviction of a fetched file (edge/evidence-fetch.ts).
// A user action waits for the chain before its own commit (`ingestIdle`, utils/ola1-data.ts): a decision never commits
// before the row of the finding that the chain applied a moment ago.
import type { Ola1Store } from '../store/store'
import type { Ola1Change } from './port'
import { commitBounded } from './port'

/** Same line shape as `edgeLog` (edge/live.ts). Not imported from there: edge/live.ts depends on the user state module. */
function log(action: string, data: Record<string, string | number | boolean | null | undefined>): void {
  console.info(JSON.stringify({ type: 'edge', action, ...data, at: new Date().toISOString() }))
}

/**
 * THE single hook of the policy for a failed commit of edge data. Today it writes one log line and the memory keeps the
 * applied change. A later task (T7) adds the retry with backoff, the stop of the ingestion and `db: error` in health.
 */
export function onIngestCommitFailure(changes: readonly Ola1Change[]): void {
  log('edge_message_failed', { reason: 'persist_error', changes: changes.length })
}

/**
 * Drains the journal of `ds` and commits it. False when the commit failed or timed out (the failure hook ran; the
 * memory keeps the applied change). Never throws.
 */
export async function commitJournal(ds: Ola1Store): Promise<boolean> {
  const changes = ds.drainChanges()
  if (!changes.length) return true
  try {
    await commitBounded(changes)
    return true
  }
  catch {
    onIngestCommitFailure(changes)
    return false
  }
}

let tail: Promise<void> = Promise.resolve()

/**
 * Adds one step to the ingest chain. The step gets the store, runs `task`, and then commits the journal of that store,
 * also when `task` throws (the part it applied is in memory and must not stay in the journal). The promise gives the
 * result of `task` or its error; the chain itself never stops on an error.
 */
export function enqueueIngest<T>(dataset: () => Promise<Ola1Store>, task: (ds: Ola1Store) => T | Promise<T>): Promise<T> {
  const step = tail.then(async () => {
    const ds = await dataset()
    try {
      return await task(ds)
    }
    finally {
      await commitJournal(ds)
    }
  })
  tail = step.then(() => undefined, () => undefined)
  return step
}

/** The changes of a machine upload and the function that applies exactly them to the store. */
export interface CommittedPlan { changes: Ola1Change[], apply: () => void }

/**
 * Persist then apply for a machine upload (evidence and snapshot files over HTTPS): one step of the chain, so it is
 * ordered with every other edge write (a full record upsert never overtakes another one). `plan` builds the changes
 * from the store of now (null: nothing to do). The commit runs first; only after it the step applies the plan without
 * journaling. A failed commit rejects the promise with its error and the memory stays as it was. A commit over
 * `COMMIT_TIMEOUT_MS` rejects with `CommitTimeoutError` and the step never applies it, also when it ends later.
 */
export function persistThenApply(dataset: () => Promise<Ola1Store>, plan: (ds: Ola1Store) => CommittedPlan | null): Promise<boolean> {
  return enqueueIngest(dataset, async (ds) => {
    const next = plan(ds)
    if (!next) return false
    await commitBounded(next.changes)
    ds.applyCommitted(next.apply)
    return true
  })
}

/** Resolves when every step queued so far is applied and committed. */
export function ingestIdle(): Promise<void> {
  return tail
}

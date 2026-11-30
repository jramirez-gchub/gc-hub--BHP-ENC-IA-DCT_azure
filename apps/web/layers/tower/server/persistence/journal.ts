// The ingest chain: every durable write of edge data runs here, one step at a time (apply then persist, port.ts).
// A step applies its work to the store, then drains the journal of the store and commits it as one unit. Users of the
// chain: each MQTT message (edge/runtime.ts), the presence timer, the start of the snapshot scheduler, the expected file
// of an `evidence.fetch` response, the eviction of a fetched file (edge/evidence-fetch.ts) and the machine uploads
// (`persistThenApply`).
// A user action waits for the chain before its own commit (`ingestIdle`, utils/tower-data.ts): a decision never commits
// before the row of the finding that the chain applied a moment ago.
//
// Failure policy (ADR 0025 section 3, point 4). A failed commit is classified (`classifyCommitFailure`):
// - data error (a constraint, a conversion, a truncation: the same changes fail the same way on every try): no retry,
//   no stop. The step is DROPPED: one log line (`edge_message_quarantined` for a message, `edge_step_failed` for a
//   timer step), then the reload of the supervisor removes its applied change from memory. A message is acknowledged.
// - transient error (timeout, network, deadlock, unknown): the step is tried again after 1 s, 2 s and 4 s (the same
//   changes: the writers are idempotent). If the last try fails, the chain STOPS: `onIngestCommitFailure` sets the
//   fault of `/api/health`, writes one log line and calls the supervisor (edge/runtime.ts closes the broker
//   connection, so the message is never acknowledged, and starts the database probe). Every later step is refused at
//   once with `IngestStoppedError`: nothing waits on a stopped chain, so `ingestIdle()` resolves at once and a user
//   action does not wait for it. `resumeIngest(prepare)` runs `prepare` (the reload) as one step of the chain, then
//   clears the stop and the fault; the caller connects to the broker again after it.
// - cap: when the same message (CloudEvent `source|id`) is in flight at `MAX_STOPS_PER_MESSAGE` consecutive stops, the
//   last one drops it like a data error instead of a stop. The count restarts when a message commits.
import { setDbFault } from '~~/server/database/health'
import type { DbFault } from '~~/server/database/health'
import type { TowerStore } from '../store/store'
import { classifyCommitFailure } from './commit-failure'
import type { TowerChange } from './port'
import { commitBounded } from './port'

/** Same line shape as `edgeLog` (edge/live.ts). Not imported from there: edge/live.ts depends on the user state module. */
function log(action: string, data: Record<string, string | number | boolean | null | undefined>): void {
  console.info(JSON.stringify({ type: 'edge', action, ...data, at: new Date().toISOString() }))
}

/** A step of the chain did not run, or its commit failed for good: the ingestion is stopped. Nothing to acknowledge. */
export class IngestStoppedError extends Error {
  constructor() {
    super('ingest_stopped')
    this.name = 'IngestStoppedError'
  }
}

/**
 * The commit of the step can never succeed: its change was dropped (and removed from memory by the reload).
 * `quarantined`: the step was a message (acknowledge it: a redelivery would never succeed).
 */
export class IngestStepDroppedError extends Error {
  readonly quarantined: boolean
  constructor(quarantined: boolean) {
    super('ingest_step_dropped')
    this.name = 'IngestStepDroppedError'
    this.quarantined = quarantined
  }
}

/** The CloudEvent of the message of a step. Only ids and fixed codes: never the payload. */
export interface StepMessage { source: string, id: string, type: string, pointId: string }

export interface IngestStepOptions {
  /** The message of the step, read after its task ran. Absent or null: a step without a message (a timer). */
  message?: () => StepMessage | null
}

export interface IngestRetryPolicy {
  /** Waits before each new try of a failed commit. */
  retryDelaysMs: readonly number[]
  /** Waits `ms`. Tests inject a fake: they never sleep. */
  sleep: (ms: number) => Promise<void>
}

/** What the chain asks of the ingestion (edge/runtime.ts). */
export interface IngestSupervisor {
  /** The chain stopped: close the broker connection and start the probe. */
  stopped: (reason: DbFault) => void
  /** Reloads the store from the database (or logs that no reload is set). Runs inside a step: never waits for the chain. */
  reload: () => Promise<void>
}

/** Consecutive stops with the same message in flight; the last one drops the message instead. */
export const MAX_STOPS_PER_MESSAGE = 3

const realSleep = (ms: number) => new Promise<void>((resolve) => {
  setTimeout(resolve, ms).unref?.()
})
const DEFAULT_POLICY: IngestRetryPolicy = { retryDelaysMs: [1000, 2000, 4000], sleep: realSleep }

let policy: IngestRetryPolicy = DEFAULT_POLICY
let stopped: DbFault | null = null
let supervisor: IngestSupervisor | null = null
/** The message in flight at the last stops, and how many consecutive stops it was. */
let strikes: { key: string, stops: number } | null = null

/** Sets the retry policy (`null`: the default, 1 s, 2 s and 4 s with real timers). */
export function setIngestRetryPolicy(next: Partial<IngestRetryPolicy> | null): void {
  policy = { ...DEFAULT_POLICY, ...next }
}

/** The single supervisor (edge/runtime.ts). It replaces the one before. */
export function setIngestSupervisor(next: IngestSupervisor): void {
  supervisor = next
}

/** Removes `previous` if it is the supervisor of now. True when it was. */
export function removeIngestSupervisor(previous: IngestSupervisor): boolean {
  if (supervisor !== previous) return false
  supervisor = null
  return true
}

/** The reason of the stop, or null while the chain runs. */
export function ingestStopped(): DbFault | null {
  return stopped
}

/**
 * THE single hook of the policy for a commit of edge data that failed after every retry: the chain stops, `/api/health`
 * answers `db: 'error'`, one log line (reason code and count only: no error text, no data) and the supervisor.
 */
export function onIngestCommitFailure(changes: readonly TowerChange[], reason: DbFault): void {
  if (stopped) return
  stopped = reason
  setDbFault(reason)
  log('edge_ingest_stopped', { reason, changes: changes.length })
  supervisor?.stopped(reason)
}

/** Runs the reload of the supervisor inside the step of now. A failed reload is logged: the chain goes on. */
async function reloadInStep(): Promise<void> {
  if (!supervisor) {
    log('edge_ingest_reload_skipped', { reason: 'no_reload' })
    return
  }
  try {
    await supervisor.reload()
  }
  catch {
    log('edge_ingest_reload_failed', { reason: 'after_drop' })
  }
}

/** Drops a step whose commit can never succeed: one log line, then the reload removes its change from memory. */
async function dropStep(changes: readonly TowerChange[], message: StepMessage | null, reason: 'data_error' | 'repeated_stop', errorNumber: number | null): Promise<void> {
  if (message) log('edge_message_quarantined', { reason, errorNumber, eventId: message.id, eventType: message.type, pointId: message.pointId, changes: changes.length })
  else log('edge_step_failed', { reason, errorNumber, changes: changes.length })
  await reloadInStep()
}

export type CommitOutcome = 'committed' | 'stopped' | 'quarantined' | 'dropped'

/**
 * Drains the journal of `ds` and commits it with the failure policy (see the top of this file). `quarantined` or
 * `dropped`: the change is gone (a message or a timer step). `stopped`: the chain is stopped (the memory keeps the
 * applied change until the reload). Never throws.
 */
export async function commitJournal(ds: TowerStore, step: IngestStepOptions = {}): Promise<CommitOutcome> {
  const changes = ds.drainChanges()
  if (!changes.length) return 'committed'
  for (let attempt = 0; ; attempt++) {
    try {
      await commitBounded(changes)
      if (step.message?.()) strikes = null
      return 'committed'
    }
    catch (error) {
      const failure = classifyCommitFailure(error)
      const message = step.message?.() ?? null
      if (failure.kind === 'data') {
        await dropStep(changes, message, 'data_error', failure.number)
        return message ? 'quarantined' : 'dropped'
      }
      const delay = policy.retryDelaysMs[attempt]
      if (delay !== undefined) {
        log('edge_commit_retry', { reason: failure.reason, attempt: attempt + 1, delayMs: delay })
        await policy.sleep(delay)
        continue
      }
      const key = message ? `${message.source}|${message.id}` : null
      const stops = key !== null && strikes?.key === key ? strikes.stops + 1 : 1
      if (key !== null && stops >= MAX_STOPS_PER_MESSAGE) {
        strikes = null
        await dropStep(changes, message, 'repeated_stop', null)
        return 'quarantined'
      }
      strikes = key === null ? null : { key, stops }
      onIngestCommitFailure(changes, failure.reason)
      return 'stopped'
    }
  }
}

function raiseFor(outcome: CommitOutcome): void {
  if (outcome === 'stopped') throw new IngestStoppedError()
  if (outcome === 'quarantined' || outcome === 'dropped') throw new IngestStepDroppedError(outcome === 'quarantined')
}

let tail: Promise<void> = Promise.resolve()

/**
 * Adds one step to the ingest chain. The step gets the store, runs `task`, and then commits the journal of that store,
 * also when `task` throws (the part it applied is in memory and must not stay in the journal). The promise gives the
 * result of `task` or its error. It rejects with `IngestStoppedError` when the chain is stopped (the task does not
 * run) or when the commit of this step failed for good (the chain stops here), and with `IngestStepDroppedError` when
 * the change of the step was dropped. The chain itself never blocks on an error.
 */
export function enqueueIngest<T>(dataset: () => Promise<TowerStore>, task: (ds: TowerStore) => T | Promise<T>, options: IngestStepOptions = {}): Promise<T> {
  const step = tail.then(async () => {
    if (stopped) throw new IngestStoppedError()
    const ds = await dataset()
    let result: T
    try {
      result = await task(ds)
    }
    catch (error) {
      raiseFor(await commitJournal(ds, options))
      throw error
    }
    raiseFor(await commitJournal(ds, options))
    return result
  })
  tail = step.then(() => undefined, () => undefined)
  return step
}

/**
 * Ends a stop: one step of the chain runs `prepare` (the reload of the store from the database), then the chain runs
 * again and the health fault is cleared. Rejects with the error of `prepare`: the chain stays stopped. Resolves at once
 * when the chain is not stopped.
 */
export function resumeIngest(prepare: () => Promise<void>): Promise<void> {
  const step = tail.then(async () => {
    if (!stopped) return
    await prepare()
    stopped = null
    setDbFault(null)
  })
  tail = step.then(() => undefined, () => undefined)
  return step
}

/**
 * Runs `task` as one step of the chain, alone: no step runs at the same time, no journal is drained or committed, and
 * the stop state is not checked. For the startup (persistence/startup.ts): the seed import and the load with its swap
 * never overlap an ingest step. Never call it inside a step (it would wait for itself).
 */
export function runIngestExclusive<T>(task: () => Promise<T>): Promise<T> {
  const step = tail.then(task)
  tail = step.then(() => undefined, () => undefined)
  return step
}

/** The changes of a machine upload and the function that applies exactly them to the store. */
export interface CommittedPlan { changes: TowerChange[], apply: () => void }

/**
 * Persist then apply for a machine upload (evidence and snapshot files over HTTPS): one step of the chain, so it is
 * ordered with every other edge write (a full record upsert never overtakes another one). `plan` builds the changes
 * from the store of now (null: nothing to do). The commit runs first; only after it the step applies the plan without
 * journaling. A failed commit rejects the promise with its error and the memory stays as it was (no retry: the edge
 * sends the file again after its 503). A commit over `COMMIT_TIMEOUT_MS` rejects with `CommitTimeoutError` and the
 * step never applies it, also when it ends later. While the chain is stopped it rejects at once (`IngestStoppedError`).
 */
export function persistThenApply(dataset: () => Promise<TowerStore>, plan: (ds: TowerStore) => CommittedPlan | null): Promise<boolean> {
  return enqueueIngest(dataset, async (ds) => {
    const next = plan(ds)
    if (!next) return false
    await commitBounded(next.changes)
    ds.applyCommitted(next.apply)
    return true
  })
}

/** Resolves when every step queued so far is applied and committed (at once while the chain is stopped). */
export function ingestIdle(): Promise<void> {
  return tail
}

/** Tests: the chain runs again, with the default policy, no supervisor, no strikes and no health fault. */
export function resetIngestPolicy(): void {
  policy = DEFAULT_POLICY
  stopped = null
  supervisor = null
  strikes = null
  setDbFault(null)
}

// Lock of the durable state of the process (security review of T8, finding 1). A user action commits first and applies
// after (`commitAndApply`, utils/tower-data.ts); a reload from the database reads every table and then swaps the store
// and the user state (`reload`, startup.ts). Without a lock, an action that commits before the read and applies after
// the swap is applied twice, and one that commits after the read and applies before the swap is lost from memory
// until the next load (a scope change of an administrator, a decision).
// - shared: one user action, from its commit to its apply. Many run at the same time.
// - exclusive: one load with its swap. It waits until the running actions applied; new actions wait for it.
// Not a folder of Nitro auto-imports: no handler gets these functions.

let shared = 0
const drained: (() => void)[] = []
let exclusive: Promise<void> | null = null

/** Runs `task` while no load replaces the state (a user action: its commit and its apply). */
export async function withSharedState<T>(task: () => Promise<T>): Promise<T> {
  while (exclusive) await exclusive
  shared++
  try {
    return await task()
  }
  finally {
    if (--shared === 0) for (const resolve of drained.splice(0)) resolve()
  }
}

/** Runs `task` alone: after the running actions applied, and before any new one commits (a load and its swap). */
export async function withExclusiveState<T>(task: () => Promise<T>): Promise<T> {
  while (exclusive) await exclusive
  let release!: () => void
  exclusive = new Promise<void>(resolve => (release = resolve))
  try {
    if (shared > 0) await new Promise<void>(resolve => drained.push(resolve))
    return await task()
  }
  finally {
    exclusive = null
    release()
  }
}

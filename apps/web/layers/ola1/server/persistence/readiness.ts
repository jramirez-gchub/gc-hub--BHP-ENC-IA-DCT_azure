// Readiness gate of the Ola 1 data with a database (ADR 0025 section 9, step 5). The startup (startup.ts) sets it when
// it starts; `ola1Data()` (utils/ola1-data.ts) asks it before it gives the store to a handler. A module of its own, with
// no imports: utils/ola1-data.ts reads it without importing the startup (the startup imports the load, which imports
// utils/ola1-data.ts).

export interface Ola1ReadinessGate {
  /**
   * True when the data is loaded. While the startup works (seed import, load) it waits up to `ms`. False at once while
   * the startup waits for a fault (schema mismatch, database error), and after `ms`.
   */
  waitReady: (ms: number) => Promise<boolean>
}

let gate: Ola1ReadinessGate | null = null

/** The gate of this server process (the startup sets it; `null` removes it). */
export function setOla1ReadinessGate(next: Ola1ReadinessGate | null): void {
  gate = next
}

/** The gate of this server process, or null when no startup runs (no database). */
export function ola1ReadinessGate(): Ola1ReadinessGate | null {
  return gate
}

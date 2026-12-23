// Readiness gate of the control tower data with a database (ADR 0025 section 9, step 5). The startup (startup.ts) sets it when
// it starts; `towerData()` (utils/tower-data.ts) asks it before it gives the store to a handler. A module of its own, with
// no imports: utils/tower-data.ts reads it without importing the startup (the startup imports the load, which imports
// utils/tower-data.ts).

export interface TowerReadinessGate {
  /**
   * True when the data is loaded. While the startup works (seed import, load) it waits up to `ms`. False at once while
   * the startup waits for a fault (schema mismatch, database error), and after `ms`.
   */
  waitReady: (ms: number) => Promise<boolean>
}

let gate: TowerReadinessGate | null = null

/** The gate of this server process (the startup sets it; `null` removes it). */
export function setTowerReadinessGate(next: TowerReadinessGate | null): void {
  gate = next
}

/** The gate of this server process, or null when no startup runs (no database). */
export function towerReadinessGate(): TowerReadinessGate | null {
  return gate
}

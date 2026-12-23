/**
 * Fault switches of the simulated edge (Fase 7). One `EdgeChaos` object lives as long as the process: the
 * edge agent is stopped and started again by `EdgeSupervisor`, the switches stay. The agent, the uploader and
 * the clock read them. Wall-clock time only: faults of the edge are not part of the deterministic world.
 */
import type { EvidenceFileKind } from './uploader.ts'

/** Event classes that the delay, reorder and duplicate faults act on. Telemetry, state and acks pass untouched. */
export const CHAOS_CLASSES: ReadonlySet<string> = new Set(['finding', 'evidence', 'health'])

export interface TamperRequest {
  kinds: ReadonlySet<EvidenceFileKind>
  remaining: number
}

export class EdgeChaos {
  /** Seconds the edge clock is ahead (positive) or behind. */
  clockOffsetMs = 0
  /** Hold events this long before sending. */
  holdMs = 0
  /** Window in which events pile up and then leave newest first. 0 = off. */
  reorderWindowMs = 0
  /** Send every event twice (same id and seq). */
  duplicate = false
  /** Battery override in percent, or `null`. */
  batteryPct: number | null = null
  /** No solar input. */
  noSun = false
  /** Battery drain with no sun, in percent per minute. */
  drainPctPerMin = 0
  tamper: TamperRequest | null = null
  /** The health check of an edge update fails (fault `update_health_fails`): the edge rolls back. */
  updateHealthFails = false
  /** Events sent twice on purpose since the process started. */
  duplicatesSent = 0
  /** Files altered on purpose since the process started. */
  filesTampered = 0

  /** Edge wall clock: the host clock plus the skew. */
  now = (): Date => new Date(Date.now() + this.clockOffsetMs)

  holdFor(): number {
    return Math.max(this.holdMs, this.reorderWindowMs)
  }

  /** Takes one tamper credit for a file of this kind, or `false`. */
  takeTamper(kind: EvidenceFileKind): boolean {
    const request = this.tamper
    if (request === null || request.remaining <= 0 || !request.kinds.has(kind)) return false
    request.remaining--
    this.filesTampered++
    return true
  }

  reset(): void {
    this.clockOffsetMs = 0
    this.holdMs = 0
    this.reorderWindowMs = 0
    this.duplicate = false
    this.batteryPct = null
    this.noSun = false
    this.drainPctPerMin = 0
    this.tamper = null
    this.updateHealthFails = false
  }
}

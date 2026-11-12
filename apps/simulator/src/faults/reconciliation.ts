/**
 * Reconciliation: what the simulator generated against what the edge sent and the cloud acknowledged.
 * `DeliveryTracker` records the facts (it survives edge restarts). `buildReconciliation` joins them with the
 * findings store. It holds no person identifier. Times are the host wall clock (the simulator's own view, not
 * the possibly skewed edge clock).
 */
import type { Finding, FindingsStore } from '../runtime/context.ts'

export type EvidenceOutcome = 'pending' | 'uploaded' | 'rejected' | 'gave_up'
export type EvidenceState = 'none' | EvidenceOutcome

interface Record_ {
  generatedAtMs: number
  /** Capture time written in the message (edge clock). */
  capturedAt: string | null
  sentAtMs: number | null
  ackedAtMs: number | null
  closedAckedAtMs: number | null
  evidence: Partial<Record<'thumbnail' | 'clip', EvidenceOutcome>>
}

export interface ResumeInfo {
  capturedAt: string | null
  openAcked: boolean
  closeAcked: boolean
  evidenceDone: ReadonlySet<'thumbnail' | 'clip'>
}

/** Late limit of KPI-15: a finding published more than this after its generation is late. */
export const LATE_AFTER_SEC = 120

export class DeliveryTracker {
  readonly #records = new Map<string, Record_>()
  /** Findings of an earlier run: the detector may still change them (evidence ready). They are not part of this run. */
  readonly #ignored = new Set<string>()
  readonly #now: () => number
  #duplicates = 0
  #outOfOrder = 0

  constructor(now: () => number = () => Date.now()) {
    this.#now = now
  }

  #get(findingId: string): Record_ {
    let record = this.#records.get(findingId)
    if (record === undefined && this.#ignored.has(findingId)) {
      // A throw-away record: the call changes nothing that the run keeps.
      return { generatedAtMs: 0, capturedAt: null, sentAtMs: null, ackedAtMs: null, closedAckedAtMs: null, evidence: {} }
    }
    if (record === undefined) {
      record = { generatedAtMs: this.#now(), capturedAt: null, sentAtMs: null, ackedAtMs: null, closedAckedAtMs: null, evidence: {} }
      this.#records.set(findingId, record)
    }
    return record
  }

  /** First time the finding exists. Later calls change nothing. */
  generated(findingId: string): void {
    this.#get(findingId)
  }

  captured(findingId: string, capturedAt: string): void {
    this.#get(findingId).capturedAt ??= capturedAt
  }

  sent(findingId: string, status: 'open' | 'closed'): void {
    const record = this.#get(findingId)
    if (status === 'open') record.sentAtMs ??= this.#now()
  }

  acked(findingId: string, status: 'open' | 'closed'): void {
    const record = this.#get(findingId)
    if (status === 'open') record.ackedAtMs ??= this.#now()
    else record.closedAckedAtMs ??= this.#now()
  }

  evidence(findingId: string, kind: 'thumbnail' | 'clip', outcome: EvidenceOutcome): void {
    this.#get(findingId).evidence[kind] = outcome
  }

  duplicateSent(count = 1): void { this.#duplicates += count }
  outOfOrderSent(count = 1): void { this.#outOfOrder += count }

  resume(findingId: string): ResumeInfo | null {
    const record = this.#records.get(findingId)
    if (record === undefined) return null
    const done = new Set<'thumbnail' | 'clip'>()
    for (const kind of ['thumbnail', 'clip'] as const) if (record.evidence[kind] === 'uploaded') done.add(kind)
    return { capturedAt: record.capturedAt, openAcked: record.ackedAtMs !== null, closeAcked: record.closedAckedAtMs !== null, evidenceDone: done }
  }

  /**
   * Findings of this run (the tracker has a record) that the cloud has not acknowledged as open. Used to resume
   * after a restart. A finding of an earlier run has no record and is never sent again.
   */
  unacknowledged(store: FindingsStore): Finding[] {
    return store.list().filter(f => {
      const record = this.#records.get(f.id)
      return record !== undefined && record.ackedAtMs === null
    })
  }

  /** Starts a new run: forgets everything and leaves out the findings that exist now. */
  startRun(existing: Iterable<string>): void {
    this.clear()
    for (const id of existing) this.#ignored.add(id)
  }

  clear(): void {
    this.#records.clear()
    this.#ignored.clear()
    this.#duplicates = 0
    this.#outOfOrder = 0
  }

  snapshot(): { records: ReadonlyMap<string, Readonly<Record_>>, duplicates: number, outOfOrder: number } {
    return { records: this.#records, duplicates: this.#duplicates, outOfOrder: this.#outOfOrder }
  }
}

export interface ReconciliationRow {
  findingId: string
  type: string
  cameraId: string
  generatedAt: string
  capturedAt: string | null
  sentAt: string | null
  acknowledgedAt: string | null
  /** Seconds from generation to the broker acknowledgement. `null` while it is pending. */
  delaySec: number | null
  late: boolean
  delivered: boolean
  evidence: { thumbnail: EvidenceState, clip: EvidenceState }
}

export interface ReconciliationTotals {
  generated: number
  delivered: number
  pending: number
  late: number
  /** Events removed by the outbox bound. Findings are never removed by policy. */
  droppedByPolicy: number
  duplicatesSentOnPurpose: number
  outOfOrderSentOnPurpose: number
  evidenceUploaded: number
  evidenceRejected: number
}

export interface Reconciliation {
  generatedAt: string
  totals: ReconciliationTotals
  findings: ReconciliationRow[]
}

export interface ReconciliationInput {
  findings: readonly Finding[]
  tracker: DeliveryTracker
  /** Outbox events dropped by the bound, from the running agent. */
  droppedByPolicy: number
  now?: () => number
}

const iso = (ms: number | null): string | null => (ms === null ? null : new Date(ms).toISOString())

function evidenceState(finding: Finding, record: Record_ | undefined, kind: 'thumbnail' | 'clip'): EvidenceState {
  const outcome = record?.evidence[kind]
  if (outcome !== undefined) return outcome
  return finding.evidence[kind] ? 'pending' : 'none'
}

/**
 * Oldest first. Only the findings of this run are listed: the tracker has a record of each one, even when the edge
 * never saw it (`delivered: false`, `sentAt: null`). A scenario reset starts a new run.
 */
export function buildReconciliation(input: ReconciliationInput): Reconciliation {
  const now = input.now ?? (() => Date.now())
  const { records, duplicates, outOfOrder } = input.tracker.snapshot()
  const rows: ReconciliationRow[] = []
  for (const finding of [...input.findings].reverse()) {
    const record = records.get(finding.id)
    if (record === undefined) continue
    const generatedAtMs = record.generatedAtMs
    const ackedAtMs = record?.ackedAtMs ?? null
    const delaySec = ackedAtMs === null ? null : Math.max(0, Math.round((ackedAtMs - generatedAtMs) / 1000))
    rows.push({
      findingId: finding.id,
      type: finding.type,
      cameraId: finding.cameraId,
      generatedAt: new Date(generatedAtMs).toISOString(),
      capturedAt: record?.capturedAt ?? null,
      sentAt: iso(record?.sentAtMs ?? null),
      acknowledgedAt: iso(ackedAtMs),
      delaySec,
      late: delaySec !== null && delaySec > LATE_AFTER_SEC,
      delivered: ackedAtMs !== null,
      evidence: { thumbnail: evidenceState(finding, record, 'thumbnail'), clip: evidenceState(finding, record, 'clip') },
    })
  }
  const delivered = rows.filter(r => r.delivered).length
  let uploaded = 0
  let rejected = 0
  for (const row of rows) {
    for (const state of [row.evidence.thumbnail, row.evidence.clip]) {
      if (state === 'uploaded') uploaded++
      if (state === 'rejected') rejected++
    }
  }
  return {
    generatedAt: new Date(now()).toISOString(),
    totals: {
      generated: rows.length,
      delivered,
      pending: rows.length - delivered,
      late: rows.filter(r => r.late).length,
      droppedByPolicy: input.droppedByPolicy,
      duplicatesSentOnPurpose: duplicates,
      outOfOrderSentOnPurpose: outOfOrder,
      evidenceUploaded: uploaded,
      evidenceRejected: rejected,
    },
    findings: rows,
  }
}

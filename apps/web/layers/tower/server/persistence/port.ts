// Persistence port of the tower layer (plan of the SQL Server integration, section 2.1). The in-memory store stays the
// read model. Every DURABLE change goes through one typed record (`TowerChange`), and `TowerPersistence.commit` writes a
// list of them as one unit (one transaction in the SQL implementation, `sql/`). This file has no database code: the
// null persistence (`nullPersistence`) keeps nothing and is the default when no database is configured (the unit
// tests), ADR 0025.
//
// Two write rules:
// 1. Edge data (seed and live ingestion): the store APPLIES first and notes the change in its journal
//    (`TowerStore.drainChanges()`); the caller then commits the journal (edge/runtime.ts, persistence/journal.ts).
// 2. User actions: the handler COMMITS first and applies after (`runAction()` and `commitChanges()` in
//    utils/tower-data.ts). A failed commit changes nothing in memory. An action and its audit entry go in the same commit.
// Every commit is bounded (`commitBounded`, `COMMIT_TIMEOUT_MS`): a hung database never blocks a queue or the chain.
//
// Durable vs ephemeral (plan section 2.2): presence, latest telemetry, PTZ positions, PTZ locks, live sessions, SSE,
// pending commands and quotas are NOT changes: they stay in memory only.
//
// Each change carries the whole row-shaped data that a writer needs: it never reads the memory again. Instants are
// ISO-8601 UTC strings; ids are the ids of the memory, unchanged.
import type { Health, Inventory, Occupancy } from '@gchub/edge-contract'
import type { DatasetBucket, DatasetZone } from '../../shared/tower-compute'
import type { FindingPathPoint, FindingReview, Incident, Maintenance, TelemetrySample, TraceEntry, UserRef } from '../../shared/tower'
import type { EventRule, Zone, ZoneDelivery, ZoneVersion } from '../../shared/tower-config'
import type { EdgeRelease, ReleaseErrorCode, ReleasePhase, ReleaseStatus } from '../../shared/tower-releases'
import type { Report, ReportSchedule } from '../../shared/tower-reports'
import type { DataSource, EvidenceExpectation, KnownUser, StoredAudit, StoredFinding, StoredIncident, StoredOutage } from '../store/store'
import type { AuditEntry } from '../utils/tower-data'

type EvidenceKind = 'thumbnail' | 'clip'

// ---------------------------------------------------------------- changes of the store (edge data, apply then persist)

/** The inventory of a point, and every zone of that point that the store keeps after it (current and still used). */
export interface InventorySetChange { kind: 'inventory.set', pointId: string, source: DataSource, at: string, data: Inventory, zones: DatasetZone[] }
/** `eventId`: id of the CloudEvent of the live `finding` message that opened it (column `event_id`). Null for the seed. */
export interface FindingAddedChange { kind: 'finding.added', finding: StoredFinding, eventId: string | null }
/** The end of a live event, reported by the edge. */
export interface FindingClosedChange { kind: 'finding.closed', findingId: string, closedAt: string, path: FindingPathPoint[] | null }
/** The evidence fields of a finding after a verified file: boxes, frame, clip length and completeness. */
export interface FindingEvidenceChange { kind: 'finding.evidence', findingId: string, evidence: StoredFinding['evidence'], frame: StoredFinding['frame'] }
/** Upsert of the evidence record of a finding (announced kinds, expected files, stored files). Uploads in progress are not part of it. */
export interface EvidenceRecordChange {
  kind: 'evidence.record'
  findingId: string
  announced: EvidenceKind[]
  expected: Partial<Record<EvidenceKind, EvidenceExpectation>>
  stored: Partial<Record<EvidenceKind, { file: string, at: string }>>
}
/** Upsert of one observation period (key: zone and period start) into its hour bucket. */
export interface BucketUpsertChange {
  kind: 'bucket.upsert'
  pointId: string
  zoneId: string
  hourStart: string
  period: { start: string, end: string, observations: number, compliant: number, noHelmet: number, noVest: number, dataGap: boolean, condition: DatasetBucket['condition'], source: DataSource, occupancy: Occupancy | null }
}
export interface OutageAddedChange { kind: 'outage.added', outage: StoredOutage }
export interface OutageClosedChange { kind: 'outage.closed', outageId: string, pointId: string, end: string }
/** `eventId`: id of the CloudEvent of a live health message (idempotency key). Null for the seed. */
export interface HealthAddedChange { kind: 'health.added', eventId: string | null, health: Health & { pointId: string, source: DataSource } }
/** Upsert of one telemetry sample (key: point and minute). */
export interface SampleUpsertChange { kind: 'sample.upsert', pointId: string, sample: TelemetrySample }
export interface MaintenanceAddedChange { kind: 'maintenance.added', maintenance: Maintenance }
export interface SeedIncidentAddedChange { kind: 'seed.incident.added', incident: StoredIncident }
export interface SeedAuditAddedChange { kind: 'seed.audit.added', entry: StoredAudit }
export interface SeedScopeSetChange { kind: 'seed.scope.set', sub: string, scope: 'all' | string[] }
/** End of the history and counts of the seed that the store holds. */
export interface SeedInfoChange { kind: 'seed.info', now: string, generatedAt: string, seed: number, windowDays: number, loadedAt: string, counts: Record<string, { loaded: number, invalid: number }> }
/** A known user (seed actor or user with a session) after a material change. */
export interface KnownUserNotedChange { kind: 'known-user.noted', user: KnownUser }
export interface SnapshotReceiptChange { kind: 'snapshot.receipt', cameraId: string, at: string }
/** The newest verified snapshot file of a camera (the file stays on disk; only its path is durable). */
export interface SnapshotStoredChange { kind: 'snapshot.stored', cameraId: string, file: string, at: string }
export interface SnapshotScheduleChange { kind: 'snapshot.schedule', since: string, periodMs: number }

export type TowerStoreChange
  = | InventorySetChange
    | FindingAddedChange
    | FindingClosedChange
    | FindingEvidenceChange
    | EvidenceRecordChange
    | BucketUpsertChange
    | OutageAddedChange
    | OutageClosedChange
    | HealthAddedChange
    | SampleUpsertChange
    | MaintenanceAddedChange
    | SeedIncidentAddedChange
    | SeedAuditAddedChange
    | SeedScopeSetChange
    | SeedInfoChange
    | KnownUserNotedChange
    | SnapshotReceiptChange
    | SnapshotStoredChange
    | SnapshotScheduleChange

// ---------------------------------------------------------------- changes of the user state (persist then apply)

export interface ReviewSetChange { kind: 'review.set', findingId: string, review: FindingReview }
export interface TraceAddedChange { kind: 'trace.added', findingId: string, entry: TraceEntry }
/** A user preservation (DAT-05): the reason, the time and the user, as the trace step of the same action shows them. */
export interface PreservedAddedChange { kind: 'preserved.added', findingId: string, reason: string, at: string, by: UserRef }
/**
 * A user incident (`healthKey: null`) or an automatic incident of live health. `healthKey` is the key of the presence
 * (`component:cameraId`, `healthKey()` of edge/map.ts) that resolves it: a load can rebuild `presence.incidents`.
 */
export interface IncidentAddedChange { kind: 'incident.added', incident: Incident, healthKey: string | null }
export interface IncidentUpdatedChange { kind: 'incident.updated', incidentId: string, status: Incident['status'], resolvedAt: string | null }
export interface AuditAddedChange { kind: 'audit.added', entry: AuditEntry }
export interface ScopeSetChange { kind: 'scope.set', sub: string, scope: 'all' | string[] }
/** Last evidence export id of the local year (ADR 0021), committed with the audit entry of the export. */
export interface ExportSequenceChange { kind: 'export.sequence', year: number, last: number }
/** Delivery of a zone version to the edge (`cfg/ack`). `versionStatus` is the new status of `version` in the history. */
export interface ZoneDeliveryChange { kind: 'zone.delivery', pointId: string, version: number, versionStatus: ZoneVersion['status'], delivery: ZoneDelivery | null }

/**
 * The draft of a point after a user change (a save, a create, a delete or a restore): the whole draft, and the user
 * who last changed it. A point with no stored publication keeps its draft here: version 1 is stored at the first
 * publication (`zones.published`).
 */
export interface ZonesDraftSetChange { kind: 'zones.draft.set', pointId: string, zones: Zone[], draftBy: UserRef | null }
/** The draft of a point is gone: discarded, or equal to the published version again. */
export interface ZonesDraftDroppedChange { kind: 'zones.draft.dropped', pointId: string }
/**
 * A publication: the new version `version` with its zones (also the snapshot), the delivery state, and the version
 * rows that the history bound dropped (`droppedVersions`, snapshots included). The draft of the point goes away.
 * `baseline`: only at the first publication of a point: the version 1 (zones of the inventory), stored with it.
 */
export interface ZonesPublishedChange {
  kind: 'zones.published'
  pointId: string
  version: ZoneVersion
  zones: Zone[]
  delivery: ZoneDelivery
  baseline: { version: ZoneVersion, zones: Zone[] } | null
  droppedVersions: number[]
}
/** Create or update of one event rule (upsert by id). The row is the whole rule. */
export interface EventRuleSetChange { kind: 'event-rule.set', rule: EventRule }
/**
 * Saves the schedule of one type: the schedule row (upsert by type) and a new version row, valid from `since`
 * (ISO-8601 UTC). `removed`: version rows (type and `since`) that the save replaced or that the version bound dropped.
 */
export interface ReportScheduleSetChange { kind: 'report-schedule.set', since: string, schedule: ReportSchedule, removed: { type: ReportSchedule['type'], since: string }[] }
/** A report requested with "Generar ahora". It is stored as requested: "generated" is derived from the time. */
export interface ReportAddedChange { kind: 'report.added', report: Report }
/** A release of the edge (ADR 0028): the new desired version of one point, with its sequence. Insert only. */
export interface ReleasePublishedChange { kind: 'release.published', release: EdgeRelease }
/** Progress of a release that the edge reported on `evt/update` (a machine change inside the edge message). */
export interface ReleaseProgressChange {
  kind: 'release.progress'
  releaseId: string
  pointId: string
  status: ReleaseStatus
  phase: ReleasePhase
  progressPct: number | null
  errorCode: ReleaseErrorCode | null
  at: string
}

export type TowerStateChange
  = | ReviewSetChange
    | TraceAddedChange
    | PreservedAddedChange
    | IncidentAddedChange
    | IncidentUpdatedChange
    | AuditAddedChange
    | ScopeSetChange
    | ExportSequenceChange
    | ZoneDeliveryChange
    | ZonesDraftSetChange
    | ZonesDraftDroppedChange
    | ZonesPublishedChange
    | EventRuleSetChange
    | ReportScheduleSetChange
    | ReportAddedChange
    | ReleasePublishedChange
    | ReleaseProgressChange

export type TowerChange = TowerStoreChange | TowerStateChange
export type TowerChangeKind = TowerChange['kind']

// ---------------------------------------------------------------- the port

export interface TowerCommitOptions {
  /**
   * Aborts when the caller stops waiting (`COMMIT_TIMEOUT_MS`, `commitBounded`). The implementation should then stop
   * the unit and roll it back. The caller ignores any later result.
   */
  signal?: AbortSignal
}

/** A sequence that a user action numbers in memory and the database stores (`TowerPersistence.storedSequence`). */
export type TowerSequence = { kind: 'export', year: number } | { kind: 'zone-version', pointId: string } | { kind: 'release', pointId: string }

export interface TowerPersistence {
  /**
   * Writes every change as one unit (one transaction in the SQL implementation), in order. Rejects when nothing was
   * written. An empty list resolves without work.
   */
  commit: (changes: readonly TowerChange[], options?: TowerCommitOptions) => Promise<void>
  /**
   * The highest number of a sequence that the durable store holds: the export counter of a local year, or the newest
   * zone version of a point, or the newest release sequence of a point (0: none). A caller reads it after a commit with an unknown outcome, before it numbers the
   * next attempt (the commit may be in the database and not in memory). Absent: the store keeps nothing durable.
   */
  storedSequence?: (sequence: TowerSequence, options?: TowerCommitOptions) => Promise<number>
  /**
   * Absolute paths of every evidence and snapshot file that a durable row references, with no time window (a preserved
   * finding older than the load window keeps its file, DAT-05). Absent: only the memory knows the files in use.
   */
  referencedFiles?: (options?: TowerCommitOptions) => Promise<ReadonlySet<string>>
}

/** Keeps nothing. The default when no database is configured (the unit tests), ADR 0025. */
export const nullPersistence: TowerPersistence = {
  commit: async () => undefined,
}

let current: TowerPersistence = nullPersistence

/** Longest wait for one commit. Then the caller gets `CommitTimeoutError` (a user action answers 503). */
export const COMMIT_TIMEOUT_MS = 10_000

/** The commit did not settle in `COMMIT_TIMEOUT_MS`. Its outcome is unknown. */
export class CommitTimeoutError extends Error {
  constructor() {
    super('persistence_timeout')
    this.name = 'CommitTimeoutError'
  }
}

/**
 * Commits with the persistence of this process, and waits at most `COMMIT_TIMEOUT_MS`. Every caller uses it, so a hung
 * commit never blocks a queue or the ingest chain.
 * On the timeout it aborts the signal of the commit (`TowerCommitOptions`) and rejects with `CommitTimeoutError`. The commit itself may still settle
 * later: its result is dropped, and the caller never applies a change after a rejection (persist then apply).
 * Consequence in the database (for the SQL implementation): a unit that commits after the timeout is in the database
 * but not in memory, and the client got an error (503) for it. The SQL implementation must cancel the request and roll
 * the transaction back when the signal aborts. If the database committed anyway, the memory does not have the change
 * until it loads from the database again, and a retry of the client writes a second row (each request makes new ids).
 * A numbered row (an export id, a zone version) is the exception: after a failed commit the caller reads the stored
 * number (`storedSequence`) before its next attempt, and the writer refuses a known number with other content.
 */
export async function commitBounded(changes: readonly TowerChange[]): Promise<void> {
  if (!changes.length) return
  const abort = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      abort.abort()
      reject(new CommitTimeoutError())
    }, COMMIT_TIMEOUT_MS)
    timer.unref?.()
  })
  const persistence = current
  // A synchronous throw of the implementation becomes a rejection.
  const commit = (async () => persistence.commit(changes, { signal: abort.signal }))()
  // A late rejection after the timeout is not an unhandled rejection.
  commit.catch(() => undefined)
  try {
    await Promise.race([commit, timeout])
  }
  finally {
    clearTimeout(timer)
  }
}

/**
 * Runs a read of the persistence of this process and waits at most `COMMIT_TIMEOUT_MS`, like `commitBounded`. On the
 * timeout it aborts the signal of the read and rejects with `CommitTimeoutError`.
 */
export async function readBounded<T>(read: (persistence: TowerPersistence, options: TowerCommitOptions) => Promise<T>): Promise<T> {
  const abort = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      abort.abort()
      reject(new CommitTimeoutError())
    }, COMMIT_TIMEOUT_MS)
    timer.unref?.()
  })
  const persistence = current
  const pending = (async () => read(persistence, { signal: abort.signal }))()
  pending.catch(() => undefined)
  try {
    return await Promise.race([pending, timeout])
  }
  finally {
    clearTimeout(timer)
  }
}

/** The persistence of this server process. */
export function towerPersistence(): TowerPersistence {
  return current
}

/** Sets the persistence (the SQL implementation at boot, a test double in tests). `null` goes back to `nullPersistence`. */
export function setTowerPersistence(next: TowerPersistence | null): void {
  current = next ?? nullPersistence
}

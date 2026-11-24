// Persistence port of the Ola 1 layer (plan of the SQL Server integration, section 2.1). The in-memory store stays the
// read model. Every DURABLE change goes through one typed record (`Ola1Change`), and `Ola1Persistence.commit` writes a
// list of them as one unit (one transaction in the SQL implementation). This folder has no database code: the default
// implementation keeps nothing (`nullPersistence`), as before (ADR 0013).
//
// Two write rules:
// 1. Edge data (seed and live ingestion): the store APPLIES first and notes the change in its journal
//    (`Ola1Store.drainChanges()`); the caller then commits the journal (edge/runtime.ts, persistence/journal.ts).
// 2. User actions: the handler COMMITS first and applies after (`commitChanges()` in utils/ola1-data.ts). A failed commit
//    changes nothing in memory. An action and its audit entry go in the same commit.
//
// Durable vs ephemeral (plan section 2.2): presence, latest telemetry, PTZ positions, PTZ locks, live sessions, SSE,
// pending commands and quotas are NOT changes: they stay in memory only.
//
// Each change carries the whole row-shaped data that a writer needs: it never reads the memory again. Instants are
// ISO-8601 UTC strings; ids are the ids of the memory, unchanged.
import type { Health, Inventory } from '@gchub/edge-contract'
import type { DatasetBucket, DatasetZone } from '../../shared/ola1-compute'
import type { FindingReview, Incident, Maintenance, TelemetrySample, TraceEntry, UserRef } from '../../shared/ola1'
import type { EventRule, Zone, ZoneDelivery, ZoneVersion } from '../../shared/ola1-config'
import type { Report, ReportSchedule } from '../../shared/ola1-reports'
import type { DataSource, EvidenceExpectation, KnownUser, StoredAudit, StoredFinding, StoredIncident, StoredOutage } from '../store/store'
import type { AuditEntry } from '../utils/ola1-data'

type EvidenceKind = 'thumbnail' | 'clip'

// ---------------------------------------------------------------- changes of the store (edge data, apply then persist)

/** The inventory of a point, and every zone of that point that the store keeps after it (current and still used). */
export interface InventorySetChange { kind: 'inventory.set', pointId: string, source: DataSource, at: string, data: Inventory, zones: DatasetZone[] }
export interface FindingAddedChange { kind: 'finding.added', finding: StoredFinding }
/** The end of a live event, reported by the edge. */
export interface FindingClosedChange { kind: 'finding.closed', findingId: string, closedAt: string }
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
  period: { start: string, end: string, observations: number, compliant: number, noHelmet: number, noVest: number, dataGap: boolean, condition: DatasetBucket['condition'], source: DataSource }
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
export interface SeedInfoChange { kind: 'seed.info', now: string, windowDays: number, loadedAt: string, counts: Record<string, { loaded: number, invalid: number }> }
/** A known user (seed actor or user with a session) after a material change. */
export interface KnownUserNotedChange { kind: 'known-user.noted', user: KnownUser }
export interface SnapshotReceiptChange { kind: 'snapshot.receipt', cameraId: string, at: string }
/** The newest verified snapshot file of a camera (the file stays on disk; only its path is durable). */
export interface SnapshotStoredChange { kind: 'snapshot.stored', cameraId: string, file: string, at: string }
export interface SnapshotScheduleChange { kind: 'snapshot.schedule', since: string, periodMs: number }

export type Ola1StoreChange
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
export interface PreservedAddedChange { kind: 'preserved.added', findingId: string }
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

// Placeholders for the next task (T5): zones, event rules, report schedules and on-demand reports still change
// `Ola1State` directly (utils/ola1-config.ts, utils/ola1-reports.ts). `applyStateChange` refuses them until then.
/** The whole zone state of one point after a change (draft, published version, history and snapshots). */
export interface ZonesPointSetChange {
  kind: 'zones.point.set'
  pointId: string
  published: Zone[]
  draft: Zone[] | null
  draftBy: UserRef | null
  versions: ZoneVersion[]
  snapshots: { version: number, zones: Zone[] }[]
  delivery: ZoneDelivery | null
}
export interface EventRuleSetChange { kind: 'event-rule.set', rule: EventRule }
export interface ReportScheduleSetChange { kind: 'report-schedule.set', since: string, schedule: ReportSchedule }
export interface ReportAddedChange { kind: 'report.added', report: Report }

export type Ola1StateChange
  = | ReviewSetChange
    | TraceAddedChange
    | PreservedAddedChange
    | IncidentAddedChange
    | IncidentUpdatedChange
    | AuditAddedChange
    | ScopeSetChange
    | ExportSequenceChange
    | ZoneDeliveryChange
    | ZonesPointSetChange
    | EventRuleSetChange
    | ReportScheduleSetChange
    | ReportAddedChange

export type Ola1Change = Ola1StoreChange | Ola1StateChange
export type Ola1ChangeKind = Ola1Change['kind']

// ---------------------------------------------------------------- the port

export interface Ola1Persistence {
  /**
   * Writes every change as one unit (one transaction later), in order. Rejects when nothing was written. An empty list
   * resolves without work.
   */
  commit: (changes: readonly Ola1Change[]) => Promise<void>
}

/** Keeps nothing (no database, ADR 0013). The default. */
export const nullPersistence: Ola1Persistence = {
  commit: async () => undefined,
}

export interface RecordingPersistence extends Ola1Persistence {
  /** One entry per successful `commit` call, with a copy of its list. */
  readonly commits: Ola1Change[][]
  /** True: the next calls reject (nothing is recorded). */
  fail: boolean
  /** Every committed change, in order. */
  changes: () => Ola1Change[]
}

/** Test helper: keeps what was committed in memory, and can be told to fail. It has no access to the store or the state. */
export function recordingPersistence(): RecordingPersistence {
  const commits: Ola1Change[][] = []
  const persistence: RecordingPersistence = {
    commits,
    fail: false,
    commit: async (changes) => {
      if (persistence.fail) throw new Error('persistence_failed')
      if (changes.length) commits.push([...changes])
    },
    changes: () => commits.flat(),
  }
  return persistence
}

let current: Ola1Persistence = nullPersistence

/** The persistence of this server process. */
export function ola1Persistence(): Ola1Persistence {
  return current
}

/** Sets the persistence (the SQL implementation at boot, a recording one in tests). `null` goes back to `nullPersistence`. */
export function setOla1Persistence(next: Ola1Persistence | null): void {
  current = next ?? nullPersistence
}

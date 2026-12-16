// Writers of the SQL persistence (ADR 0025 section 3): one writer per change kind, all inside the transaction of one
// commit. `writeChanges` sorts the changes of a commit into a plan with an exhaustive switch (a new change kind fails
// the typecheck), then runs the plan in an order that respects the foreign keys.
//
// Idempotency (ADR 0025 section 3.5): every writer is safe to run twice with the same changes (a redelivered MQTT
// message, a retried commit). Strategy, chosen over MERGE (which has known race and trigger pitfalls in SQL Server):
// inside the transaction, SELECT the natural keys of the batch that already exist, UPDATE those rows (upsert) or leave
// them (insert only when missing), then INSERT the missing rows in multi-row statements. This is safe because there is
// ONE writer process (ADR 0025 section 2.3) and every write of that process runs one commit at a time per kind of data
// (the ingest chain is serial, the user actions are queued per object); the primary keys and unique indexes stay the
// safety net: a second writer would get a key violation and a rollback, never a duplicate.
// Rows whose key is a number that the memory gives out (an export id, a zone version) and the first-wins rows (a
// decision, a preservation) are compared instead: the same row again is a no-op, another row with the same key is an
// `TowerWriteConflictError` (the number was used by a commit that the memory does not know).
//
// Ordering inside a commit: the plan keeps the order of the changes of each kind. Two kinds that touch the same row
// run in the order of the phases below (an `added` always before its `closed` or `updated`); the zone changes, which
// all touch the draft, run in their original order.
//
// Parameters only: Kysely sends every value as a parameter. SQL Server takes at most 2100 parameters per request, so
// multi-row statements are cut in chunks of `PARAMETER_BUDGET` values.
import type { AbortableQueryOptions, Kysely } from 'kysely'
import type { Database, Insertable, TableName } from './database'
import type { Maintenance } from '../../../shared/tower'
import type { Report } from '../../../shared/tower-reports'
import type { KnownUser, StoredIncident, StoredOutage } from '../../store/store'
import type { AuditEntry } from '../../utils/tower-data'
import { defaultEventRules } from '../../utils/tower-data'
import type {
  BucketUpsertChange,
  EventRuleSetChange,
  EvidenceRecordChange,
  ExportSequenceChange,
  FindingAddedChange,
  FindingClosedChange,
  FindingEvidenceChange,
  HealthAddedChange,
  IncidentUpdatedChange,
  InventorySetChange,
  TowerChange,
  OutageClosedChange,
  PreservedAddedChange,
  ReleaseProgressChange,
  ReleasePublishedChange,
  ReportScheduleSetChange,
  ReviewSetChange,
  SampleUpsertChange,
  SeedInfoChange,
  SnapshotReceiptChange,
  SnapshotStoredChange,
  TraceAddedChange,
  ZoneDeliveryChange,
  ZonesDraftDroppedChange,
  ZonesDraftSetChange,
  ZonesPublishedChange,
} from '../port'
import {
  appUserRow,
  atParam,
  auditRow,
  cameraRows,
  eventRuleRow,
  evidenceRows,
  exportRow,
  findingRow,
  healthRow,
  incidentRow,
  instant,
  maintenanceRow,
  observationRow,
  TowerPersistenceDataError,
  outageRow,
  pointRow,
  preservationRow,
  receiptRow,
  releaseRow,
  reportRow,
  reviewRow,
  sampleRow,
  scheduleVersionRow,
  scopeRows,
  seedImportRow,
  seedPreservationRow,
  snapshotRow,
  traceRow,
  zoneDraftRow,
  zoneRows,
  zoneVersionRow,
} from './rows'

/** Values per statement. SQL Server refuses more than 2100 parameters in one request; the margin covers Kysely. */
export const PARAMETER_BUDGET = 2000

/** A first-wins rule refused the change (a second decision or preservation of a finding). Nothing of the commit is written. */
export class TowerWriteConflictError extends TowerPersistenceDataError {
  constructor(what: string) {
    super(`conflict_${what}`)
    this.name = 'TowerWriteConflictError'
  }
}

export interface WriteOptions {
  /** Abort signal of the commit: every statement gets it, and an in-flight statement is cancelled on the server. */
  signal?: AbortSignal
  /** Folder of the evidence and snapshot files (`NUXT_TOWER_EDGE_EVIDENCE_DIR`). The rows keep paths relative to it. */
  evidenceDir: string | null
  /**
   * `source` of the rows whose change carries none (`sample.upsert`): `seed` for a seed import, `live` otherwise.
   */
  origin: 'seed' | 'live'
  /** Time of the commit (ISO), for the `updated_at` columns that no change carries. */
  nowIso: string
}

interface Context {
  db: Kysely<Database>
  query: AbortableQueryOptions
  options: WriteOptions
}

type Values = Record<string, unknown>
/**
 * The same connection without the column types: the generic helpers below take the table name and the key columns as
 * typed literals of the code (never input) and the rows as typed inserts, then use this view to build the statements.
 */
type LooseDb = Kysely<Record<string, Values>>
const loose = (ctx: Context): LooseDb => ctx.db as unknown as LooseDb

const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** One value of a natural key, in one form for the memory and the database (instants, upper-case GUIDs, booleans). */
export function keyValue(value: unknown): string {
  if (value === null || value === undefined) return '\u0000'
  if (value instanceof Date) return value.toISOString()
  if (typeof value === 'string') {
    if (ISO_INSTANT.test(value)) return new Date(value).toISOString()
    if (GUID.test(value)) return value.toLowerCase()
    return value
  }
  return String(value)
}

export const keyText = (values: readonly unknown[]): string => values.map(keyValue).join('\u0001')
const keyOf = (row: Values, key: readonly string[]) => keyText(key.map(k => row[k]))

/** Cuts a list of rows so that each statement stays under the parameter budget. */
export function chunkRows<T>(rows: readonly T[], valuesPerRow: number, budget = PARAMETER_BUDGET): T[][] {
  const size = Math.max(1, Math.floor(budget / Math.max(1, valuesPerRow)))
  const out: T[][] = []
  for (let i = 0; i < rows.length; i += size) out.push(rows.slice(i, i + size))
  return out
}

/** One row per key: the last one (an upsert: the last write wins) or the first one (insert when missing). */
export function dedupeRows<T extends Values>(rows: readonly T[], key: readonly string[], keep: 'first' | 'last'): T[] {
  const byKey = new Map<string, T>()
  for (const row of rows) {
    const k = keyOf(row, key)
    if (keep === 'last' || !byKey.has(k)) byKey.set(k, row)
  }
  return [...byKey.values()]
}

/**
 * The natural keys of `rows` that the table already has. The SQL filter is a superset that stays sargable (each key
 * column IN its values of the chunk, or NULL); the exact match is the comparison of the normalized keys in code.
 */
async function existingKeys(ctx: Context, table: TableName, key: readonly string[], rows: readonly Values[]): Promise<Set<string>> {
  const found = new Set<string>()
  if (!rows.length || !key.length) return found
  for (const chunk of chunkRows(rows, key.length)) {
    const query = loose(ctx).selectFrom(table).select([...key]).where(eb => eb.and(key.map((k) => {
      const values = [...new Map(chunk.filter(r => r[k] !== null).map(r => [keyValue(r[k]), r[k]])).values()]
      const hasNull = chunk.some(r => r[k] === null)
      const terms = [...(values.length ? [eb(k, 'in', values)] : []), ...(hasNull ? [eb(k, 'is', null)] : [])]
      return eb.or(terms)
    })))
    const wanted = new Set(chunk.map(r => keyOf(r, key)))
    for (const row of await query.execute(ctx.query)) {
      const k = keyOf(row, key)
      if (wanted.has(k)) found.add(k)
    }
  }
  return found
}

async function insertRows(ctx: Context, table: TableName, rows: readonly Values[]): Promise<void> {
  const columns = rows[0] ? Object.keys(rows[0]).length : 0
  for (const chunk of chunkRows(rows, columns)) await loose(ctx).insertInto(table).values(chunk).execute(ctx.query)
}

/**
 * Writes rows by their natural key. `insert-missing`: a row whose key exists is left as it is (insert only tables,
 * immutable records). `upsert`: a row whose key exists is updated (the last write wins). Returns the counts.
 */
async function writeRows<T extends TableName>(
  ctx: Context,
  table: T,
  columns: readonly (keyof Database[T] & string)[],
  input: readonly Insertable<T>[],
  mode: 'insert-missing' | 'upsert',
): Promise<{ inserted: number, updated: number }> {
  const key: readonly string[] = columns
  const rows = dedupeRows(input as readonly Values[], key, mode === 'upsert' ? 'last' : 'first')
  if (!rows.length) return { inserted: 0, updated: 0 }
  const existing = await existingKeys(ctx, table, key, rows)
  const missing = rows.filter(r => !existing.has(keyOf(r, key)))
  let updated = 0
  if (mode === 'upsert') {
    for (const row of rows) {
      if (!existing.has(keyOf(row, key))) continue
      const set = Object.fromEntries(Object.entries(row).filter(([column]) => !key.includes(column)))
      await loose(ctx).updateTable(table as string).set(set)
        .where(eb => eb.and(key.map(k => (row[k] === null ? eb(k, 'is', null) : eb(k, '=', row[k])))))
        .execute(ctx.query)
      updated++
    }
  }
  await insertRows(ctx, table, missing)
  return { inserted: missing.length, updated }
}

// ---------------------------------------------------------------- the plan of one commit

type ZoneChange = ZoneDeliveryChange | ZonesDraftSetChange | ZonesDraftDroppedChange | ZonesPublishedChange

interface Plan {
  inventories: InventorySetChange[]
  findings: FindingAddedChange[]
  closed: FindingClosedChange[]
  findingEvidence: FindingEvidenceChange[]
  evidenceRecords: EvidenceRecordChange[]
  observations: BucketUpsertChange[]
  outages: StoredOutage[]
  outagesClosed: OutageClosedChange[]
  health: HealthAddedChange[]
  samples: SampleUpsertChange[]
  maintenance: Maintenance[]
  incidents: { incident: StoredIncident, healthKey: string | null, source: 'seed' | 'user' | 'live' }[]
  incidentUpdates: IncidentUpdatedChange[]
  audit: { entry: AuditEntry, source: 'seed' | 'user' }[]
  scopes: { sub: string, scope: 'all' | readonly string[], source: 'seed' | 'user' }[]
  users: KnownUser[]
  receipts: SnapshotReceiptChange[]
  snapshots: SnapshotStoredChange[]
  reviews: ReviewSetChange[]
  preserved: PreservedAddedChange[]
  traces: TraceAddedChange[]
  zones: ZoneChange[]
  rules: EventRuleSetChange[]
  schedules: ReportScheduleSetChange[]
  reports: Report[]
  exportSequences: ExportSequenceChange[]
  seedInfo: SeedInfoChange[]
  /** Releases of the edge and their progress, in their original order (a release before its progress). */
  releases: (ReleasePublishedChange | ReleaseProgressChange)[]
}

const emptyPlan = (): Plan => ({
  inventories: [], findings: [], closed: [], findingEvidence: [], evidenceRecords: [], observations: [], outages: [], outagesClosed: [],
  health: [], samples: [], maintenance: [], incidents: [], incidentUpdates: [], audit: [], scopes: [], users: [], receipts: [],
  snapshots: [], reviews: [], preserved: [], traces: [], zones: [], rules: [], schedules: [], reports: [], exportSequences: [], seedInfo: [], releases: [],
})

/** The writer of each change kind. Exhaustive: a new kind of `TowerChange` without a case fails the typecheck. */
export function planChanges(changes: readonly TowerChange[]): Plan {
  const plan = emptyPlan()
  for (const change of changes) {
    switch (change.kind) {
      case 'inventory.set': plan.inventories.push(change)
        break
      case 'finding.added': plan.findings.push(change)
        break
      case 'finding.closed': plan.closed.push(change)
        break
      case 'finding.evidence': plan.findingEvidence.push(change)
        break
      case 'evidence.record': plan.evidenceRecords.push(change)
        break
      case 'bucket.upsert': plan.observations.push(change)
        break
      case 'outage.added': plan.outages.push(change.outage)
        break
      case 'outage.closed': plan.outagesClosed.push(change)
        break
      case 'health.added': plan.health.push(change)
        break
      case 'sample.upsert': plan.samples.push(change)
        break
      case 'maintenance.added': plan.maintenance.push(change.maintenance)
        break
      case 'seed.incident.added': plan.incidents.push({ incident: change.incident, healthKey: null, source: 'seed' })
        break
      case 'incident.added': plan.incidents.push({ incident: change.incident, healthKey: change.healthKey, source: change.healthKey === null ? 'user' : 'live' })
        break
      case 'incident.updated': plan.incidentUpdates.push(change)
        break
      case 'seed.audit.added': plan.audit.push({ entry: change.entry, source: 'seed' })
        break
      case 'audit.added': plan.audit.push({ entry: change.entry, source: 'user' })
        break
      case 'seed.scope.set': plan.scopes.push({ sub: change.sub, scope: change.scope, source: 'seed' })
        break
      case 'scope.set': plan.scopes.push({ sub: change.sub, scope: change.scope, source: 'user' })
        break
      case 'known-user.noted': plan.users.push(change.user)
        break
      case 'snapshot.receipt': plan.receipts.push(change)
        break
      case 'snapshot.stored': plan.snapshots.push(change)
        break
      case 'snapshot.schedule':
        // Ephemeral (data model 9.2 and 10): the schedule starts again with the process. No table.
        break
      case 'review.set': plan.reviews.push(change)
        break
      case 'preserved.added': plan.preserved.push(change)
        break
      case 'trace.added': plan.traces.push(change)
        break
      case 'zone.delivery':
      case 'zones.draft.set':
      case 'zones.draft.dropped':
      case 'zones.published': plan.zones.push(change)
        break
      case 'event-rule.set': plan.rules.push(change)
        break
      case 'report-schedule.set': plan.schedules.push(change)
        break
      case 'report.added': plan.reports.push(change.report)
        break
      case 'export.sequence': plan.exportSequences.push(change)
        break
      case 'seed.info': plan.seedInfo.push(change)
        break
      case 'release.published':
      case 'release.progress': plan.releases.push(change)
        break
      default: {
        const unknown: never = change
        throw new Error(`unknown change kind: ${(unknown as { kind: string }).kind}`)
      }
    }
  }
  return plan
}

// ---------------------------------------------------------------- writers

async function writeInventory(ctx: Context, change: InventorySetChange): Promise<void> {
  const db = ctx.db
  const known = await db.selectFrom('tower.point').select('source').where('point_id', '=', change.pointId).executeTakeFirst(ctx.query)
  // Same rule as `setInventory`: a seed inventory never replaces a live one.
  if (known?.source === 'live' && change.source === 'seed') return
  const point = pointRow(change)
  if (known) {
    const { point_id: _id, ...set } = point
    await db.updateTable('tower.point').set(set).where('point_id', '=', change.pointId).execute(ctx.query)
  }
  else await db.insertInto('tower.point').values(point).execute(ctx.query)
  const cameras = cameraRows(change)
  await writeRows(ctx, 'tower.camera', ['camera_id'], cameras, 'upsert')
  // A camera or zone that the inventory no longer lists keeps its row (an older finding uses it), marked as gone.
  let goneCameras = db.updateTable('tower.camera').set({ in_inventory: false }).where('point_id', '=', change.pointId)
  if (cameras.length) goneCameras = goneCameras.where('camera_id', 'not in', cameras.map(c => c.camera_id))
  await goneCameras.execute(ctx.query)
  await writeRows(ctx, 'tower.zone', ['zone_id'], zoneRows(change), 'upsert')
  const current = change.data.zones.map(z => z.zoneId)
  let goneZones = db.updateTable('tower.zone').set({ in_inventory: false }).where('point_id', '=', change.pointId)
  if (current.length) goneZones = goneZones.where('zone_id', 'not in', current)
  await goneZones.execute(ctx.query)
}

async function writeFindings(ctx: Context, added: readonly FindingAddedChange[]): Promise<void> {
  if (!added.length) return
  await writeRows(ctx, 'tower.finding', ['finding_id'], added.map(a => findingRow(a.finding, a.eventId)), 'insert-missing')
  const findings = added.map(a => a.finding)
  // The history of the seed carries its decision and its preservation in the finding (`StoredFinding.review`).
  const reviews = findings.flatMap(f => reviewRow(f.id, f.review, 'seed') ?? [])
  await writeRows(ctx, 'tower.finding_review', ['finding_id'], reviews, 'insert-missing')
  const preservations = findings.flatMap(f => seedPreservationRow(f) ?? [])
  await writeRows(ctx, 'tower.finding_preservation', ['finding_id'], preservations, 'insert-missing')
}

async function writeFindingUpdates(ctx: Context, plan: Plan): Promise<void> {
  for (const change of plan.closed) {
    await ctx.db.updateTable('tower.finding').set({ closed_at: instant(change.closedAt), path: change.path && change.path.length > 0 ? JSON.stringify(change.path) : null }).where('finding_id', '=', change.findingId).where('closed_at', 'is', null).execute(ctx.query)
  }
  for (const change of plan.findingEvidence) {
    await ctx.db.updateTable('tower.finding').set({
      boxes: JSON.stringify(change.evidence.boxes),
      clip_seconds: change.evidence.clipSeconds,
      evidence_complete: change.evidence.complete,
      frame_width: change.frame?.width ?? null,
      frame_height: change.frame?.height ?? null,
    }).where('finding_id', '=', change.findingId).execute(ctx.query)
  }
}

/** A record change is the whole record of a finding: its rows are upserted and the kinds it no longer names go. */
async function writeEvidenceRecords(ctx: Context, changes: readonly EvidenceRecordChange[]): Promise<void> {
  if (!changes.length) return
  const last = new Map<string, EvidenceRecordChange>()
  for (const change of changes) last.set(change.findingId, change)
  const rows = []
  const absent: { finding_id: string, kind: string }[] = []
  for (const change of last.values()) {
    const out = evidenceRows(change, ctx.options.evidenceDir)
    rows.push(...out.rows)
    absent.push(...out.absent.map(kind => ({ finding_id: change.findingId, kind })))
  }
  const key = ['finding_id', 'kind'] as const
  const existing = await existingKeys(ctx, 'tower.finding_evidence', key, absent)
  for (const gone of absent) {
    if (!existing.has(keyOf(gone, key))) continue
    await ctx.db.deleteFrom('tower.finding_evidence').where('finding_id', '=', gone.finding_id).where('kind', '=', gone.kind).execute(ctx.query)
  }
  await writeRows(ctx, 'tower.finding_evidence', key, rows, 'upsert')
}

async function writeOutages(ctx: Context, plan: Plan): Promise<void> {
  await writeRows(ctx, 'tower.outage', ['outage_id'], plan.outages.map(outageRow), 'insert-missing')
  for (const change of plan.outagesClosed) {
    await ctx.db.updateTable('tower.outage').set({ end_at: instant(change.end) }).where('outage_id', '=', change.outageId).where('end_at', 'is', null).execute(ctx.query)
  }
}

/** Live health: key = CloudEvent id. Seed health has no id: key = the whole line (point, component, camera, time, status). */
async function writeHealth(ctx: Context, changes: readonly HealthAddedChange[]): Promise<void> {
  const rows = changes.map(healthRow)
  await writeRows(ctx, 'tower.health_event', ['event_id'], rows.filter(r => r.event_id !== null), 'insert-missing')
  await writeRows(ctx, 'tower.health_event', ['point_id', 'component', 'camera_id', 'observed_at', 'status', 'source'], rows.filter(r => r.event_id === null), 'insert-missing')
}

async function writeIncidents(ctx: Context, plan: Plan): Promise<void> {
  await writeRows(ctx, 'tower.incident', ['incident_id'], plan.incidents.map(i => incidentRow(i.incident, i.healthKey, i.source)), 'insert-missing')
  for (const change of plan.incidentUpdates) {
    await ctx.db.updateTable('tower.incident').set({ status: change.status, resolved_at: change.resolvedAt === null ? null : instant(change.resolvedAt) }).where('incident_id', '=', change.incidentId).execute(ctx.query)
  }
}

/** Insert only (`DENY UPDATE, DELETE`): an entry whose id exists is never written again. The export register goes with it. */
async function writeAudit(ctx: Context, entries: Plan['audit']): Promise<void> {
  await writeRows(ctx, 'tower.audit_entry', ['audit_id'], entries.map(e => auditRow(e.entry, e.source)), 'insert-missing')
  await writeExports(ctx, entries.flatMap(e => (e.source === 'user' ? exportRow(e.entry) ?? [] : [])))
}

/**
 * The export register (insert only). An export id is given once: a row with the same id and the same audit entry,
 * verification code and finding is a retried commit (no-op); a row with other content is a conflict. It happens when a
 * commit timed out on the client but committed on the server, and the memory numbered the next export with the same id.
 */
async function writeExports(ctx: Context, rows: readonly Insertable<'tower.evidence_export'>[]): Promise<void> {
  const byId = new Map<string, Insertable<'tower.evidence_export'>>()
  for (const row of rows) if (!byId.has(row.export_id)) byId.set(row.export_id, row)
  for (const row of byId.values()) {
    const known = await ctx.db.selectFrom('tower.evidence_export').select(['audit_id', 'verification_code', 'finding_id']).where('export_id', '=', row.export_id).executeTakeFirst(ctx.query)
    if (!known) await ctx.db.insertInto('tower.evidence_export').values(row).execute(ctx.query)
    else if (keyText([known.audit_id, known.verification_code, known.finding_id]) !== keyText([row.audit_id, row.verification_code, row.finding_id])) throw new TowerWriteConflictError('evidence_export')
  }
}

/**
 * Zone versions of a publication (insert only per point and version). The same version again with the same zones,
 * author and publication time is a retried commit (no-op); other content is a conflict (see `writeExports`).
 */
async function writeZoneVersions(ctx: Context, rows: readonly Insertable<'tower.zone_version'>[]): Promise<void> {
  for (const row of rows) {
    const known = await ctx.db.selectFrom('tower.zone_version').select(['zones', 'by_sub', 'published_at']).where('point_id', '=', row.point_id).where('version', '=', row.version).executeTakeFirst(ctx.query)
    if (!known) await ctx.db.insertInto('tower.zone_version').values(row).execute(ctx.query)
    else if (keyText([known.zones, known.by_sub, known.published_at]) !== keyText([row.zones ?? null, row.by_sub, row.published_at ?? null])) throw new TowerWriteConflictError('zone_version')
  }
}

/**
 * Releases of the edge (ADR 0028). A release is insert only: the same release again (same id, point, sequence,
 * versions, author and time) is a retried commit (no-op); other content with the same id, or another release with the
 * same point and sequence, is a conflict (the sequence was used by a commit that the memory does not know, see
 * `writeExports`). A progress updates the status columns of its release.
 */
async function writeReleases(ctx: Context, changes: Plan['releases']): Promise<void> {
  const db = ctx.db
  for (const change of changes) {
    if (change.kind === 'release.progress') {
      await db.updateTable('tower.edge_release')
        .set({ status: change.status, phase: change.phase, progress_pct: change.progressPct, error_code: change.errorCode, updated_at: instant(change.at) })
        .where('release_id', '=', change.releaseId).where('point_id', '=', change.pointId).execute(ctx.query)
      continue
    }
    const row = releaseRow(change.release)
    const known = await db.selectFrom('tower.edge_release').select(['release_id', 'sequence', 'software_version', 'model_version', 'by_sub', 'published_at'])
      .where('point_id', '=', row.point_id).where(eb => eb.or([eb('release_id', '=', row.release_id), eb('sequence', '=', row.sequence)])).execute(ctx.query)
    if (!known.length) {
      await db.insertInto('tower.edge_release').values(row).execute(ctx.query)
      continue
    }
    const same = known.length === 1 && keyText([known[0]!.release_id, known[0]!.sequence, known[0]!.software_version, known[0]!.model_version, known[0]!.by_sub, known[0]!.published_at])
      === keyText([row.release_id, row.sequence, row.software_version, row.model_version, row.by_sub, row.published_at])
    if (!same) throw new TowerWriteConflictError('edge_release')
  }
}

/** A scope is the scope row and its point rows. `user` and `seed` keep separate rows (`pointScope()` order). */
async function writeScopes(ctx: Context, scopes: Plan['scopes']): Promise<void> {
  for (const s of scopes) {
    const rows = scopeRows(s.sub, s.scope, s.source, ctx.options.nowIso)
    await ctx.db.deleteFrom('tower.user_scope_point').where('sub', '=', s.sub).where('source', '=', s.source).execute(ctx.query)
    await writeRows(ctx, 'tower.user_scope', ['sub', 'source'], [rows.scope], 'upsert')
    await insertRows(ctx, 'tower.user_scope_point', rows.points)
  }
}

/** First decision wins (decision.post.ts). The same decision again is a no-op (a retried commit); another one is a conflict. */
async function writeReviews(ctx: Context, changes: readonly ReviewSetChange[]): Promise<void> {
  for (const change of changes) {
    const row = reviewRow(change.findingId, change.review, 'user')
    if (!row) continue
    const known = await ctx.db.selectFrom('tower.finding_review').select(['status', 'decided_at', 'decided_by_sub']).where('finding_id', '=', change.findingId).executeTakeFirst(ctx.query)
    if (!known) await ctx.db.insertInto('tower.finding_review').values(row).execute(ctx.query)
    else if (known.status !== row.status || known.decided_by_sub !== row.decided_by_sub || known.decided_at.toISOString() !== row.decided_at) throw new TowerWriteConflictError('finding_review')
  }
}

async function writePreserved(ctx: Context, changes: readonly PreservedAddedChange[]): Promise<void> {
  for (const change of changes) {
    const row = preservationRow(change, 'user')
    const known = await ctx.db.selectFrom('tower.finding_preservation').select(['at', 'by_sub']).where('finding_id', '=', change.findingId).executeTakeFirst(ctx.query)
    if (!known) await ctx.db.insertInto('tower.finding_preservation').values(row).execute(ctx.query)
    else if (known.by_sub !== row.by_sub || known.at.toISOString() !== row.at) throw new TowerWriteConflictError('finding_preservation')
  }
}

/** A trace step has no id: its natural key is the finding, the step, the time, the label and the actor. Row order = insertion order. */
async function writeTraces(ctx: Context, changes: readonly TraceAddedChange[]): Promise<void> {
  const key = ['finding_id', 'step', 'at', 'label', 'actor_kind', 'actor_sub'] as const
  for (const change of changes) await writeRows(ctx, 'tower.finding_trace', key, [traceRow(change.findingId, change.entry)], 'insert-missing')
}

async function writeZones(ctx: Context, changes: readonly ZoneChange[]): Promise<void> {
  const db = ctx.db
  for (const change of changes) {
    switch (change.kind) {
      case 'zone.delivery':
        if (change.versionStatus !== undefined) {
          await db.updateTable('tower.zone_version').set({ status: change.versionStatus }).where('point_id', '=', change.pointId).where('version', '=', change.version).execute(ctx.query)
        }
        if (change.delivery !== null) {
          await writeRows(ctx, 'tower.point_zone_state', ['point_id'], [{ point_id: change.pointId, delivery: change.delivery, updated_at: ctx.options.nowIso, source: 'live' }], 'upsert')
        }
        break
      case 'zones.draft.set':
        await writeRows(ctx, 'tower.zone_draft', ['point_id'], [zoneDraftRow(change, ctx.options.nowIso)], 'upsert')
        break
      case 'zones.draft.dropped':
        await db.deleteFrom('tower.zone_draft').where('point_id', '=', change.pointId).execute(ctx.query)
        break
      case 'zones.published': {
        const versions = [
          ...(change.baseline ? [zoneVersionRow(change.baseline.version, change.baseline.zones, 'system')] : []),
          zoneVersionRow(change.version, change.zones, 'user'),
        ]
        await writeZoneVersions(ctx, versions)
        if (change.droppedVersions.length) {
          await db.deleteFrom('tower.zone_version').where('point_id', '=', change.pointId).where('version', 'in', change.droppedVersions).execute(ctx.query)
        }
        await writeRows(ctx, 'tower.point_zone_state', ['point_id'], [{ point_id: change.pointId, delivery: change.delivery, updated_at: instant(change.version.publishedAt ?? ctx.options.nowIso), source: 'user' }], 'upsert')
        await db.deleteFrom('tower.zone_draft').where('point_id', '=', change.pointId).execute(ctx.query)
        break
      }
    }
  }
}

/**
 * The first change of a rule writes the whole list of the catalog first (the state copies the catalog then, see
 * `applyStateChange`), in the order of the catalog. A new rule goes last.
 */
async function writeRules(ctx: Context, changes: readonly EventRuleSetChange[]): Promise<void> {
  const db = ctx.db
  for (const change of changes) {
    const rows = await db.selectFrom('tower.event_rule').select(['rule_id', 'position']).execute(ctx.query)
    if (!rows.length) {
      const defaults = defaultEventRules().map((rule, position) => eventRuleRow(rule, position, ctx.options.nowIso))
      await insertRows(ctx, 'tower.event_rule', defaults)
      rows.push(...defaults.map(d => ({ rule_id: d.rule_id, position: d.position })))
    }
    const known = rows.find(r => r.rule_id === change.rule.id)
    const position = known?.position ?? Math.max(-1, ...rows.map(r => r.position)) + 1
    await writeRows(ctx, 'tower.event_rule', ['rule_id'], [eventRuleRow(change.rule, position, ctx.options.nowIso)], 'upsert')
  }
}

/** A save removes the versions it replaced (same cycle) or that the bound dropped, then upserts its own version (type, since). */
async function writeSchedules(ctx: Context, changes: readonly ReportScheduleSetChange[]): Promise<void> {
  for (const change of changes) {
    for (const gone of change.removed) {
      await ctx.db.deleteFrom('tower.report_schedule_version').where('report_type', '=', gone.type).where('since', '=', atParam(gone.since)).execute(ctx.query)
    }
    await writeRows(ctx, 'tower.report_schedule_version', ['report_type', 'since'], [scheduleVersionRow(change)], 'upsert')
  }
}

// ---------------------------------------------------------------- counters (data model 9.3)

const FINDING_CODE = /^H-(\d{1,6})$/
const INCIDENT_ID = /^INC-(\d{1,9})$/

/**
 * Moves a counter forward to `value`, never backward, in the transaction of the commit. The memory gives the numbers
 * out (single instance, ADR 0025 section 2.3); the counter keeps the highest number that a commit used, so a load
 * continues after it. The unique constraints (`finding.code`, `incident` key, `evidence_export (local_year, sequence)`)
 * are the safety net against a second allocator.
 */
async function bumpCounter(ctx: Context, name: 'finding' | 'incident' | 'export', scopeYear: number, value: number): Promise<void> {
  const known = await ctx.db.selectFrom('tower.counter').select('last_value').where('name', '=', name).where('scope_year', '=', scopeYear).executeTakeFirst(ctx.query)
  if (!known) {
    await ctx.db.insertInto('tower.counter').values({ name, scope_year: scopeYear, last_value: value }).execute(ctx.query)
    return
  }
  if (Number(known.last_value) >= value) return
  await ctx.db.updateTable('tower.counter').set({ last_value: value }).where('name', '=', name).where('scope_year', '=', scopeYear).where('last_value', '<', String(value)).execute(ctx.query)
}

/** The highest number of each counter that the plan uses (0: none). */
export function countersOf(plan: Pick<Plan, 'findings' | 'incidents' | 'exportSequences'>): { finding: number, incident: number, exports: Map<number, number> } {
  let finding = 0
  for (const { finding: f } of plan.findings) finding = Math.max(finding, Number(FINDING_CODE.exec(f.code)?.[1] ?? 0))
  let incident = 0
  for (const i of plan.incidents) incident = Math.max(incident, Number(INCIDENT_ID.exec(i.incident.id)?.[1] ?? 0))
  const exports = new Map<number, number>()
  for (const e of plan.exportSequences) exports.set(e.year, Math.max(exports.get(e.year) ?? 0, e.last))
  return { finding, incident, exports }
}

async function writeCounters(ctx: Context, plan: Plan): Promise<void> {
  const counters = countersOf(plan)
  if (counters.finding > 0) await bumpCounter(ctx, 'finding', 0, counters.finding)
  if (counters.incident > 0) await bumpCounter(ctx, 'incident', 0, counters.incident)
  for (const [year, last] of counters.exports) await bumpCounter(ctx, 'export', year, last)
}

// ---------------------------------------------------------------- one commit

/** Writes every change of one commit with `db` (the open transaction). Throws on the first failure: the caller rolls back. */
export async function writeChanges(db: Kysely<Database>, changes: readonly TowerChange[], options: WriteOptions): Promise<void> {
  const ctx: Context = { db, query: { signal: options.signal, inflightQueryAbortStrategy: 'cancel query' }, options }
  const plan = planChanges(changes)
  // Order of the foreign keys: points and zones, findings, their children; then the rest.
  for (const change of plan.inventories) await writeInventory(ctx, change)
  await writeFindings(ctx, plan.findings)
  await writeFindingUpdates(ctx, plan)
  await writeEvidenceRecords(ctx, plan.evidenceRecords)
  await writeRows(ctx, 'tower.observation_period', ['zone_id', 'period_start'], plan.observations.map(observationRow), 'upsert')
  await writeOutages(ctx, plan)
  await writeHealth(ctx, plan.health)
  await writeRows(ctx, 'tower.telemetry_sample', ['point_id', 'minute_start'], plan.samples.map(s => sampleRow(s.pointId, s.sample, ctx.options.origin)), 'upsert')
  await writeRows(ctx, 'tower.maintenance', ['maintenance_id'], plan.maintenance.map(maintenanceRow), 'insert-missing')
  await writeIncidents(ctx, plan)
  await writeRows(ctx, 'tower.app_user', ['sub'], plan.users.map(appUserRow), 'upsert')
  await writeAudit(ctx, plan.audit)
  await writeScopes(ctx, plan.scopes)
  await writeRows(ctx, 'tower.snapshot_receipt', ['camera_id', 'received_at'], plan.receipts.map(r => receiptRow(r.cameraId, r.at)), 'insert-missing')
  await writeRows(ctx, 'tower.camera_snapshot', ['camera_id'], plan.snapshots.map(s => snapshotRow(s.cameraId, s.file, s.at, ctx.options.evidenceDir)), 'upsert')
  await writeReviews(ctx, plan.reviews)
  await writePreserved(ctx, plan.preserved)
  await writeTraces(ctx, plan.traces)
  await writeZones(ctx, plan.zones)
  await writeRules(ctx, plan.rules)
  await writeSchedules(ctx, plan.schedules)
  await writeRows(ctx, 'tower.report_request', ['report_id'], plan.reports.map(reportRow), 'insert-missing')
  await writeReleases(ctx, plan.releases)
  await writeCounters(ctx, plan)
  await writeRows(ctx, 'tower.seed_import', ['import_id'], plan.seedInfo.map(seedImportRow), 'insert-missing')
}

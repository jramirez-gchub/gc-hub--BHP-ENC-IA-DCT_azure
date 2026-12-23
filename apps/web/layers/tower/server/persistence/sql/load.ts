// Load of the control tower read model from SQL Server (ADR 0025 section 9, data model 1.7): builds a NEW store and the durable
// part of the user state from the database, then `swapLoadedTower` puts both into the process in one synchronous step.
//
// Rules:
// - Window: 62 days back from `nowMs` (`LOAD_HISTORY_DAYS`, the history of the reports). Every collection keeps its
//   bound (`STORE_LIMITS` and the bounds of the user state), newest rows first when a table has more. The user audit
//   follows the policy of the ring instead (`auditRingOf`): evidence views never push out a configuration change.
// - Nothing is journaled: the store is filled inside `applyCommitted`, the state is built apart and never committed.
// - Every row passes its Zod decoder (rows.ts). A row that fails is skipped and counted; the load writes one log line
//   per table with the count (never a value) and never crashes.
// - What is derived and not stored is rebuilt: points and zone lists (`setInventory`), hour buckets
//   (`mergeObservations`), the presence of each point (`restorePresence`, the open automatic incidents by health key),
//   the counters of the memory (finding code, incident number, export sequence: the highest of the counter row and of
//   the ids in the tables, so a refused or late counter row never gives a number again), the known users.
// - An evidence or snapshot file that is missing on disk (or whose path leaves the folder) loads as "not stored".
import { lstat } from 'node:fs/promises'
import type { ExpressionBuilder, Kysely } from 'kysely'
import type { z } from 'zod'
import type { Incident, TraceEntry } from '../../../shared/tower'
import type { Zone, ZoneDelivery, ZoneVersion } from '../../../shared/tower-config'
import type { EdgeRelease } from '../../../shared/tower-releases'
import type { ReportSchedule } from '../../../shared/tower-reports'
import { restorePresence } from '../../store/seed'
import type { StoredFinding } from '../../store/store'
import { TowerStore, STORE_LIMITS, swapTowerStore } from '../../store/store'
import type { AuditEntry, AuditRingClass, TowerDurableState, ZoneStore } from '../../utils/tower-data'
import { AUDIT_EVIDENCE_VIEWS, AUDIT_MAX, auditRingOf, defaultSchedules, MAX_ON_DEMAND, MAX_RELEASES_PER_POINT } from '../../utils/tower-data'
import { emptyDurableState, replaceDurableState } from '../durable-state'
import type { Database } from './database'
import {
  absoluteStoredPath,
  atParam,
  appUserDecoder,
  auditDecoder,
  cameraSnapshotDecoder,
  counterDecoder,
  evidenceDecoder,
  evidenceRecordOf,
  eventRuleDecoder,
  findingDecoder,
  healthDecoder,
  incidentDecoder,
  maintenanceDecoder,
  observationDecoder,
  outageDecoder,
  pointDecoder,
  pointZoneStateDecoder,
  preservationDecoder,
  releaseDecoder,
  reportDecoder,
  reviewDecoder,
  sampleDecoder,
  scheduleVersionDecoder,
  seedAuditOf,
  seedImportDecoder,
  snapshotReceiptDecoder,
  stateIncidentOf,
  traceDecoder,
  userScopeDecoder,
  userScopePointDecoder,
  zoneDecoder,
  zoneDraftDecoder,
  zoneVersionDecoder,
} from './rows'
import type { EvidenceRowValue } from './rows'

/** Days of history that a load reads (`MAX_HISTORY_DAYS` of utils/tower-reports.ts, ADR 0025 section 9.4). */
export const LOAD_HISTORY_DAYS = 62
const DAY_MS = 86_400_000
/** Bounds of the user state (utils/tower-data.ts, edge/live.ts). */
const MAX_TRACE_PER_FINDING = 200
const MAX_STATE_INCIDENTS = 2000
/** Snapshot receipts: 2 days (store.ts, `RECEIPT_KEEP_MS`). */
const RECEIPT_KEEP_MS = 2 * DAY_MS

export interface LoadOptions {
  /** "Now" of the load (the store clock). The window ends here. */
  nowMs: number
  /** Folder of the evidence and snapshot files. Null: every stored file loads as "not stored". */
  evidenceDir?: string | null
  /** Tells whether a file exists (injected by the tests). Default: a regular file on disk. */
  fileExists?: (file: string) => Promise<boolean>
}

export interface LoadReport {
  /** Rows that entered the memory, per table. */
  loaded: Record<string, number>
  /** Rows refused by their decoder, per table. */
  invalid: Record<string, number>
  /** Stored evidence and snapshot files that are not on disk (they load as "not stored"). */
  missingFiles: number
  durationMs: number
}

export interface TowerLoaded {
  store: TowerStore
  state: TowerDurableState
  report: LoadReport
}

/** A regular file, not a symbolic link (a link inside the folder could point outside it). */
async function regularFile(file: string): Promise<boolean> {
  try {
    return (await lstat(file)).isFile()
  }
  catch {
    return false
  }
}

function log(action: string, data: Record<string, string | number>): void {
  console.info(JSON.stringify({ type: 'tower_persistence', action, ...data, at: new Date().toISOString() }))
}

interface Decoder<T> { safeParse: (input: unknown) => { success: true, data: T } | { success: false } }

/** Decodes the rows of a table. A refused row (or a decoder that returns null) is counted, never thrown. */
function decodeAll<T>(report: LoadReport, table: string, rows: readonly unknown[], decoder: Decoder<T | null>): T[] {
  const out: T[] = []
  for (const row of rows) {
    const parsed = decoder.safeParse(row)
    if (parsed.success && parsed.data !== null) out.push(parsed.data)
    else report.invalid[table] = (report.invalid[table] ?? 0) + 1
  }
  return out
}

const FINDING_CODE = /^H-(\d{1,6})$/
const INCIDENT_ID = /^INC-(\d{1,9})$/
const codeNumber = (code: string) => Number(FINDING_CODE.exec(code)?.[1] ?? 0)

/** SQL `LIKE` pattern of a prefix: the wildcards `%`, `_` and `[` are literal (`[x]`). */
const likePrefix = (prefix: string) => `${prefix.replace(/[%_[]/g, c => `[${c}]`)}%`

/**
 * The user audit that the ring keeps (`auditRingOf`, the policy of `trimAudit`): the newest entry, then the newest
 * `kept` entries, then the newest `denied` ones, then the newest evidence views, up to `AUDIT_MAX`. One query per class
 * (newest first, at most the room that is left), so about 5000 views never push out an older configuration change.
 * The SQL filter of each class comes from `AUDIT_EVIDENCE_VIEWS`; `auditRingOf` classifies the rows again in code.
 */
async function loadUserAudit(db: Kysely<Database>, report: LoadReport): Promise<AuditEntry[]> {
  const user = () => db.selectFrom('tower.audit_entry').selectAll().where('source', '=', 'user')
  const viewFilter = (eb: ExpressionBuilder<Database, 'tower.audit_entry'>) => eb.or([eb('action', 'like', likePrefix(AUDIT_EVIDENCE_VIEWS.prefix)), eb('action', 'in', [...AUDIT_EVIDENCE_VIEWS.actions])])
  const classQuery: Record<AuditRingClass, () => ReturnType<typeof user>> = {
    kept: () => user().where(eb => eb.not(viewFilter(eb))).where('result', '<>', 'denied'),
    denied: () => user().where(eb => eb.not(viewFilter(eb))).where('result', '=', 'denied'),
    view: () => user().where(viewFilter),
  }
  const rows = new Map<string, { seq: number, entry: AuditEntry }>()
  const add = (found: readonly { audit_seq: string }[]) => {
    for (const row of found) {
      const parsed = auditDecoder.safeParse(row)
      if (parsed.success) rows.set(parsed.data.entry.id, { seq: Number(row.audit_seq), entry: parsed.data.entry })
      else report.invalid.audit_entry = (report.invalid.audit_entry ?? 0) + 1
    }
  }
  add(await user().orderBy('audit_seq', 'desc').top(1).execute())
  for (const ringClass of ['kept', 'denied', 'view'] as const) {
    // The newest entry may be of this class too: one row more than the room.
    const room = AUDIT_MAX - rows.size + 1
    if (room <= 1) break
    add(await classQuery[ringClass]().orderBy('audit_seq', 'desc').top(room).execute())
  }
  const history = [...rows.values()].sort((a, b) => b.seq - a.seq).map(r => r.entry)
  return auditRingOf(history)
}

/** The highest number of an id in a list (`INC-0042`, `H-00042`): 0 when none matches. */
const highestOf = (ids: readonly string[], pattern: RegExp) => ids.reduce((top, id) => Math.max(top, Number(pattern.exec(id)?.[1] ?? 0)), 0)

/** Checks the stored files of the load, a few at a time. */
async function existingFiles(files: readonly string[], exists: (file: string) => Promise<boolean>): Promise<Set<string>> {
  const out = new Set<string>()
  const unique = [...new Set(files)]
  for (let i = 0; i < unique.length; i += 64) {
    const slice = unique.slice(i, i + 64)
    const results = await Promise.all(slice.map(file => exists(file).catch(() => false)))
    slice.forEach((file, index) => {
      if (results[index]) out.add(file)
    })
  }
  return out
}

/**
 * Builds a new store and the durable user state from the database. Reads with the app login (SELECT only). Never
 * journals and never writes. Rejects only when the database cannot be read; a bad row is skipped and counted.
 */
export async function loadTower(db: Kysely<Database>, options: LoadOptions): Promise<TowerLoaded> {
  const started = performance.now()
  const report: LoadReport = { loaded: {}, invalid: {}, missingFiles: 0, durationMs: 0 }
  const count = (table: string, n: number) => (report.loaded[table] = (report.loaded[table] ?? 0) + n)
  // Instants as ISO text parameters (`atParam`), never a `Date` (ADR 0025 section 5.4).
  const fromIso = atParam(new Date(options.nowMs - LOAD_HISTORY_DAYS * DAY_MS).toISOString())
  const evidenceDir = options.evidenceDir ?? null
  const exists = options.fileExists ?? regularFile
  const inWindow = () => db.selectFrom('tower.finding').select('finding_id').where('captured_at', '>=', fromIso)

  // ---------------------------------------------------------------- read
  const points = decodeAll(report, 'point', await db.selectFrom('tower.point').select(['point_id', 'inventory_doc', 'received_at', 'source']).orderBy('point_id').execute(), pointDecoder)
  const pointIds = points.map(p => p.data.pointId)
  const zones = decodeAll(report, 'zone', await db.selectFrom('tower.zone').selectAll().orderBy('zone_id').execute(), zoneDecoder)

  let findings: StoredFinding[] = []
  for (const pointId of pointIds) {
    // Newest `findingsPerPoint` of the window, per point (the bound of the store).
    const rows = await db.selectFrom('tower.finding').selectAll().where('point_id', '=', pointId).where('captured_at', '>=', fromIso)
      .orderBy('captured_at', 'desc').top(STORE_LIMITS.findingsPerPoint).execute()
    findings.push(...decodeAll(report, 'finding', rows, findingDecoder))
  }
  // The memory order: code order (the seed gives codes in capture order, the ingestion in arrival order).
  findings = findings.sort((a, b) => codeNumber(a.code) - codeNumber(b.code))
  const findingIds = new Set(findings.map(f => f.id))
  const ofLoaded = <T extends { findingId: string }>(items: T[]) => items.filter(i => findingIds.has(i.findingId))

  const reviews = ofLoaded(decodeAll(report, 'finding_review', await db.selectFrom('tower.finding_review').selectAll().where('finding_id', 'in', inWindow()).execute(), reviewDecoder))
  const preservations = ofLoaded(decodeAll(report, 'finding_preservation', await db.selectFrom('tower.finding_preservation').selectAll().where('finding_id', 'in', inWindow()).execute(), preservationDecoder))
  const evidenceRows = decodeAll(report, 'finding_evidence', await db.selectFrom('tower.finding_evidence').selectAll().where('finding_id', 'in', inWindow()).execute(), evidenceDecoder)
    .filter(r => findingIds.has(r.finding_id))
  const traces = ofLoaded(decodeAll(report, 'finding_trace', await db.selectFrom('tower.finding_trace').selectAll().where('finding_id', 'in', inWindow()).orderBy('trace_id').execute(), traceDecoder))

  const observations: z.output<typeof observationDecoder>[] = []
  for (const pointId of pointIds) {
    const rows = await db.selectFrom('tower.observation_period').selectAll().where('point_id', '=', pointId).where('period_start', '>=', fromIso).orderBy('period_start').orderBy('zone_id').execute()
    observations.push(...decodeAll(report, 'observation_period', rows, observationDecoder))
  }

  const outages: z.output<typeof outageDecoder>[] = []
  const health: z.output<typeof healthDecoder>[] = []
  const samples: z.output<typeof sampleDecoder>[] = []
  for (const pointId of pointIds) {
    const outageRows = await db.selectFrom('tower.outage').selectAll().where('point_id', '=', pointId)
      .where(eb => eb.or([eb('start_at', '>=', fromIso), eb('end_at', 'is', null), eb('end_at', '>=', fromIso)]))
      .orderBy('start_at', 'desc').orderBy('outage_id', 'desc').top(STORE_LIMITS.outagesPerPoint).execute()
    outages.push(...decodeAll(report, 'outage', outageRows.reverse(), outageDecoder))
    const healthRows = await db.selectFrom('tower.health_event').selectAll().where('point_id', '=', pointId).where('observed_at', '>=', fromIso)
      .orderBy('observed_at', 'desc').orderBy('health_id', 'desc').top(STORE_LIMITS.healthPerPoint).execute()
    health.push(...decodeAll(report, 'health_event', healthRows.reverse(), healthDecoder))
    const sampleRows = await db.selectFrom('tower.telemetry_sample').selectAll().where('point_id', '=', pointId)
      .orderBy('minute_start', 'desc').top(STORE_LIMITS.samplesPerPoint).execute()
    samples.push(...decodeAll(report, 'telemetry_sample', sampleRows.reverse(), sampleDecoder))
  }

  const maintenance = decodeAll(report, 'maintenance', (await db.selectFrom('tower.maintenance').selectAll().orderBy('start_at', 'desc').orderBy('maintenance_id', 'desc').top(STORE_LIMITS.maintenance).execute()).reverse(), maintenanceDecoder)
  const seedIncidents = decodeAll(report, 'incident', (await db.selectFrom('tower.incident').selectAll().where('source', '=', 'seed').orderBy('opened_at', 'desc').orderBy('incident_id', 'desc').top(STORE_LIMITS.seedIncidents).execute()).reverse(), incidentDecoder)
  const stateIncidents = decodeAll(report, 'incident', await db.selectFrom('tower.incident').selectAll().where('source', '<>', 'seed').orderBy('opened_at', 'desc').orderBy('incident_id', 'desc').top(MAX_STATE_INCIDENTS).execute(), incidentDecoder)
  // Seed audit in insertion order (the seed inserts it newest first); user audit newest first.
  const seedAudit = decodeAll(report, 'audit_entry', await db.selectFrom('tower.audit_entry').selectAll().where('source', '=', 'seed').orderBy('audit_seq').top(STORE_LIMITS.seedAudit).execute(), auditDecoder)
  const userAudit = await loadUserAudit(db, report)

  const scopeRows = decodeAll(report, 'user_scope', await db.selectFrom('tower.user_scope').selectAll().orderBy('sub').execute(), userScopeDecoder)
  const scopePoints = decodeAll(report, 'user_scope_point', await db.selectFrom('tower.user_scope_point').selectAll().orderBy('point_id').execute(), userScopePointDecoder)
  const scopeOf = (s: { sub: string, source: 'seed' | 'user', allPoints: boolean }): 'all' | string[] => (s.allPoints ? 'all' : scopePoints.filter(p => p.sub === s.sub && p.source === s.source).map(p => p.pointId))
  // Known users: the actors of the seed, the users with a scope, then the most recent ones, up to the bound.
  const scoped = new Set(scopeRows.map(s => s.sub))
  const userRows = await db.selectFrom('tower.app_user').selectAll().orderBy('last_seen_at', 'desc').orderBy('sub').execute()
  const kept = userRows.filter(u => u.is_seed_actor || scoped.has(u.sub))
  for (const u of userRows) {
    if (kept.length >= STORE_LIMITS.users) break
    if (!u.is_seed_actor && !scoped.has(u.sub)) kept.push(u)
  }
  const users = decodeAll(report, 'app_user', kept.slice(0, STORE_LIMITS.users), appUserDecoder)

  const zoneVersions = decodeAll(report, 'zone_version', await db.selectFrom('tower.zone_version').selectAll().orderBy('point_id').orderBy('version', 'desc').execute(), zoneVersionDecoder)
  const zoneDrafts = decodeAll(report, 'zone_draft', await db.selectFrom('tower.zone_draft').selectAll().orderBy('point_id').execute(), zoneDraftDecoder)
  const deliveries = decodeAll(report, 'point_zone_state', await db.selectFrom('tower.point_zone_state').select(['point_id', 'delivery']).orderBy('point_id').execute(), pointZoneStateDecoder)
  const rules = decodeAll(report, 'event_rule', await db.selectFrom('tower.event_rule').selectAll().orderBy('position').execute(), eventRuleDecoder)
  const scheduleVersions = decodeAll(report, 'report_schedule_version', await db.selectFrom('tower.report_schedule_version').selectAll().orderBy('version_id').execute(), scheduleVersionDecoder)
  const reports = decodeAll(report, 'report_request', await db.selectFrom('tower.report_request').selectAll().orderBy('requested_at', 'desc').orderBy('report_id', 'desc').top(MAX_ON_DEMAND).execute(), reportDecoder)
  const snapshots = decodeAll(report, 'camera_snapshot', await db.selectFrom('tower.camera_snapshot').selectAll().orderBy('camera_id').execute(), cameraSnapshotDecoder)
  const receipts = decodeAll(report, 'snapshot_receipt', await db.selectFrom('tower.snapshot_receipt').select(['camera_id', 'received_at']).where('received_at', '>=', atParam(new Date(options.nowMs - RECEIPT_KEEP_MS).toISOString())).orderBy('received_at').execute(), snapshotReceiptDecoder)
  const counters = decodeAll(report, 'counter', await db.selectFrom('tower.counter').selectAll().execute(), counterDecoder)
  // The highest number that the rows use, per counter: a counter row behind it (or refused by its decoder) never gives a
  // number again. Ids are padded to a minimum width: the longest one, then the highest text, is the highest number.
  const topId = async (table: 'tower.finding' | 'tower.incident', column: 'code' | 'incident_id') => (await db.selectFrom(table).select(column)
    .orderBy(eb => eb.fn('len', [column]), 'desc').orderBy(column, 'desc').top(1).execute()).map(r => String((r as Record<string, unknown>)[column]))
  const usedFinding = highestOf(await topId('tower.finding', 'code'), FINDING_CODE)
  const usedIncident = highestOf(await topId('tower.incident', 'incident_id'), INCIDENT_ID)
  const usedExports = (await db.selectFrom('tower.evidence_export').select(['local_year', eb => eb.fn.max<number>('sequence').as('top')]).groupBy('local_year').execute())
    .map(r => ({ year: Number(r.local_year), last: Number(r.top) })).filter(e => Number.isSafeInteger(e.year) && Number.isSafeInteger(e.last) && e.last > 0)
  // Releases of the edge: the newest `MAX_RELEASES_PER_POINT` of each point, newest first (the bound of the state).
  const releases = new Map<string, EdgeRelease[]>()
  for (const pointId of pointIds) {
    const rows = await db.selectFrom('tower.edge_release').selectAll().where('point_id', '=', pointId).orderBy('sequence', 'desc').top(MAX_RELEASES_PER_POINT).execute()
    const list = decodeAll(report, 'edge_release', rows, releaseDecoder)
    if (list.length) releases.set(pointId, list)
  }
  const seedRows = decodeAll(report, 'seed_import', await db.selectFrom('tower.seed_import').selectAll().execute(), seedImportDecoder)

  // ---------------------------------------------------------------- files on disk
  const candidates: string[] = []
  const pathOf = (stored: string) => (evidenceDir ? absoluteStoredPath(evidenceDir, stored) : null)
  for (const r of evidenceRows) if (r.stored_path !== null) candidates.push(pathOf(r.stored_path) ?? '')
  for (const s of snapshots) candidates.push(pathOf(s.storedPath) ?? '')
  const onDisk = await existingFiles(candidates.filter(Boolean), exists)

  // ---------------------------------------------------------------- store (no journal)
  const store = new TowerStore()
  const usedZones = new Set([...findings.map(f => f.zoneId), ...observations.map(o => o.o.zoneId)])
  const evidenceByFinding = new Map<string, EvidenceRowValue[]>()
  for (const r of evidenceRows) evidenceByFinding.set(r.finding_id, [...(evidenceByFinding.get(r.finding_id) ?? []), r])
  const seedReview = new Map(reviews.filter(r => r.source === 'seed').map(r => [r.findingId, r.review]))
  const seedPreservation = new Map(preservations.filter(p => p.source === 'seed').map(p => [p.findingId, p.preservation]))
  const countersBy = (name: 'finding' | 'incident' | 'export') => counters.filter(c => c.name === name)

  store.applyCommitted(() => {
    for (const p of points) if (store.setInventory(p.data, p.source, p.atMs)) count('point', 1)
    // Older zones of a point that a loaded finding or observation still uses (the current ones came with the inventory).
    for (const z of zones) if (!z.inInventory && usedZones.has(z.zone.id) && store.restoreZone(z.zone)) count('zone', 1)
    for (const f of findings) {
      const review = seedReview.get(f.id)
      const preservation = seedPreservation.get(f.id)
      const finding: StoredFinding = { ...f, ...(review ? { review } : {}), ...(preservation ? { preserved: true, preservation } : {}) }
      if (store.addFinding(finding)) count('finding', 1)
    }
    for (const [findingId, rows] of evidenceByFinding) {
      const { record, missing } = evidenceRecordOf(rows, evidenceDir, file => onDisk.has(file))
      report.missingFiles += missing
      store.restoreEvidence(findingId, record)
    }
    count('finding_evidence', evidenceRows.length)
    for (const o of observations) {
      const outcome = store.mergeObservations(o.o, { source: o.source, nowMs: options.nowMs })
      if (outcome === 'merged' || outcome === 'replaced') count('observation_period', 1)
    }
    for (const o of outages) if (store.addOutage(o)) count('outage', 1)
    for (const h of health) {
      // `addHealth` refuses a CloudEvent id that the point already holds (a duplicate row cannot exist: unique index).
      if (!store.addHealth(h.health, h.eventId)) continue
      count('health_event', 1)
      const { pointId, source: _source, ...data } = h.health
      store.setPresenceHealth(pointId, `${data.component}:${data.cameraId ?? ''}`, data)
      if (data.cameraId !== null) store.setCameraOnline(pointId, data.cameraId, data.status !== 'down')
    }
    for (const s of samples) store.addSample(s.pointId, s.sample)
    count('telemetry_sample', samples.length)
    for (const i of seedIncidents) if (store.addSeedIncident(i.incident)) count('incident', 1)
    for (const m of maintenance) if (store.addMaintenance(m)) count('maintenance', 1)
    for (const a of seedAudit) if (store.addSeedAudit(seedAuditOf(a.entry))) count('audit_entry', 1)
    for (const s of scopeRows) if (s.source === 'seed') store.setSeedScope(s.sub, scopeOf(s))
    for (const u of users) {
      if (store.noteUser({ sub: u.sub, name: u.name, initials: u.initials }, u.roles, u.lastSeenAt, { seed: u.seed })) count('app_user', 1)
    }
    for (const s of snapshots) {
      const file = pathOf(s.storedPath)
      if (file && onDisk.has(file)) store.setSnapshot(s.cameraId, file, s.capturedAt)
      else report.missingFiles++
    }
    for (const r of receipts) store.addSnapshotReceipt(r.cameraId, r.atMs)
    const seed = seedRows[0]
    if (seed) store.setSeedInfo(seed)
    store.restoreFindingCode(Math.max(usedFinding, ...countersBy('finding').map(c => c.last)))
    // Ephemeral presence, rebuilt as the seed load does (last signal, open outage).
    restorePresence(store, seed?.nowMs ?? null)
    // An open automatic incident is resolved by a later `ok` of its health key (edge/live.ts).
    for (const i of stateIncidents) {
      if (i.healthKey !== null && i.incident.status !== 'resolved' && store.knowsPoint(i.incident.pointId)) store.setHealthIncident(i.incident.pointId, i.healthKey, i.incident.id)
    }
  })
  count('audit_entry', userAudit.length)

  // ---------------------------------------------------------------- durable user state
  const durable = emptyDurableState()
  for (const r of reviews) if (r.source === 'user') durable.reviews.set(r.findingId, r.review)
  for (const p of preservations) if (p.source === 'user') durable.preserved.add(p.findingId)
  const extraTrace = new Map<string, TraceEntry[]>()
  for (const t of traces) extraTrace.set(t.findingId, [...(extraTrace.get(t.findingId) ?? []), t.entry])
  for (const [findingId, list] of extraTrace) durable.extraTrace.set(findingId, list.slice(-MAX_TRACE_PER_FINDING))
  const pointName = (pointId: string) => store.inventory.get(pointId)?.data.name ?? null
  durable.incidents = stateIncidents.map((i): Incident => stateIncidentOf(i.incident, pointName(i.incident.pointId)))
  durable.audit = userAudit
  for (const s of scopeRows) if (s.source === 'user') durable.scopes.set(s.sub, scopeOf(s))
  durable.reports = reports
  if (scheduleVersions.length) {
    // The schedule of a type is its newest saved version (`report-schedule.set` replaces it in the list of the code).
    const newest = new Map<ReportSchedule['type'], ReportSchedule>()
    for (const v of scheduleVersions) newest.set(v.schedule.type, v.schedule)
    durable.schedules = defaultSchedules().map(s => newest.get(s.type) ?? s)
    durable.scheduleVersions = scheduleVersions
  }
  if (rules.length) durable.rules = rules
  if (zoneVersions.length || zoneDrafts.length || deliveries.length) durable.zones = zoneStoreOf(zoneVersions, zoneDrafts, deliveries)
  // The newest year with an export, and its highest number (counter row or register row).
  const exportYears = new Map<number, number>()
  for (const e of [...countersBy('export'), ...usedExports]) if (e.last > 0) exportYears.set(e.year, Math.max(exportYears.get(e.year) ?? 0, e.last))
  const newestYear = Math.max(-1, ...exportYears.keys())
  durable.exportSequence = newestYear >= 0 ? { year: newestYear, last: exportYears.get(newestYear)! } : null
  durable.incidentSequence = Math.max(usedIncident, ...countersBy('incident').map(c => c.last))
  count('incident', durable.incidents.length)
  durable.releases = releases
  count('edge_release', [...releases.values()].reduce((n, list) => n + list.length, 0))

  report.durationMs = Math.round(performance.now() - started)
  for (const [table, n] of Object.entries(report.invalid)) log('load_rows_invalid', { table, count: n })
  if (report.missingFiles) log('load_files_missing', { count: report.missingFiles })
  return { store, state: durable, report }
}

function zoneStoreOf(
  versions: readonly { version: ZoneVersion, zones: Zone[] | null }[],
  drafts: readonly { pointId: string, zones: Zone[], by: { sub: string, name: string, initials: string } | null }[],
  deliveries: readonly { pointId: string, delivery: ZoneDelivery }[],
): ZoneStore {
  const zones: ZoneStore = { published: new Map(), drafts: new Map(), versions: new Map(), snapshots: new Map(), delivery: new Map(), draftBy: new Map() }
  // Versions come newest first per point: the history of the memory, and the first one is the published one.
  for (const v of versions) {
    const { pointId, version } = v.version
    const history = zones.versions.get(pointId) ?? []
    if (!history.length && v.zones) zones.published.set(pointId, v.zones)
    history.push(v.version)
    zones.versions.set(pointId, history)
    if (v.zones) zones.snapshots.set(`${pointId}:${version}`, v.zones)
  }
  for (const d of drafts) {
    zones.drafts.set(d.pointId, d.zones)
    if (d.by) zones.draftBy.set(d.pointId, d.by)
  }
  for (const d of deliveries) zones.delivery.set(d.pointId, d.delivery)
  return zones
}

/**
 * Puts a load into the running process: the durable user state and the store, in one synchronous step (no request
 * sees one without the other). The listeners of the store swap run (open SSE streams close and reconnect).
 */
export function swapLoadedTower(loaded: Pick<TowerLoaded, 'store' | 'state'>): void {
  replaceDurableState(loaded.state)
  swapTowerStore(loaded.store)
}

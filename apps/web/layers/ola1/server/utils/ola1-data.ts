// Data access of the Ola 1 handlers (ADR 0020): the store (server/store) plus the state that users create.
// Sources (development only): the seed (`NUXT_OLA1_SEED_DIR`) and the live ingestion (`NUXT_OLA1_EDGE_ENABLED`).
// The user state is per server process and is lost on restart (ADR 0013: no database).
//
// Persist then apply (persistence/port.ts): a user action builds its changes (`Ola1StateChange`), and
// `commitChanges()` commits them first and applies them after with `applyStateChange()`, the only function that changes
// the durable fields of `Ola1State`. A failed commit applies nothing and the error reaches the handler (generic 500).
// An action and its audit entry go in one `commitChanges()` call (`auditChange()` builds the audit change).
import type { H3Event } from 'h3'
import type { InventoryCamera, Inventory } from '@gchub/edge-contract'
import type { AuthContext } from '~~/server/utils/authz'
import { requestIdOf } from '~~/server/utils/request-id'
import { logSecurity } from '~~/server/utils/security-log'
import type { PointScope } from '../../shared/ola1-compute'
import type { Envelope, FindingReview, Incident, StreamEvent, TraceEntry, UserRef } from '../../shared/ola1'
import { formatExportId, localYear } from '../../shared/ola1-evidence'
import type { EventRule, ZoneDelivery, Zone, ZoneVersion } from '../../shared/ola1-config'
import type { Report, ReportSchedule } from '../../shared/ola1-reports'
import { DEFAULT_REPORT_SCHEDULES } from '../../shared/ola1-reports'
import { EVENT_TYPE_CATALOG } from '../../shared/ola1-catalog'
import { edgeModeActive } from '../edge/config'
import { isProduction, seedStartDecision, sourceConfig } from '../store/config'
import { ensureSeedLoader } from '../store/loader'
import type { AuditAddedChange, KnownUserNotedChange, Ola1StateChange } from '../persistence/port'
import { ingestIdle } from '../persistence/journal'
import { ola1Persistence } from '../persistence/port'
import type { Ola1Store, StoredFinding } from '../store/store'
import { ola1Now, ola1Store, onOla1StoreSwapped } from '../store/store'

export type { Ola1Store, StoredFinding } from '../store/store'

export interface AuditEntry {
  id: string
  at: string
  action: string
  user: UserRef
  role: string
  /**
   * `exportId` and `verificationCode`: the id and the code printed in an exported file (ADR 0021). The code is an HMAC of
   * the server: an auditor compares the code of a file with this entry (`verifyExportCode`, ola1-export-code.ts).
   */
  target: { kind: string, id: string, code?: string, version?: number, exportId?: string, verificationCode?: string } | null
  reason: string | null
  result: 'ok' | 'denied'
}

export interface ZoneStore {
  published: Map<string, Zone[]>
  drafts: Map<string, Zone[]>
  versions: Map<string, ZoneVersion[]>
  /** Zones of a version, by `${pointId}:${version}`. A version without a snapshot cannot be restored. */
  snapshots: Map<string, Zone[]>
  delivery: Map<string, ZoneDelivery>
  /** The user who last changed the draft of a point (P9 history, D-TD-04). Removed with the draft. */
  draftBy: Map<string, UserRef>
}

/** State that users create. It overlays the records of the store. Bounds: see each field. */
export interface Ola1State {
  reviews: Map<string, FindingReview>
  extraTrace: Map<string, TraceEntry[]>
  preserved: Set<string>
  ptzLocks: Map<string, { by: UserRef, expiresAt: number, position: { panDeg: number, tiltDeg: number, zoom: number } }>
  liveSessions: Map<string, { cameraId: string, sub: string, expiresAt: number, transport: 'webrtc' }>
  /** Incidents created by users or by live health, newest first (at most 2000). */
  incidents: Incident[]
  /** Audit of this server process, newest first (at most `AUDIT_MAX`). The seed audit is in the store. */
  audit: AuditEntry[]
  listeners: Set<(event: StreamEvent) => void>
  /** Open SSE streams per user `sub` (limit in stream.get.ts). */
  streams: Map<string, number>
  /** Functions that close the open SSE streams of a user. A scope change calls them. */
  streamClosers: Map<string, Set<() => void>>
  /** Reports requested with "Generar ahora" (P8), at most 50. */
  reports: Report[]
  /** Report schedules after the first change (P8). Defaults in shared/ola1-reports.ts. */
  schedules: ReportSchedule[] | null
  /**
   * Every saved schedule version with the store time when it was saved (P8). A version applies to the periods that
   * start at or after `since`: a past report keeps the schedule it was generated with. At most 100 versions.
   */
  scheduleVersions: { since: number, schedule: ReportSchedule }[]
  /** Zone drafts, publications and history of the points that have a change (P9). A point without one has none: it reads from the inventory. */
  zones: ZoneStore | null
  /** Event rules after the first change (P9). Defaults in shared/ola1-catalog.ts. */
  rules: EventRule[] | null
  /**
   * Point scope per user set in P9 by an administrator. It wins over the initial scope of the seed and the default
   * scope, and it survives a seed reload (it is user state, not part of the store).
   */
  scopes: Map<string, 'all' | string[]>
  /**
   * Last evidence export id of the local year (ADR 0021): `EXP-<year>-<sequence>`. One counter, no list: the audit
   * entry `evidence_export` is the record of each export. It is lost on restart like the rest of this state (ADR 0013).
   */
  exportSequence: { year: number, last: number } | null
  /**
   * Times (ms) of the report downloads of the last minute, per user `sub` (P8-2). A PDF or XLSX is built on each
   * download: the budget limits the work per user. At most `MAX_DOWNLOAD_USERS` users (ola1-reports.ts).
   */
  reportDownloads: Map<string, number[]>
  /**
   * Highest incident number given out (`INC-NNNN`). An allocation counter, not a durable field: it only grows, so an id
   * is never given twice, also after a failed commit, a seed reload or a reset of the incidents (`nextIncidentId`).
   */
  incidentSequence: number
}

export const AUDIT_MAX = 5000

function emptyState(): Ola1State {
  return {
    reviews: new Map(),
    extraTrace: new Map(),
    preserved: new Set(),
    ptzLocks: new Map(),
    liveSessions: new Map(),
    incidents: [],
    audit: [],
    listeners: new Set(),
    streams: new Map(),
    streamClosers: new Map(),
    reports: [],
    schedules: null,
    scheduleVersions: [],
    zones: null,
    rules: null,
    scopes: new Map(),
    exportSequence: null,
    reportDownloads: new Map(),
    incidentSequence: 0,
  }
}

const state: Ola1State = emptyState()

export function ola1State(): Ola1State {
  return state
}

/** Closes every open SSE stream. The browser reconnects, and the new stream checks the session and the scope again. */
export function closeAllStreams(): void {
  for (const closers of [...state.streamClosers.values()]) {
    for (const close of [...closers]) close()
  }
}

// A seed reload swaps the store: the open streams keep the old store and the old scope in their closure. Close them.
onOla1StoreSwapped(closeAllStreams)

/** True when a data source is configured: the seed (outside production) or the live ingestion. */
export function ola1SourceAvailable(): boolean {
  return seedStartDecision(sourceConfig(), { production: isProduction() }).start || edgeModeActive()
}

/** 503 when no data source is configured. The real source (a database, ADR 0013) does not exist yet. */
export function requireOla1Source(): void {
  if (!ola1SourceAvailable()) {
    throw createError({ statusCode: 503, statusMessage: 'Data source not available' })
  }
}

/**
 * The store. The first call waits (once) for the seed: until it is loaded or the first wait ends
 * (`NUXT_OLA1_SEED_WAIT_SECONDS`). Later calls do not wait.
 */
export async function ola1Data(): Promise<Ola1Store> {
  requireOla1Source()
  const loader = ensureSeedLoader()
  if (loader) await loader.ready
  return ola1Store()
}

/**
 * Envelope of every response (FD-1). `dataAsOf` is the newest data time: the end of the seed or the newest live
 * message. `simulated` is true while the source is the development seed or the simulated edges (both are simulated).
 */
export function envelope(ds: Ola1Store): Envelope {
  const now = ola1Now()
  const asOf = ds.dataAsOfMs ?? now
  return { generatedAt: new Date(now).toISOString(), dataAsOf: new Date(Math.min(asOf, now)).toISOString(), simulated: ds.seed !== null || edgeModeActive() }
}

export function userRef(auth: AuthContext): UserRef {
  const name = auth.user.name || auth.user.sub
  const initials = name.split(/\s+/).filter(Boolean).slice(0, 2).map(part => part[0]?.toUpperCase() ?? '').join('') || '?'
  return { sub: auth.user.sub, name, initials }
}

/** The default scope policy (`NUXT_OLA1_DEFAULT_SCOPE`): `all`, or empty = no point (deny by default). */
export function defaultPointScope(): PointScope {
  return sourceConfig().defaultScope === 'all' ? 'all' : []
}

/**
 * The initial scope of the seed (`scopes.ndjson`) inside the default policy: it may only narrow it, never widen it.
 * With the default `all`, the seed scope applies. With the default "no point", the seed grants nothing.
 */
export function seedScopeWithin(seedScope: PointScope, policy: PointScope): PointScope {
  if (policy === 'all') return seedScope
  if (seedScope === 'all') return [...policy]
  return seedScope.filter(id => policy.includes(id))
}

/**
 * Point scope of the user (05_roles_permisos.md §3), in order:
 * 1. The scope set in P9 by an administrator (user state: it survives a seed reload).
 * 2. The initial development scope of the seed (`scopes.ndjson`), only inside the default policy (see `seedScopeWithin`).
 * 3. The default scope (`NUXT_OLA1_DEFAULT_SCOPE`).
 * The text of an audit line never gives a scope. It also records the user as a known user of P9 (name and IdP roles).
 */
export function pointScope(ds: Ola1Store, auth: AuthContext): PointScope {
  if (ds.noteUser(userRef(auth), auth.user.roles, new Date(ola1Now()).toISOString(), { pinned: sub => state.scopes.has(sub), journal: false })) {
    persistKnownUser(ds, auth.user.sub)
  }
  const own = state.scopes.get(auth.user.sub)
  if (own) return own
  const policy = defaultPointScope()
  const seeded = ds.seedScopes.get(auth.user.sub)
  return seeded ? seedScopeWithin(seeded, policy) : policy
}

/**
 * Global data and global settings (contract KPI, reports, event rules, schedules, users, audit) cover
 * every point. A user with a partial point scope cannot read or change them (05_roles_permisos.md §3).
 */
export function hasFullScope(ds: Ola1Store, auth: AuthContext): boolean {
  return pointScope(ds, auth) === 'all'
}
/**
 * Security event of an access that the point scope refuses (AGENTS.md 5.6, "acceso denegado"): an existing object of
 * a point outside the scope, or a global resource for a partial scope. The answer does not change (404 or 403). Only
 * the server log knows that the object exists. Without `event` (a call outside a request) nothing is logged.
 */
export function logScopeDenied(event: H3Event | undefined, auth: AuthContext, target: string): void {
  if (event) logSecurity(event, 'scope_denied', { sub: auth.user.sub, target })
}

export function requireFullScope(ds: Ola1Store, auth: AuthContext, event?: H3Event): void {
  if (hasFullScope(ds, auth)) return
  logScopeDenied(event, auth, 'full_scope')
  throw createError({ statusCode: 403, statusMessage: 'Forbidden' })
}

/** Finding with the decisions and preservations of the users applied. */
export function currentFinding(f: StoredFinding): StoredFinding {
  const review = state.reviews.get(f.id)
  return review || state.preserved.has(f.id) ? { ...f, review: review ?? f.review, preserved: f.preserved || state.preserved.has(f.id) } : f
}

const notFound = () => createError({ statusCode: 404, statusMessage: 'Not found' })

/**
 * Finding by id inside the user scope. Out of scope, unpublished and unknown ids are the same 404. With `event`, an
 * existing finding out of scope writes a security event.
 */
export async function findingInScope(id: string, auth: AuthContext, event?: H3Event): Promise<{ ds: Ola1Store, finding: StoredFinding }> {
  const ds = await ola1Data()
  const raw = ds.findingsById.get(id)
  const scope = pointScope(ds, auth)
  if (!raw || !raw.publishedAt) throw notFound()
  if (scope !== 'all' && !scope.includes(raw.pointId)) {
    logScopeDenied(event, auth, `finding:${id}`)
    throw notFound()
  }
  return { ds, finding: currentFinding(raw) }
}

/**
 * An activated point inside the user scope. A point that is not activated has no data: 404 like an unknown point.
 * With `event`, an activated point out of scope writes a security event (`target`: the object of the request).
 */
export async function pointInScope(id: string, auth: AuthContext, event?: H3Event, target = `point:${id}`): Promise<{ ds: Ola1Store, inventory: Inventory }> {
  const ds = await ola1Data()
  const inventory = ds.inventory.get(id)?.data
  const scope = pointScope(ds, auth)
  if (!inventory || !ds.isActivated(id)) throw notFound()
  if (scope !== 'all' && !scope.includes(id)) {
    logScopeDenied(event, auth, target)
    throw notFound()
  }
  return { ds, inventory }
}

/** Camera by id inside the user scope. The camera id starts with its point id (P-01-TOP). */
export async function cameraInScope(id: string, auth: AuthContext, event?: H3Event): Promise<{ ds: Ola1Store, inventory: Inventory, camera: InventoryCamera }> {
  const { ds, inventory } = await pointInScope(id.slice(0, 4), auth, event, `camera:${id}`)
  const camera = inventory.cameras.find(c => c.cameraId === id)
  if (!camera) throw notFound()
  return { ds, inventory, camera }
}

/**
 * Best-effort write of a known user after a material change (`noteUser`). The request never waits for it and never
 * fails because of it: a lost write only delays the "last seen" of P9 until the next material change.
 */
function persistKnownUser(ds: Ola1Store, sub: string): void {
  const user = ds.knownUsers.get(sub)
  if (!user) return
  const change: KnownUserNotedChange = { kind: 'known-user.noted', user: { ...user, roles: [...user.roles] } }
  void ola1Persistence().commit([change]).catch(() => {
    console.info(JSON.stringify({ type: 'ola1_persistence', action: 'known_user_not_saved', at: new Date().toISOString() }))
  })
}

/** Minute of an ISO time (`2026-11-13T19:02`): one "denied" entry per user, action and minute stays in the ring. */
const minuteOf = (iso: string) => iso.slice(0, 16)
const isEvidenceView = (e: AuditEntry) => e.action.startsWith('evidence_view') || e.action === 'evidence_request'

/** The "denied" entry of the same user, action and minute that the ring already has, if any. */
function repeatedDenied(target: Ola1State, entry: AuditEntry): AuditEntry | undefined {
  if (entry.result !== 'denied') return undefined
  const minute = minuteOf(entry.at)
  return target.audit.find(e => e.result === 'denied' && e.action === entry.action && e.user.sub === entry.user.sub && minuteOf(e.at) === minute)
}

/**
 * Makes room in the ring (newest first) for one entry. Order of the entries that leave first, oldest first:
 * 1. Evidence views and evidence requests: the most frequent entries.
 * 2. "denied" entries: a client can repeat a refused request (for example with any report id).
 * 3. Any entry. So views and refused requests never push out a configuration change while there are others.
 * The new entry itself never leaves: a class that has only the new entry falls to the next rule.
 */
function trimAudit(target: Ola1State): void {
  if (target.audit.length <= AUDIT_MAX) return
  // Index 0 is the new entry: it never leaves at once, also when it is the only view or the only "denied" entry.
  const oldest = (match: (e: AuditEntry) => boolean) => {
    const index = target.audit.findLastIndex(match)
    return index > 0 ? index : -1
  }
  const oldestView = oldest(isEvidenceView)
  const oldestDenied = oldestView > 0 ? -1 : oldest(e => e.result === 'denied')
  const index = oldestView > 0 ? oldestView : oldestDenied > 0 ? oldestDenied : target.audit.length - 1
  target.audit.splice(index, 1)
}

const MAX_TRACE_PER_FINDING = 200
/** Zone versions kept per point (the newest). */
export const MAX_VERSIONS_PER_POINT = 100
/** On-demand reports kept in the state (P8). */
export const MAX_ON_DEMAND = 50

const copySchedule = (s: ReportSchedule): ReportSchedule => ({ ...s, recipients: [...s.recipients] })
/** The schedules of the code, a copy. */
export const defaultSchedules = (): ReportSchedule[] => DEFAULT_REPORT_SCHEDULES.map(copySchedule)
/** The event rules of the catalog in code, a copy (the state keeps its own after the first change). */
export const defaultEventRules = (): EventRule[] => EVENT_TYPE_CATALOG.map(r => ({ id: r.id, label: r.label, severity: r.severity, rule: r.rule, minConfidence: r.minConfidence, active: r.active, requirementIds: [...r.requirementIds], ...(r.params ? { params: { ...r.params } } : {}) }))

/** The durable zone state, created by the first change that needs it (a read never creates it). */
function zoneState(target: Ola1State): ZoneStore {
  return (target.zones ??= { published: new Map(), drafts: new Map(), versions: new Map(), snapshots: new Map(), delivery: new Map(), draftBy: new Map() })
}

/**
 * The ONLY function that changes the durable fields of `Ola1State`. It applies one change that is already committed
 * (`commitChanges`), or a change of a machine inside an edge message (`applyMachineChange`). It owns the bounds of the
 * state: the audit ring (`AUDIT_MAX`, one "denied" entry per user, action and minute) and the trace per finding.
 */
export function applyStateChange(target: Ola1State, change: Ola1StateChange): void {
  switch (change.kind) {
    case 'review.set':
      target.reviews.set(change.findingId, change.review)
      return
    case 'trace.added': {
      const list = target.extraTrace.get(change.findingId) ?? []
      list.push(change.entry)
      if (list.length > MAX_TRACE_PER_FINDING) list.splice(0, list.length - MAX_TRACE_PER_FINDING)
      target.extraTrace.set(change.findingId, list)
      return
    }
    case 'preserved.added':
      target.preserved.add(change.findingId)
      return
    case 'incident.added':
      target.incidents.unshift(change.incident)
      return
    case 'incident.updated': {
      const incident = target.incidents.find(i => i.id === change.incidentId)
      if (incident) Object.assign(incident, { status: change.status, resolvedAt: change.resolvedAt })
      return
    }
    case 'audit.added':
      // A repeated refused request keeps one entry in the ring (the log line is written for every request).
      if (repeatedDenied(target, change.entry)) return
      target.audit.unshift(change.entry)
      trimAudit(target)
      return
    case 'scope.set':
      target.scopes.set(change.sub, change.scope === 'all' ? 'all' : [...change.scope])
      return
    case 'export.sequence':
      target.exportSequence = { year: change.year, last: change.last }
      return
    case 'zone.delivery': {
      const zones = target.zones
      if (!zones) return
      const entry = zones.versions.get(change.pointId)?.find(v => v.version === change.version)
      if (entry) entry.status = change.versionStatus
      if (change.delivery !== null) zones.delivery.set(change.pointId, change.delivery)
      return
    }
    case 'zones.draft.set': {
      const zones = zoneState(target)
      zones.drafts.set(change.pointId, structuredClone(change.zones))
      if (change.draftBy) zones.draftBy.set(change.pointId, structuredClone(change.draftBy))
      else zones.draftBy.delete(change.pointId)
      return
    }
    case 'zones.draft.dropped': {
      const zones = zoneState(target)
      zones.drafts.delete(change.pointId)
      zones.draftBy.delete(change.pointId)
      return
    }
    case 'zones.published': {
      const zones = zoneState(target)
      const { pointId } = change
      const snapshotKey = (version: number) => `${pointId}:${version}`
      if (change.baseline) {
        zones.snapshots.set(snapshotKey(change.baseline.version.version), structuredClone(change.baseline.zones))
        zones.versions.set(pointId, [structuredClone(change.baseline.version)])
      }
      zones.published.set(pointId, structuredClone(change.zones))
      zones.snapshots.set(snapshotKey(change.version.version), structuredClone(change.zones))
      zones.delivery.set(pointId, change.delivery)
      const history = [structuredClone(change.version), ...(zones.versions.get(pointId) ?? [])]
      // Keep the newest versions. The zones of a dropped version are dropped too.
      for (const old of history.splice(MAX_VERSIONS_PER_POINT)) zones.snapshots.delete(snapshotKey(old.version))
      zones.versions.set(pointId, history)
      zones.drafts.delete(pointId)
      zones.draftBy.delete(pointId)
      return
    }
    case 'event-rule.set': {
      const rules = (target.rules ??= defaultEventRules())
      const rule = structuredClone(change.rule)
      const index = rules.findIndex(r => r.id === rule.id)
      if (index >= 0) rules[index] = rule
      else rules.push(rule)
      return
    }
    case 'report-schedule.set': {
      const schedule = copySchedule(change.schedule)
      target.schedules = (target.schedules ?? defaultSchedules()).map(s => (s.type === schedule.type ? schedule : s))
      const since = Date.parse(change.since)
      const gone = (v: { since: number, schedule: ReportSchedule }) => change.removed.some(r => r.type === v.schedule.type && Date.parse(r.since) === v.since)
      target.scheduleVersions = target.scheduleVersions.filter(v => !gone(v))
      target.scheduleVersions.push({ since, schedule: copySchedule(schedule) })
      return
    }
    case 'report.added':
      target.reports.unshift(structuredClone(change.report))
      // The newest on-demand reports stay (the handler refuses a new one at the limit, this is the last guard).
      if (target.reports.length > MAX_ON_DEMAND) target.reports.length = MAX_ON_DEMAND
      return
  }
}

/**
 * A change of the user state that a machine makes inside an edge message (an automatic incident, a zone delivery). It
 * applies now, like the rest of the message, and goes into the journal of the store: it commits with its message.
 */
export function applyMachineChange(ds: Ola1Store, change: Ola1StateChange): void {
  applyStateChange(state, change)
  ds.noteChange(structuredClone(change))
}

/** Log context of an audit change (request id and path), kept apart so that the change stays plain data. */
const auditLogContext = new WeakMap<AuditAddedChange, { requestId: string | undefined, path: string }>()

function writeAuditLog(change: AuditAddedChange): void {
  const context = auditLogContext.get(change)
  auditLogContext.delete(change)
  const { entry } = change
  console.info(JSON.stringify({
    type: 'audit',
    action: entry.action,
    requestId: context?.requestId,
    sub: entry.user.sub,
    target: entry.target ? `${entry.target.kind}:${entry.target.id}` : undefined,
    exportId: entry.target?.exportId,
    result: entry.result,
    path: context?.path,
    at: entry.at,
  }))
}

/** Longest wait of a user action for the ingest chain before its commit. Then 503: the client tries again. */
export const INGEST_WAIT_MS = 5000

/**
 * Waits until the ingest chain committed every edge message queued so far (persistence/journal.ts): a decision never
 * commits before the row of a finding that the chain applied a moment ago. Never call it inside an ingest step: the
 * step would wait for itself (503 after `INGEST_WAIT_MS`).
 */
async function waitForIngest(): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<'timeout'>((resolve) => {
    timer = setTimeout(() => resolve('timeout'), INGEST_WAIT_MS)
    timer.unref?.()
  })
  const outcome = await Promise.race([ingestIdle().then(() => 'idle' as const), timeout])
  clearTimeout(timer)
  if (outcome === 'timeout') throw createError({ statusCode: 503, statusMessage: 'Service unavailable' })
}

/**
 * Commits the changes as one unit, then applies them in order. It waits first for the ingest chain (`waitForIngest`).
 * Nothing is applied when the commit fails: the error propagates (the handler answers a generic 500). The log line of
 * each audit change is written after the commit.
 */
export async function commitChanges(changes: readonly Ola1StateChange[]): Promise<void> {
  if (!changes.length) return
  await waitForIngest()
  await ola1Persistence().commit(changes)
  for (const change of changes) applyStateChange(state, change)
  for (const change of changes) if (change.kind === 'audit.added') writeAuditLog(change)
}

/**
 * The audit change of an action (PR-4), not committed yet: a handler puts it in the same `commitChanges()` call as the
 * action. `at`: the time of the entry when the caller needs the same value elsewhere (an export signs it).
 */
export function auditChange(event: H3Event, auth: AuthContext, action: string, target: AuditEntry['target'], reason: string | null = null, result: AuditEntry['result'] = 'ok', at: string = new Date(ola1Now()).toISOString()): AuditAddedChange {
  const change: AuditAddedChange = {
    kind: 'audit.added',
    entry: {
      id: crypto.randomUUID(),
      at,
      action,
      user: userRef(auth),
      role: auth.user.roles.join(','),
      target,
      reason,
      result,
    },
  }
  auditLogContext.set(change, { requestId: requestIdOf(event), path: getRequestURL(event).pathname })
  return change
}

/**
 * Audit entry (PR-4) of an action that changes nothing else: committed, then kept in the ring and written as a
 * structured log line without personal data. Every call writes the log line. The ring keeps one "denied" entry per
 * user, action and minute: a repeated refused request is not committed again and cannot push out other entries.
 */
export async function audit(event: H3Event, auth: AuthContext, action: string, target: AuditEntry['target'], reason: string | null = null, result: AuditEntry['result'] = 'ok', at: string = new Date(ola1Now()).toISOString()): Promise<AuditEntry> {
  const change = auditChange(event, auth, action, target, reason, result, at)
  const repeated = repeatedDenied(state, change.entry)
  if (repeated) {
    writeAuditLog(change)
    return repeated
  }
  await commitChanges([change])
  return change.entry
}

export function publish(event: StreamEvent) {
  for (const listener of state.listeners) listener(event)
}

const INCIDENT_ID = /^INC-(\d{1,9})$/
const incidentNumber = (id: string) => Number(INCIDENT_ID.exec(id)?.[1] ?? 0)

/**
 * Next incident id (`INC-NNNN`): one more than the highest number of the seed incidents, the user state and every id
 * given out before. It never repeats an id, also when an incident leaves the memory or a commit fails (that number is
 * skipped). Synchronous: two requests at the same time get two ids.
 */
export function nextIncidentId(ds: Ola1Store): string {
  let top = state.incidentSequence
  for (const i of ds.incidents) top = Math.max(top, incidentNumber(i.id))
  for (const i of state.incidents) top = Math.max(top, incidentNumber(i.id))
  state.incidentSequence = top + 1
  return `INC-${String(top + 1).padStart(4, '0')}`
}

let exportTail: Promise<unknown> = Promise.resolve()

/**
 * Commits an evidence export (ADR 0021) with the next export id of the local year. The sequence restarts on the first
 * export of a new local year. `build` gets the id and returns the changes of the export (trace and audit) and its
 * result: they commit in one unit with the new sequence value. Exports run one at a time, so two exports never get the
 * same id, and a failed commit leaves the sequence as it was (no gap).
 */
export function commitExport<T>(nowMs: number, build: (exportId: string) => { changes: Ola1StateChange[], result: T }): Promise<T> {
  const run = exportTail.then(async () => {
    const year = localYear(nowMs)
    const last = (state.exportSequence?.year === year ? state.exportSequence.last : 0) + 1
    const { changes, result } = build(formatExportId(year, last))
    await commitChanges([{ kind: 'export.sequence', year, last }, ...changes])
    return result
  })
  exportTail = run.catch(() => undefined)
  return run
}

let decisionTail: Promise<unknown> = Promise.resolve()

/**
 * Runs a check and its commit one at a time (a first-wins rule: one decision or one preservation per finding). Without
 * it, two requests could both pass the check while the first commit is still on its way.
 */
export function oneAtATime<T>(task: () => Promise<T>): Promise<T> {
  const run = decisionTail.then(task)
  decisionTail = run.catch(() => undefined)
  return run
}

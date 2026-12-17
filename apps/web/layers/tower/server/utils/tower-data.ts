// Data access of the control tower handlers (ADR 0020, ADR 0025): the store (server/store) plus the state that users create.
// With a database (`NUXT_DATABASE_*`), both are the read model of SQL Server: the startup loads them
// (persistence/startup.ts) and every durable change commits first. Without a database (the unit tests), the sources are
// the seed (`NUXT_TOWER_SEED_DIR`) and the live ingestion (`NUXT_TOWER_EDGE_ENABLED`), and the user state is lost on
// restart.
//
// Persist then apply (persistence/port.ts): a user action builds its changes (`TowerStateChange`), commits them first
// and applies them after with `applyStateChange()`, the only function that changes the durable fields of `TowerState`
// (other files get the read-only `TowerStateView`). A failed commit applies nothing and the error reaches the handler
// (generic 500; 503 after `COMMIT_TIMEOUT_MS`). An action and its audit entry go in one commit (`auditChange()` builds
// the audit change). A check-then-write action runs in the queue of what it conflicts with (`runAction`), and checks
// the point scope again right before its commit. The audit log line of every attempt is written, also on a failure.
// A side effect outside the state (a command to the edge, a lock, a live session) happens only after its audit entry
// committed (`audit()`).
import type { H3Event } from 'h3'
import type { InventoryCamera, Inventory } from '@gchub/edge-contract'
import type { AuthContext } from '~~/server/utils/authz'
import { dbConfigured } from '~~/server/utils/db'
import { requestIdOf } from '~~/server/utils/request-id'
import { logSecurity } from '~~/server/utils/security-log'
import type { PointScope } from '../../shared/tower-compute'
import type { Envelope, FindingReview, Incident, StreamEvent, TraceEntry, UserRef } from '../../shared/tower'
import { formatExportId, localYear } from '../../shared/tower-evidence'
import type { EventRule, ZoneDelivery, Zone, ZoneVersion } from '../../shared/tower-config'
import type { EdgeRelease } from '../../shared/tower-releases'
import type { Report, ReportSchedule } from '../../shared/tower-reports'
import { DEFAULT_REPORT_SCHEDULES } from '../../shared/tower-reports'
import { EVENT_TYPE_CATALOG } from '../../shared/tower-catalog'
import { edgeModeActive } from '../edge/config'
import { isProduction, seedStartDecision, sourceConfig } from '../store/config'
import { onlyRealPoints, realPointIdsOf } from '../store/real'
import { ensureSeedLoader } from '../store/loader'
import type { AuditAddedChange, KnownUserNotedChange, TowerSequence, TowerStateChange } from '../persistence/port'
import { bindDurableStateReplacer, emptyDurableState } from '../persistence/durable-state'
import { ingestIdle } from '../persistence/journal'
import { towerReadinessGate } from '../persistence/readiness'
import { withSharedState } from '../persistence/state-lock'
import { commitBounded, CommitTimeoutError, readBounded } from '../persistence/port'
import type { TowerStore, StoredFinding } from '../store/store'
import { towerNow, towerStore, onTowerStoreSwapped } from '../store/store'

export type { TowerStore, StoredFinding } from '../store/store'

export interface AuditEntry {
  id: string
  at: string
  action: string
  user: UserRef
  role: string
  /**
   * `exportId` and `verificationCode`: the id and the code printed in an exported file (ADR 0021). The code is an HMAC of
   * the server: an auditor compares the code of a file with this entry (`verifyExportCode`, tower-export-code.ts).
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
export interface TowerState {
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
  /** Report schedules after the first change (P8). Defaults in shared/tower-reports.ts. */
  schedules: ReportSchedule[] | null
  /**
   * Every saved schedule version with the store time when it was saved (P8). A version applies to the periods that
   * start at or after `since`: a past report keeps the schedule it was generated with. At most 100 versions.
   */
  scheduleVersions: { since: number, schedule: ReportSchedule }[]
  /** Zone drafts, publications and history of the points that have a change (P9). A point without one has none: it reads from the inventory. */
  zones: ZoneStore | null
  /** Event rules after the first change (P9). Defaults in shared/tower-catalog.ts. */
  rules: EventRule[] | null
  /**
   * Point scope per user set in P9 by an administrator. It wins over the initial scope of the seed and the default
   * scope, and it survives a seed reload (it is user state, not part of the store).
   */
  scopes: Map<string, 'all' | string[]>
  /**
   * Last evidence export id of the local year (ADR 0021): `EXP-<year>-<sequence>`. One counter, no list: the audit
   * entry `evidence_export` is the record of each export. It is persisted with the audit entry of the export (ADR 0025).
   */
  exportSequence: { year: number, last: number } | null
  /**
   * Times (ms) of the report downloads of the last minute, per user `sub` (P8-2). A PDF or XLSX is built on each
   * download: the budget limits the work per user. At most `MAX_DOWNLOAD_USERS` users (tower-reports.ts).
   */
  reportDownloads: Map<string, number[]>
  /**
   * Highest incident number given out (`INC-NNNN`). An allocation counter, not a durable field: it only grows, so an id
   * is never given twice, also after a failed commit, a seed reload or a reset of the incidents (`nextIncidentId`).
   */
  incidentSequence: number
  /**
   * Releases of the edge per point (ADR 0028), newest first, at most `MAX_RELEASES_PER_POINT`. The first one is the
   * desired version of the point. A point without a release has no entry.
   */
  releases: Map<string, EdgeRelease[]>
}

/** The durable fields of `TowerState` (persist then apply). Only `applyStateChange()` writes them. */
export const DURABLE_STATE_FIELDS = [
  'reviews', 'extraTrace', 'preserved', 'incidents', 'audit', 'reports', 'schedules', 'scheduleVersions', 'zones', 'rules',
  'scopes', 'exportSequence', 'incidentSequence', 'releases',
] as const satisfies readonly (keyof TowerState)[]
type DurableField = typeof DURABLE_STATE_FIELDS[number]

/** A deeply read-only view of a value: maps, sets, arrays and plain objects at every level. */
export type DeepReadonly<T> = T extends (...args: never[]) => unknown ? T
  : T extends ReadonlyMap<infer K, infer V> ? ReadonlyMap<K, DeepReadonly<V>>
    : T extends ReadonlySet<infer U> ? ReadonlySet<DeepReadonly<U>>
      : T extends readonly (infer E)[] ? readonly DeepReadonly<E>[]
        : T extends object ? { readonly [P in keyof T]: DeepReadonly<T[P]> }
          : T

/**
 * What `towerState()` gives every other file: the durable fields are deeply read-only, so the COMPILER refuses a write
 * outside this file (an alias, a destructuring, a `!`, a nested field). The ephemeral fields (locks, live sessions,
 * streams, download budget) stay writable. The mutable `TowerState` is for this file only.
 */
export type TowerStateView = Omit<TowerState, DurableField> & { readonly [K in DurableField]: DeepReadonly<TowerState[K]> }

/**
 * A deep copy of a read-only value of the state, with its mutable type (name `T` explicitly). A reader that hands a
 * value of the state to code that may change it uses a copy: the state itself never changes outside this file.
 */
export function mutableCopy<T>(value: DeepReadonly<T>): T {
  return structuredClone(value) as T
}

export const AUDIT_MAX = 5000

/** The durable fields of the user state, as a load from the database builds them (persistence/sql/load.ts). */
export type TowerDurableState = Pick<TowerState, DurableField>

const state: TowerState = {
  ...emptyDurableState(),
  ptzLocks: new Map(),
  liveSessions: new Map(),
  listeners: new Set(),
  streams: new Map(),
  streamClosers: new Map(),
  reportDownloads: new Map(),
}

// The replacement of the durable fields by a load from the database (`replaceDurableState`, persistence/durable-state.ts).
// Not exported here: this file is a Nitro auto-import folder, and no request handler may replace the state.
bindDurableStateReplacer((next) => {
  for (const field of DURABLE_STATE_FIELDS) Object.assign(state, { [field]: next[field] })
  // The memory has every number of the database again.
  unsureSequences.clear()
})

export function towerState(): TowerStateView {
  return state
}

/** Closes every open SSE stream. The browser reconnects, and the new stream checks the session and the scope again. */
export function closeAllStreams(): void {
  for (const closers of [...state.streamClosers.values()]) {
    for (const close of [...closers]) close()
  }
}

// A seed reload swaps the store: the open streams keep the old store and the old scope in their closure. Close them.
onTowerStoreSwapped(closeAllStreams)

/** True when a data source is configured: the database, the seed (outside production) or the live ingestion. */
export function towerSourceAvailable(): boolean {
  return dbConfigured() || seedStartDecision(sourceConfig(), { production: isProduction() }).start || edgeModeActive()
}

const sourceUnavailable = () => createError({ statusCode: 503, statusMessage: 'Data source not available' })

/** 503 when no data source is configured. */
export function requireTowerSource(): void {
  if (!towerSourceAvailable()) throw sourceUnavailable()
}

/**
 * The store. With a database: 503 until the startup loaded it (persistence/startup.ts); a request that comes while the
 * startup imports or loads waits for it up to `NUXT_TOWER_SEED_WAIT_SECONDS`, a request during a fault (schema mismatch,
 * database down at startup) gets 503 at once. Without a database: the first call waits (once) for the seed loader,
 * until the seed is in memory or its first wait ends. Later calls do not wait.
 */
export async function towerData(): Promise<TowerStore> {
  requireTowerSource()
  if (dbConfigured()) {
    const gate = towerReadinessGate()
    if (!gate || !(await gate.waitReady(sourceConfig().seedWaitSeconds * 1000))) throw sourceUnavailable()
    return towerStore()
  }
  const loader = ensureSeedLoader()
  if (loader) await loader.ready
  return towerStore()
}

/**
 * Envelope of every response (FD-1). `dataAsOf` is the newest data time: the end of the seed or the newest live
 * message. `simulated` is true with the development seed, and with the live ingestion unless every point is real
 * (ADR 0038).
 */
export function envelope(ds: TowerStore): Envelope {
  const now = towerNow()
  const asOf = ds.dataAsOfMs ?? now
  return { generatedAt: new Date(now).toISOString(), dataAsOf: new Date(Math.min(asOf, now)).toISOString(), simulated: ds.seed !== null || (edgeModeActive() && !onlyRealPoints(ds)), realPointIds: realPointIdsOf(ds) }
}

export function userRef(auth: AuthContext): UserRef {
  const name = auth.user.name || auth.user.sub
  const initials = name.split(/\s+/).filter(Boolean).slice(0, 2).map(part => part[0]?.toUpperCase() ?? '').join('') || '?'
  return { sub: auth.user.sub, name, initials }
}

/** The default scope policy (`NUXT_TOWER_DEFAULT_SCOPE`): `all`, or empty = no point (deny by default). */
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
 * 3. The default scope (`NUXT_TOWER_DEFAULT_SCOPE`).
 * The text of an audit line never gives a scope. It also records the user as a known user of P9 (name and IdP roles).
 */
export function pointScope(ds: TowerStore, auth: AuthContext): PointScope {
  if (ds.noteUser(userRef(auth), auth.user.roles, new Date(towerNow()).toISOString(), { pinned: sub => state.scopes.has(sub), journal: false })) {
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
export function hasFullScope(ds: TowerStore, auth: AuthContext): boolean {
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

export function requireFullScope(ds: TowerStore, auth: AuthContext, event?: H3Event): void {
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
export async function findingInScope(id: string, auth: AuthContext, event?: H3Event): Promise<{ ds: TowerStore, finding: StoredFinding }> {
  const ds = await towerData()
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
export async function pointInScope(id: string, auth: AuthContext, event?: H3Event, target = `point:${id}`): Promise<{ ds: TowerStore, inventory: Inventory }> {
  const ds = await towerData()
  const inventory = ds.inventory.get(id)?.data
  const scope = pointScope(ds, auth)
  if (!inventory || !ds.isActivated(id)) throw notFound()
  if (scope !== 'all' && !scope.includes(id)) {
    logScopeDenied(event, auth, target)
    throw notFound()
  }
  return { ds, inventory }
}

/** Camera by id inside the user scope. The camera id starts with its point id (P-01-PAN-1). */
export async function cameraInScope(id: string, auth: AuthContext, event?: H3Event): Promise<{ ds: TowerStore, inventory: Inventory, camera: InventoryCamera }> {
  const { ds, inventory } = await pointInScope(id.slice(0, 4), auth, event, `camera:${id}`)
  const camera = inventory.cameras.find(c => c.cameraId === id)
  if (!camera) throw notFound()
  return { ds, inventory, camera }
}

/**
 * Best-effort write of a known user after a material change (`noteUser`). The request never waits for it and never
 * fails because of it: a lost write only delays the "last seen" of P9 until the next material change.
 */
function persistKnownUser(ds: TowerStore, sub: string): void {
  const user = ds.knownUsers.get(sub)
  if (!user) return
  const change: KnownUserNotedChange = { kind: 'known-user.noted', user: { ...user, roles: [...user.roles] } }
  void commitBounded([change]).catch(() => {
    console.info(JSON.stringify({ type: 'tower_persistence', action: 'known_user_not_saved', at: new Date().toISOString() }))
  })
}

/** Minute of an ISO time (`2026-11-13T19:02`): one "denied" entry per user, action and minute stays in the ring. */
const minuteOf = (iso: string) => iso.slice(0, 16)

/**
 * The evidence views and evidence requests of the audit: an action that starts with `prefix`, or one of `actions`.
 * The one definition of the class: the ring (`auditRingClass`) and the load from the database (persistence/sql/load.ts)
 * both use it.
 */
export const AUDIT_EVIDENCE_VIEWS = { prefix: 'evidence_view', actions: ['evidence_request'] } as const

/**
 * Class of an entry of the audit ring, in the order the entries leave it (`trimAudit`): `view` first, then `denied`,
 * then `kept` (configuration changes, exports and every other entry).
 */
export type AuditRingClass = 'view' | 'denied' | 'kept'
export function auditRingClass(e: Pick<AuditEntry, 'action' | 'result'>): AuditRingClass {
  if (e.action.startsWith(AUDIT_EVIDENCE_VIEWS.prefix) || (AUDIT_EVIDENCE_VIEWS.actions as readonly string[]).includes(e.action)) return 'view'
  return e.result === 'denied' ? 'denied' : 'kept'
}

/** The "denied" entry of the same user, action and minute that the ring already has, if any. */
function repeatedDenied(target: TowerState, entry: AuditEntry): AuditEntry | undefined {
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
function trimAudit(target: TowerState): void {
  if (target.audit.length <= AUDIT_MAX) return
  // Index 0 is the new entry: it never leaves at once, also when it is the only view or the only "denied" entry.
  const oldest = (match: (e: AuditEntry) => boolean) => {
    const index = target.audit.findLastIndex(match)
    return index > 0 ? index : -1
  }
  const oldestView = oldest(e => auditRingClass(e) === 'view')
  const oldestDenied = oldestView > 0 ? -1 : oldest(e => auditRingClass(e) === 'denied')
  const index = oldestView > 0 ? oldestView : oldestDenied > 0 ? oldestDenied : target.audit.length - 1
  target.audit.splice(index, 1)
}

/**
 * The entries that the ring keeps from a history (newest first): what `applyStateChange` leaves after it added every
 * entry of the history, oldest first. The newest entry stays; then the newest `kept` entries, then the newest
 * `denied` ones, then the newest views, up to `AUDIT_MAX` in all; a "denied" entry of the same user, action and minute
 * as an older one is dropped. The load from the database uses it (persistence/sql/load.ts). Returns newest first.
 */
export function auditRingOf(history: readonly AuditEntry[]): AuditEntry[] {
  const seen = new Set<string>()
  const unique: AuditEntry[] = []
  for (let i = history.length - 1; i >= 0; i--) {
    const e = history[i]!
    if (e.result === 'denied') {
      const key = `${e.action}\u0001${e.user.sub}\u0001${minuteOf(e.at)}`
      if (seen.has(key)) continue
      seen.add(key)
    }
    unique.push(e)
  }
  unique.reverse()
  const [newest, ...rest] = unique
  if (!newest) return []
  const keep = new Set<AuditEntry>([newest])
  for (const ringClass of ['kept', 'denied', 'view'] as const) {
    for (const e of rest) {
      if (keep.size >= AUDIT_MAX) break
      if (auditRingClass(e) === ringClass) keep.add(e)
    }
  }
  return unique.filter(e => keep.has(e))
}

const MAX_TRACE_PER_FINDING = 200
/** Zone versions kept per point (the newest). */
export const MAX_VERSIONS_PER_POINT = 100
/** Releases of the edge kept per point (the newest). The database keeps every row. */
export const MAX_RELEASES_PER_POINT = 20
/** On-demand reports kept in the state (P8). */
export const MAX_ON_DEMAND = 50

const copySchedule = (s: ReportSchedule): ReportSchedule => ({ ...s, recipients: [...s.recipients] })
/** The schedules of the code, a copy. */
export const defaultSchedules = (): ReportSchedule[] => DEFAULT_REPORT_SCHEDULES.map(copySchedule)
/** The event rules of the catalog in code, a copy (the state keeps its own after the first change). */
export const defaultEventRules = (): EventRule[] => EVENT_TYPE_CATALOG.map(r => ({ id: r.id, label: r.label, severity: r.severity, rule: r.rule, minConfidence: r.minConfidence, active: r.active, requirementIds: [...r.requirementIds], ...(r.params ? { params: { ...r.params } } : {}) }))

/** The durable zone state, created by the first change that needs it (a read never creates it). */
function zoneState(target: TowerState): ZoneStore {
  return (target.zones ??= { published: new Map(), drafts: new Map(), versions: new Map(), snapshots: new Map(), delivery: new Map(), draftBy: new Map() })
}

/**
 * The ONLY function that changes the durable fields of `TowerState`. It applies one change that is already committed
 * (`commitChanges`), or a change of a machine inside an edge message (`applyMachineChange`). It owns the bounds of the
 * state: the audit ring (`AUDIT_MAX`, one "denied" entry per user, action and minute) and the trace per finding.
 */
export function applyStateChange(target: TowerState, change: TowerStateChange): void {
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
    case 'release.published': {
      const release = structuredClone(change.release)
      const list = [release, ...(target.releases.get(release.pointId) ?? []).filter(r => r.releaseId !== release.releaseId)]
      if (list.length > MAX_RELEASES_PER_POINT) list.length = MAX_RELEASES_PER_POINT
      target.releases.set(release.pointId, list)
      return
    }
    case 'release.progress': {
      const release = target.releases.get(change.pointId)?.find(r => r.releaseId === change.releaseId)
      if (release) Object.assign(release, { status: change.status, phase: change.phase, progressPct: change.progressPct, errorCode: change.errorCode, updatedAt: change.at })
      return
    }
  }
}

/**
 * A change of the user state that a machine makes inside an edge message (an automatic incident, a zone delivery). It
 * applies now, like the rest of the message, and goes into the journal of the store: it commits with its message.
 */
export function applyMachineChange(ds: TowerStore, change: TowerStateChange): void {
  applyStateChange(state, change)
  ds.noteChange(structuredClone(change))
}

/** Log context of an audit change (request id and path), kept apart so that the change stays plain data. */
const auditLogContext = new WeakMap<AuditAddedChange, { requestId: string | undefined, path: string }>()

/**
 * The structured log line of an audit change (`type: 'audit'`), written for EVERY attempt, also when its commit failed.
 * `persisted`: true only when the entry is committed. `repeated`: a refused request that the ring already has for this
 * user, action and minute (not committed again on purpose).
 */
function writeAuditLog(change: AuditAddedChange, persisted: boolean, repeated = false): void {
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
    persisted,
    ...(repeated ? { repeated } : {}),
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
 * Commits the changes as one unit (`commitBounded`), then applies them in order. With `waitIngest`, it waits first for
 * the ingest chain. Nothing is applied when the wait or the commit fails: the error propagates (a timeout answers 503,
 * another failure a generic 500). The log line of each audit change is written in every case, with `persisted`.
 */
async function commitAndApply(changes: readonly TowerStateChange[], waitIngest: boolean): Promise<void> {
  if (!changes.length) return
  let persisted = false
  try {
    if (waitIngest) await waitForIngest()
    // From the commit to the apply, no reload from the database swaps the state (persistence/state-lock.ts).
    await withSharedState(async () => {
      try {
        await commitBounded(changes)
      }
      catch (error) {
        if (error instanceof CommitTimeoutError) throw createError({ statusCode: 503, statusMessage: 'Service unavailable' })
        throw error
      }
      persisted = true
      for (const change of changes) applyStateChange(state, change)
    })
  }
  finally {
    for (const change of changes) if (change.kind === 'audit.added') writeAuditLog(change, persisted)
  }
}

/** Waits for the ingest chain, then commits and applies (`commitAndApply`). For a write that needs no queue. */
export function commitChanges(changes: readonly TowerStateChange[]): Promise<void> {
  return commitAndApply(changes, true)
}

/** The commit function that `runAction` gives its task: the ingest chain was already waited for. */
export type CommitNow = (changes: readonly TowerStateChange[]) => Promise<void>
const commitNow: CommitNow = changes => commitAndApply(changes, false)

/** Tasks of one key that run or wait (`runAction`). Over it, 429 like the rate limit of the app. */
export const MAX_QUEUED_PER_KEY = 20
/** One chain per key; the entry leaves when its last task ends. */
const queues = new Map<string, { tail: Promise<unknown>, size: number }>()

/**
 * Runs a user action: a check of the state of now and its commit. It waits once for the ingest chain (503 after
 * `INGEST_WAIT_MS`), then runs `task` with `commit` (no second wait).
 * `key`: what conflicts. The tasks of one key run one at a time (first-wins rules: one decision per finding, every zone
 * action of a point reads the draft it changes, one id per export). Tasks of other keys never wait for them. Keys:
 * `finding:<id>`, `zones:<pointId>`, `releases:<pointId>`, `scope:<sub>`, `event-rules`, `report-schedules`, `reports`, `evidence-export`.
 * `null`: no conflict, no queue. At most `MAX_QUEUED_PER_KEY` tasks per key: the next one gets 429.
 * A task that checks a point scope checks it again inside the task, right before its commit (`requirePointInScopeNow`).
 */
export async function runAction<T>(key: string | null, task: (commit: CommitNow) => Promise<T>): Promise<T> {
  await waitForIngest()
  if (key === null) return task(commitNow)
  const queue = queues.get(key) ?? { tail: Promise.resolve(), size: 0 }
  if (queue.size >= MAX_QUEUED_PER_KEY) throw createError({ statusCode: 429, statusMessage: 'Too many requests' })
  queue.size++
  queues.set(key, queue)
  const run = queue.tail.then(() => task(commitNow))
  queue.tail = run.catch(() => undefined)
  try {
    return await run
  }
  finally {
    if (--queue.size === 0 && queues.get(key) === queue) queues.delete(key)
  }
}

/**
 * The user side of an action that a helper runs in its queue (zones, schedules, report requests): `audit` builds the
 * audit change from the result (same commit), `recheck` checks the scope of now as the first step of the task
 * (`requirePointInScopeNow`, `requireFullScopeNow`).
 */
export interface ActionUser<T = void> {
  audit: (result: T) => TowerStateChange
  recheck: () => Promise<void>
}

/** Scope changes (`scope.set`) on their way to the database, per user `sub` (`trackScopeChange`). */
const scopeChanges = new Map<string, Promise<unknown>>()

/**
 * Marks the commit of a scope change of `sub` while it runs: a check of the scope of that user waits for it
 * (`requirePointInScopeNow`), so an action never commits with a scope that an administrator is removing.
 */
export async function trackScopeChange(sub: string, commit: Promise<void>): Promise<void> {
  const pending = commit.catch(() => undefined)
  scopeChanges.set(sub, pending)
  try {
    await commit
  }
  finally {
    if (scopeChanges.get(sub) === pending) scopeChanges.delete(sub)
  }
}

/**
 * The point scope check of `findingInScope` and `pointInScope` again, with the scope of now: inside a `runAction` task,
 * right before its commit. An administrator may have changed the scope while the request waited. Same rule, same 404,
 * same security event.
 */
export async function requirePointInScopeNow(ds: TowerStore, auth: AuthContext, pointId: string, event: H3Event, target: string): Promise<void> {
  await scopeChanges.get(auth.user.sub)
  const scope = pointScope(ds, auth)
  if (scope !== 'all' && !scope.includes(pointId)) {
    logScopeDenied(event, auth, target)
    throw notFound()
  }
}

/** `requireFullScope` again, with the scope of now: inside a `runAction` task, right before its commit (403). */
export async function requireFullScopeNow(ds: TowerStore, auth: AuthContext, event: H3Event): Promise<void> {
  await scopeChanges.get(auth.user.sub)
  requireFullScope(ds, auth, event)
}

/**
 * The audit change of an action (PR-4), not committed yet: a handler puts it in the same commit as the action.
 * `at`: the time of the entry when the caller needs the same value elsewhere (an export signs it).
 */
export function auditChange(event: H3Event, auth: AuthContext, action: string, target: AuditEntry['target'], reason: string | null = null, result: AuditEntry['result'] = 'ok', at: string = new Date(towerNow()).toISOString()): AuditAddedChange {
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
 * Audit entry (PR-4) of an action that changes nothing else: committed, then kept in the ring. Every call writes the
 * structured log line, also when the commit fails (`persisted: false`; the error then propagates). The ring keeps one
 * "denied" entry per user, action and minute: a repeated refused request is not committed again and cannot push out
 * other entries. A handler with a side effect outside the state (a command to the edge, a lock, a live session) awaits
 * this call FIRST and acts only after it resolved (SEG-04).
 */
export async function audit(event: H3Event, auth: AuthContext, action: string, target: AuditEntry['target'], reason: string | null = null, result: AuditEntry['result'] = 'ok', at: string = new Date(towerNow()).toISOString()): Promise<AuditEntry> {
  const change = auditChange(event, auth, action, target, reason, result, at)
  const repeated = repeatedDenied(state, change.entry)
  if (repeated) {
    writeAuditLog(change, false, true)
    return repeated
  }
  await commitChanges([change])
  return change.entry
}

/**
 * Audit entry of a refused request (result "denied"). The refusal must not depend on the commit: when the commit fails,
 * the log line keeps the attempt (`persisted: false`) and the caller still throws its own refusal (404, 409, 423...).
 * Call it after the security event of the refusal, if any.
 */
export async function auditDenied(event: H3Event, auth: AuthContext, action: string, target: AuditEntry['target'], reason: string | null = null): Promise<void> {
  try {
    await audit(event, auth, action, target, reason, 'denied')
  }
  catch {
    // The log line of `audit` was written with `persisted: false`.
  }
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
export function nextIncidentId(ds: TowerStore): string {
  let top = state.incidentSequence
  for (const i of ds.incidents) top = Math.max(top, incidentNumber(i.id))
  for (const i of state.incidents) top = Math.max(top, incidentNumber(i.id))
  state.incidentSequence = top + 1
  return `INC-${String(top + 1).padStart(4, '0')}`
}

/**
 * Commits an evidence export (ADR 0021) with the next export id of the local year. The sequence restarts on the first
 * export of a new local year. `build` gets the id and returns the changes of the export (trace and audit) and its
 * result: they commit in one unit with the new sequence value. `build` runs inside the queue: it checks the point scope
 * of now first (`requirePointInScopeNow`). Exports run one at a time (key `evidence-export`), so two exports never get
 * the same id, and a failed commit leaves the sequence as it was (no gap). After a failed commit the next export reads
 * the stored counter first (`storedSequenceFloor`): a commit that timed out but committed keeps its id.
 */
export function commitExport<T>(nowMs: number, build: (exportId: string) => Promise<{ changes: TowerStateChange[], result: T }>): Promise<T> {
  return runAction('evidence-export', async (commit) => {
    const year = localYear(nowMs)
    const stored = await storedSequenceFloor({ kind: 'export', year })
    const last = Math.max(state.exportSequence?.year === year ? state.exportSequence.last : 0, stored) + 1
    const { changes, result } = await build(formatExportId(year, last))
    await commitNumbered({ kind: 'export', year }, commit, [{ kind: 'export.sequence', year, last }, ...changes])
    return result
  })
}

/**
 * Sequences whose last numbered commit failed (`commitNumbered`). The outcome of a failed commit can be unknown: a
 * commit that timed out on the client may have committed on the server, and then the database has a number that the
 * memory does not have. A load from the database clears the list.
 */
const unsureSequences = new Set<string>()
const sequenceKey = (sequence: TowerSequence) => (sequence.kind === 'export' ? `export:${sequence.year}` : `${sequence.kind}:${sequence.pointId}`)

/**
 * The highest stored number of a sequence whose last commit failed (0 for a sure sequence, or without a durable
 * store). The next number is one more than this and the number of the memory. Call it inside the queue of the
 * sequence, before the number is given. 503 when the database cannot answer: the sequence stays unsure.
 */
export async function storedSequenceFloor(sequence: TowerSequence): Promise<number> {
  const key = sequenceKey(sequence)
  if (!unsureSequences.has(key)) return 0
  let stored: number
  try {
    stored = await readBounded(async (persistence, options) => (persistence.storedSequence ? persistence.storedSequence(sequence, options) : 0))
  }
  catch {
    throw createError({ statusCode: 503, statusMessage: 'Service unavailable' })
  }
  unsureSequences.delete(key)
  return stored
}

/** Commits the changes of a numbered action. A failure marks the sequence unsure (`storedSequenceFloor`) and propagates. */
export async function commitNumbered(sequence: TowerSequence, commit: CommitNow, changes: readonly TowerStateChange[]): Promise<void> {
  try {
    await commit(changes)
  }
  catch (error) {
    unsureSequences.add(sequenceKey(sequence))
    throw error
  }
}

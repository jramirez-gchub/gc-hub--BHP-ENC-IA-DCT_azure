// Data access of the Ola 1 handlers (ADR 0020): the store (server/store) plus the state that users create.
// Sources (development only): the seed (`NUXT_OLA1_SEED_DIR`) and the live ingestion (`NUXT_OLA1_EDGE_ENABLED`).
// The user state is per server process and is lost on restart (ADR 0013: no database).
import type { H3Event } from 'h3'
import type { InventoryCamera, Inventory } from '@gchub/edge-contract'
import type { AuthContext } from '~~/server/utils/authz'
import type { PointScope } from '../../shared/ola1-compute'
import type { Envelope, FindingReview, Incident, StreamEvent, TraceEntry, UserRef } from '../../shared/ola1'
import type { EventRule, ZoneDelivery, Zone, ZoneVersion } from '../../shared/ola1-config'
import type { Report, ReportSchedule } from '../../shared/ola1-reports'
import { edgeModeActive } from '../edge/config'
import { isProduction, seedStartDecision, sourceConfig } from '../store/config'
import { ensureSeedLoader } from '../store/loader'
import type { Ola1Store, StoredFinding } from '../store/store'
import { ola1Now, ola1Store, onOla1StoreSwapped } from '../store/store'

export type { Ola1Store, StoredFinding } from '../store/store'

export interface AuditEntry {
  id: string
  at: string
  action: string
  user: UserRef
  role: string
  target: { kind: string, id: string, code?: string, version?: number } | null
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
  /** Zone drafts, published versions and history after the first read (P9). */
  zones: ZoneStore | null
  /** Event rules after the first change (P9). Defaults in shared/ola1-catalog.ts. */
  rules: EventRule[] | null
  /**
   * Point scope per user set in P9 by an administrator. It wins over the initial scope of the seed and the default
   * scope, and it survives a seed reload (it is user state, not part of the store).
   */
  scopes: Map<string, 'all' | string[]>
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
    zones: null,
    rules: null,
    scopes: new Map(),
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
  ds.noteUser(userRef(auth), auth.user.roles, new Date(ola1Now()).toISOString(), { pinned: sub => state.scopes.has(sub) })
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
export function requireFullScope(ds: Ola1Store, auth: AuthContext): void {
  if (!hasFullScope(ds, auth)) throw createError({ statusCode: 403, statusMessage: 'Forbidden' })
}

/** Finding with the decisions and preservations of the users applied. */
export function currentFinding(f: StoredFinding): StoredFinding {
  const review = state.reviews.get(f.id)
  return review || state.preserved.has(f.id) ? { ...f, review: review ?? f.review, preserved: f.preserved || state.preserved.has(f.id) } : f
}

const notFound = () => createError({ statusCode: 404, statusMessage: 'Not found' })

/** Finding by id inside the user scope. Out of scope, unpublished and unknown ids are the same 404. */
export async function findingInScope(id: string, auth: AuthContext): Promise<{ ds: Ola1Store, finding: StoredFinding }> {
  const ds = await ola1Data()
  const raw = ds.findingsById.get(id)
  const scope = pointScope(ds, auth)
  if (!raw || !raw.publishedAt || (scope !== 'all' && !scope.includes(raw.pointId))) throw notFound()
  return { ds, finding: currentFinding(raw) }
}

/** An activated point inside the user scope. A point that is not activated has no data: 404 like an unknown point. */
export async function pointInScope(id: string, auth: AuthContext): Promise<{ ds: Ola1Store, inventory: Inventory }> {
  const ds = await ola1Data()
  const inventory = ds.inventory.get(id)?.data
  const scope = pointScope(ds, auth)
  if (!inventory || !ds.isActivated(id) || (scope !== 'all' && !scope.includes(id))) throw notFound()
  return { ds, inventory }
}

/** Camera by id inside the user scope. The camera id starts with its point id (P-01-TOP). */
export async function cameraInScope(id: string, auth: AuthContext): Promise<{ ds: Ola1Store, inventory: Inventory, camera: InventoryCamera }> {
  const { ds, inventory } = await pointInScope(id.slice(0, 4), auth)
  const camera = inventory.cameras.find(c => c.cameraId === id)
  if (!camera) throw notFound()
  return { ds, inventory, camera }
}

/** Audit entry (PR-4). Kept in memory and written as a structured log line without personal data. */
export function audit(event: H3Event, auth: AuthContext, action: string, target: AuditEntry['target'], reason: string | null = null, result: AuditEntry['result'] = 'ok') {
  const entry: AuditEntry = {
    id: crypto.randomUUID(),
    at: new Date(ola1Now()).toISOString(),
    action,
    user: userRef(auth),
    role: auth.user.roles.join(','),
    target,
    reason,
    result,
  }
  state.audit.unshift(entry)
  if (state.audit.length > AUDIT_MAX) {
    // Evidence views and evidence requests are the most frequent entries: drop the oldest one first, so they never push
    // out a configuration change.
    const oldestView = state.audit.findLastIndex(e => e.action.startsWith('evidence_view') || e.action === 'evidence_request')
    state.audit.splice(oldestView >= 0 ? oldestView : state.audit.length - 1, 1)
  }
  console.info(JSON.stringify({
    type: 'audit',
    action,
    sub: auth.user.sub,
    target: target ? `${target.kind}:${target.id}` : undefined,
    result,
    path: getRequestURL(event).pathname,
    at: entry.at,
  }))
  return entry
}

export function publish(event: StreamEvent) {
  for (const listener of state.listeners) listener(event)
}

const MAX_TRACE_PER_FINDING = 200
export function addTrace(id: string, entry: TraceEntry) {
  const list = state.extraTrace.get(id) ?? []
  list.push(entry)
  if (list.length > MAX_TRACE_PER_FINDING) list.splice(0, list.length - MAX_TRACE_PER_FINDING)
  state.extraTrace.set(id, list)
}

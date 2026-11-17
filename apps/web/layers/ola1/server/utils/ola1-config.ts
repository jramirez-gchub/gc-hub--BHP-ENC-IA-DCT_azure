// P9 · Configuración. Zones have a published version and a draft per point. The first version of a point is the
// zone list of its `inventory` (what the edge applies). Event rules and schedules have defaults in code. Changes are
// user state: they stay in memory until the server restarts (ADR 0013).
import type { AuthContext } from '~~/server/utils/authz'
import type { UserRef } from '../../shared/ola1'
import { EVENT_TYPE_LABELS, ZONE_KIND_LABELS } from '../../shared/ola1'
import type { PointScope } from '../../shared/ola1-compute'
import { inScope } from '../../shared/ola1-compute'
import type { AuditQuery, AuditResponse, AuditRow, EventRule, ModelsResponse, UsersResponse, Zone, ZoneCreate, ZoneDelivery, ZonesResponse, ZoneUpdate, ZoneVersion } from '../../shared/ola1-config'
import { auditActionLabel, zoneChanges, zoneIdFor } from '../../shared/ola1-config'
import { EVENT_TYPE_CATALOG } from '../../shared/ola1-catalog'
import { isEdgePoint } from '../edge/cloud'
import type { Ola1Store } from '../store/store'
import { ola1Now } from '../store/store'
import type { ZoneStore } from './ola1-data'
import { defaultPointScope, envelope, ola1State, pointScope, seedScopeWithin, userRef } from './ola1-data'
import { pointOnline } from './ola1-views'

const SYSTEM: UserRef = { sub: 'system', name: 'Configuración inicial', initials: 'CI' }
const clone = (zones: readonly Zone[]): Zone[] => zones.map(z => ({ ...z, polygon: z.polygon.map(p => [p[0], p[1]] as [number, number]), cameraIds: [...z.cameraIds], activeEventTypeIds: [...z.activeEventTypeIds] }))
const key = (pointId: string, version: number) => `${pointId}:${version}`
/** "Z-P01-ACC" -> "P-01". */
export const zonePointId = (zoneId: string) => `P-${zoneId.slice(3, 5)}`

// ---------------------------------------------------------------- zones
/**
 * First version of a point: the zones of its inventory, with the version that the edge reports (`zonesVersion`, at
 * least 1). The next publication is that version + 1, so the edge never gets an older version. Created when P9 first
 * reads the point.
 */
function ensurePoint(ds: Ola1Store, store: ZoneStore, pointId: string): void {
  if (store.published.has(pointId) || !ds.isActivated(pointId)) return
  const inventory = ds.inventory.get(pointId)!.data
  const version = Math.max(1, inventory.zonesVersion)
  // The reference image of a zone is the snapshot of the first panoramic camera of the point.
  const reference = (inventory.cameras.find(c => c.role === 'panoramic') ?? inventory.cameras[0])?.cameraId
  const zones: Zone[] = ds.currentZones(pointId).map(z => ({ ...z, polygon: z.polygon.map(p => [p[0], p[1]] as [number, number]), cameraIds: [...z.cameraIds], activeEventTypeIds: [...z.activeEventTypeIds], publishedVersion: version, draftVersion: null, referenceImageUrl: reference ? `/api/ola1/cameras/${reference}/snapshot` : '' }))
  store.published.set(pointId, zones)
  store.snapshots.set(key(pointId, version), clone(zones))
  store.delivery.set(pointId, 'delivered')
  store.versions.set(pointId, [{ version, pointId, publishedAt: inventory.activatedAt, by: SYSTEM, reason: 'Zonas del inventario del punto.', status: 'delivered', changes: ['Crea las zonas del punto'] }])
}

export function zoneStore(ds: Ola1Store, pointId?: string): ZoneStore {
  const state = ola1State()
  state.zones ??= { published: new Map(), drafts: new Map(), versions: new Map(), snapshots: new Map(), delivery: new Map(), draftBy: new Map() }
  if (pointId) ensurePoint(ds, state.zones, pointId)
  else for (const p of ds.points) ensurePoint(ds, state.zones, p.id)
  return state.zones
}

const publishedVersion = (store: ZoneStore, pointId: string) => store.versions.get(pointId)?.[0]?.version ?? 0
const isOnline = (ds: Ola1Store, pointId: string) => pointOnline(ds, pointId)

/** Zones of the published version. The other screens (P3) read the zones from here. */
export function publishedZones(ds: Ola1Store, pointId: string): Zone[] {
  return zoneStore(ds, pointId).published.get(pointId) ?? []
}

/** `withDraft` is false for users without `ola1-config:write`: they see only the published version. */
export function zonesView(ds: Ola1Store, pointId: string, withDraft = true): ZonesResponse {
  const store = zoneStore(ds, pointId)
  const published = store.published.get(pointId) ?? []
  const draft = withDraft ? store.drafts.get(pointId) : undefined
  const version = publishedVersion(store, pointId)
  const changes = draft ? zoneChanges(published, draft) : []
  const changed = (z: Zone) => {
    const old = published.find(p => p.id === z.id)
    return !old || zoneChanges([old], [z]).length > 0
  }
  return {
    ...envelope(ds),
    pointId,
    items: (draft ?? published).map(z => ({ ...z, publishedVersion: version, draftVersion: draft && changed(z) ? version + 1 : null })),
    published: published.map(z => ({ ...z, publishedVersion: version, draftVersion: null })),
    publishedVersion: version,
    delivery: store.delivery.get(pointId) ?? 'delivered',
    draft: draft && changes.length ? { version: version + 1, changes } : null,
    pointOnline: isOnline(ds, pointId),
  }
}

function workingCopy(store: ZoneStore, pointId: string): Zone[] {
  let draft = store.drafts.get(pointId)
  if (!draft) {
    draft = clone(store.published.get(pointId) ?? [])
    store.drafts.set(pointId, draft)
  }
  return draft
}
/** Removes the draft of a point and its author. */
function dropDraft(store: ZoneStore, pointId: string): boolean {
  store.draftBy.delete(pointId)
  return store.drafts.delete(pointId)
}
/** A draft equal to the published version is not a draft. Else `by` (when given) becomes the author of the draft. */
function prune(store: ZoneStore, pointId: string, by?: UserRef) {
  const draft = store.drafts.get(pointId)
  if (draft && !zoneChanges(store.published.get(pointId) ?? [], draft).length) dropDraft(store, pointId)
  else if (draft && by) store.draftBy.set(pointId, by)
}

/**
 * True when every vertex is inside the site plan of the point (`inventory.plan.extent`, the terrain of the point).
 * A zone outside the terrain cannot be watched by a camera of the point. A point without a plan accepts the schema
 * limit only (`VERTEX_LIMIT_M`).
 */
export function polygonInsidePlan(ds: Ola1Store, pointId: string, polygon: readonly (readonly number[])[]): boolean {
  const extent = ds.inventory.get(pointId)?.data.plan?.extent
  if (!extent) return true
  return polygon.every(([x = Number.NaN, y = Number.NaN]) => x >= extent.minX && x <= extent.maxX && y >= extent.minY && y <= extent.maxY)
}

/** Saves a zone in the draft of its point. Returns false if the zone does not exist. `by`: the user who saves it. */
export function saveZone(ds: Ola1Store, zoneId: string, update: ZoneUpdate, by?: UserRef): boolean {
  const pointId = zonePointId(zoneId)
  const store = zoneStore(ds, pointId)
  const zone = workingCopy(store, pointId).find(z => z.id === zoneId)
  if (zone) Object.assign(zone, { ...update, kindLabel: ZONE_KIND_LABELS[update.kind] })
  prune(store, pointId, by)
  return !!zone
}

export const MAX_ZONES_PER_POINT = 40
const MAX_VERSIONS_PER_POINT = 100

/** New zone in the draft, or null at the limit of zones per point. `by`: the user who creates it. */
export function createZone(ds: Ola1Store, body: ZoneCreate, by?: UserRef): Zone | null {
  const store = zoneStore(ds, body.pointId)
  const draft = workingCopy(store, body.pointId)
  if (draft.length >= MAX_ZONES_PER_POINT) return null
  const taken = new Set([...draft, ...(store.published.get(body.pointId) ?? [])].map(z => z.id))
  const inventoryCameras = ds.inventory.get(body.pointId)?.data.cameras ?? []
  const cameras = inventoryCameras.map(c => c.cameraId)
  const reference = (inventoryCameras.find(c => c.role === 'panoramic') ?? inventoryCameras[0])?.cameraId
  let id: string
  try {
    id = zoneIdFor(body.pointId, body.name, taken)
  }
  catch {
    // No free id for this name: the caller answers 409.
    return null
  }
  const zone: Zone = {
    id,
    pointId: body.pointId,
    name: body.name,
    kind: body.kind,
    kindLabel: ZONE_KIND_LABELS[body.kind],
    polygon: body.polygon,
    cameraIds: cameras,
    activeEventTypeIds: body.activeEventTypeIds,
    schedule: body.schedule,
    publishedVersion: publishedVersion(store, body.pointId),
    draftVersion: publishedVersion(store, body.pointId) + 1,
    referenceImageUrl: reference ? `/api/ola1/cameras/${reference}/snapshot` : '',
  }
  draft.push(zone)
  prune(store, body.pointId, by)
  return zone
}

export function deleteZone(ds: Ola1Store, zoneId: string, by?: UserRef): boolean {
  const pointId = zonePointId(zoneId)
  const store = zoneStore(ds, pointId)
  const draft = workingCopy(store, pointId)
  const index = draft.findIndex(z => z.id === zoneId)
  if (index >= 0) draft.splice(index, 1)
  prune(store, pointId, index >= 0 ? by : undefined)
  return index >= 0
}

export function discardDraft(ds: Ola1Store, pointId: string): boolean {
  return dropDraft(zoneStore(ds, pointId), pointId)
}

/** Publishes the draft as a new version. Null if there is no change to publish. */
export function publishZones(ds: Ola1Store, auth: AuthContext, pointId: string, reason: string): ZoneVersion | null {
  const store = zoneStore(ds, pointId)
  const draft = store.drafts.get(pointId)
  const changes = draft ? zoneChanges(store.published.get(pointId) ?? [], draft) : []
  if (!draft || !changes.length) return null
  const version = publishedVersion(store, pointId) + 1
  // A version for a point with a live edge is delivered only when the edge confirms it (cfg/ack).
  const delivery: ZoneDelivery = !isEdgePoint(pointId) && isOnline(ds, pointId) ? 'delivered' : 'pending_delivery'
  const zones = clone(draft).map(z => ({ ...z, publishedVersion: version, draftVersion: null }))
  const entry: ZoneVersion = { version, pointId, publishedAt: new Date(ola1Now()).toISOString(), by: userRef(auth), reason, status: delivery, changes }
  store.published.set(pointId, zones)
  store.snapshots.set(key(pointId, version), clone(zones))
  store.delivery.set(pointId, delivery)
  const history = [entry, ...(store.versions.get(pointId) ?? [])]
  // Keep the newest versions. The zones of a dropped version are dropped too.
  for (const old of history.splice(MAX_VERSIONS_PER_POINT)) store.snapshots.delete(key(pointId, old.version))
  store.versions.set(pointId, history)
  dropDraft(store, pointId)
  return entry
}

/**
 * Copies the zones of an old version to the draft. False if the server has no snapshot of it, or if it is the
 * published version (the history marks both `restorable: false`). `by`: the user who restores it.
 */
export function restoreVersion(ds: Ola1Store, pointId: string, version: number, by?: UserRef): boolean {
  const store = zoneStore(ds, pointId)
  const snapshot = store.snapshots.get(key(pointId, version))
  if (!snapshot || version === publishedVersion(store, pointId)) return false
  store.drafts.set(pointId, clone(snapshot))
  prune(store, pointId, by)
  return true
}

export function zoneVersions(ds: Ola1Store, pointId: string, withDraft = true): ZoneVersion[] {
  const store = zoneStore(ds, pointId)
  const view = zonesView(ds, pointId, withDraft)
  const published = (store.versions.get(pointId) ?? []).map(v => ({ ...v, restorable: store.snapshots.has(key(pointId, v.version)) && v.version !== view.publishedVersion }))
  // The draft row names the user who last changed the draft, like the rows of the published versions.
  return view.draft ? [{ version: view.draft.version, pointId, publishedAt: null, by: store.draftBy.get(pointId) ?? SYSTEM, reason: null, status: 'draft', changes: view.draft.changes }, ...published] : published
}

// ---------------------------------------------------------------- event rules
/** Event rules: the defaults of the catalog in code, then the changes of P9. */
export function eventRules(): EventRule[] {
  const state = ola1State()
  state.rules ??= EVENT_TYPE_CATALOG.map(r => ({ id: r.id, label: r.label, severity: r.severity, rule: r.rule, minConfidence: r.minConfidence, active: r.active, requirementIds: [...r.requirementIds], ...(r.params ? { params: { ...r.params } } : {}) }))
  return state.rules
}

// ---------------------------------------------------------------- users and models
/**
 * Known users: the actors of the history (seed audit and reviews) and every user with a session (`pointScope` records
 * them). Roles come from the IdP: the session roles, or the role of the history. Only the point scope is stored here.
 */
export function usersView(ds: Ola1Store, auth: AuthContext): UsersResponse {
  pointScope(ds, auth)
  const state = ola1State()
  const policy = defaultPointScope()
  // Same order as `pointScope()`: the scope of P9, the seed scope inside the default policy, the default policy.
  const scopeOf = (sub: string): PointScope => {
    const own = state.scopes.get(sub)
    if (own) return own
    const seeded = ds.seedScopes.get(sub)
    return seeded ? seedScopeWithin(seeded, policy) : policy
  }
  return {
    ...envelope(ds),
    items: [...ds.knownUsers.values()]
      .sort((a, b) => a.name.localeCompare(b.name, 'es'))
      .map((u) => {
        const scope = scopeOf(u.sub)
        return { sub: u.sub, name: u.name, initials: u.initials, roles: u.roles, pointScope: scope === 'all' ? 'all' as const : [...scope] }
      }),
    note: 'Los roles vienen del IdP (OIDC). La plataforma solo guarda el alcance por punto.',
    points: ds.points.filter(p => ds.isActivated(p.id)).map(p => ({ id: p.id, name: p.name })),
  }
}


/**
 * Model and rule versions (IND-14): every version that a finding or an inventory reports, with the first and last time
 * it was seen. `active`: an inventory or an edge state of the scope reports it now. The approval of BHP has no source
 * yet: `approvedByBhp` is null ("Sin datos").
 */
export function modelsView(ds: Ola1Store, scope: PointScope): ModelsResponse {
  const current = new Map<string, Set<string>>()
  const currentRules = new Set<string>()
  const byPoint = ds.points.filter(p => ds.isActivated(p.id) && inScope(scope, p.id)).map((p) => {
    const presence = ds.presence.get(p.id)
    const inventory = ds.inventory.get(p.id)!.data
    const modelVersion = presence?.state?.modelVersion ?? inventory.modelVersion
    const rulesVersion = presence?.state?.rulesVersion ?? inventory.rulesVersion
    current.set(modelVersion, (current.get(modelVersion) ?? new Set()).add(p.id))
    currentRules.add(rulesVersion)
    return { pointId: p.id, name: p.name, modelVersion, rulesVersion }
  })
  const seen = new Map<string, { from: string, to: string }>()
  const seenRules = new Set<string>()
  for (const f of ds.findings) {
    if (!inScope(scope, f.pointId)) continue
    const s = seen.get(f.modelVersion)
    if (!s) seen.set(f.modelVersion, { from: f.capturedAt, to: f.capturedAt })
    else {
      if (f.capturedAt < s.from) s.from = f.capturedAt
      if (f.capturedAt > s.to) s.to = f.capturedAt
    }
    seenRules.add(f.rulesVersion)
  }
  for (const id of current.keys()) if (!seen.has(id)) seen.set(id, { from: '', to: '' })
  const items = [...seen.entries()].map(([id, s]) => {
    const points = [...(current.get(id) ?? [])].sort()
    return {
      id,
      kind: 'detector',
      status: points.length ? 'active' : 'retired',
      activeFrom: s.from || null,
      activeTo: points.length ? null : s.to || null,
      approvedByBhp: null,
      notes: points.length ? 'Versión que informa el borde.' : 'Versión de hallazgos anteriores.',
      ...(points.length ? { points } : {}),
    }
  }).sort((a, b) => (a.activeFrom ?? '').localeCompare(b.activeFrom ?? ''))
  return {
    ...envelope(ds),
    items,
    rules: [...new Set([...seenRules, ...currentRules])].sort().map(id => ({ id, status: currentRules.has(id) ? 'active' : 'retired' })),
    byPoint,
  }
}

// ---------------------------------------------------------------- audit
/**
 * Audit rows: actions of this server process and the history of the seed, newest first. No IP address. Every row
 * carries its source: a seed row is simulated history (it may name any development user) and is marked as such.
 */
export function auditRows(ds: Ola1Store): AuditRow[] {
  const row = (e: Omit<AuditRow, 'actionLabel' | 'source'>, source: AuditRow['source']): AuditRow => ({ id: e.id, at: e.at, action: e.action, actionLabel: auditActionLabel(e.action), user: e.user, role: e.role, target: e.target, reason: e.reason, result: e.result, source })
  return [...ola1State().audit.map(e => row(e, 'live')), ...ds.seedAudit.map(e => row(e, e.source))].sort((a, b) => b.at.localeCompare(a.at))
}

export function filterAudit(rows: readonly AuditRow[], q: Pick<AuditQuery, 'action' | 'user' | 'result'>): AuditRow[] {
  return rows.filter(r => (!q.action || r.action === q.action) && (!q.user || r.user.sub === q.user) && (!q.result || r.result === q.result))
}

export function auditPage(ds: Ola1Store, q: AuditQuery): AuditResponse {
  const all = auditRows(ds)
  const filtered = filterAudit(all, q)
  const start = (q.page - 1) * q.pageSize
  const users = new Map(all.map(r => [r.user.sub, r.user]))
  return {
    ...envelope(ds),
    items: filtered.slice(start, start + q.pageSize),
    total: filtered.length,
    page: q.page,
    pageSize: q.pageSize,
    actions: [...new Map(all.map(r => [r.action, r.actionLabel])).entries()].map(([id, label]) => ({ id, label })).sort((a, b) => a.label.localeCompare(b.label, 'es')),
    users: [...users.values()].sort((a, b) => a.name.localeCompare(b.name, 'es')),
  }
}

export const eventLabel = (id: string) => EVENT_TYPE_LABELS[id as keyof typeof EVENT_TYPE_LABELS] ?? id

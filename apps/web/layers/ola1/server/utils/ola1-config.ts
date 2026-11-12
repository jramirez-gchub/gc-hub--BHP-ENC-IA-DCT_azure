// P9 · Configuración (mock mode). Zones have a published version and a draft per point.
// The first read copies the fixtures to memory. Changes stay in memory until the server restarts.
import type { AuthContext } from '~~/server/utils/authz'
import type { UserRef } from '../../shared/ola1'
import { EVENT_TYPE_LABELS, ZONE_KIND_LABELS } from '../../shared/ola1'
import type { PointScope } from '../../shared/ola1-compute'
import { inScope } from '../../shared/ola1-compute'
import type { AuditQuery, AuditResponse, AuditRow, EventRule, ModelsResponse, UsersResponse, Zone, ZoneCreate, ZoneDelivery, ZonesResponse, ZoneUpdate, ZoneVersion } from '../../shared/ola1-config'
import { auditActionLabel, zoneChanges, zoneIdFor } from '../../shared/ola1-config'
import { isEdgePoint } from '../edge/cloud'
import { overlayRow } from '../edge/live'
import type { Ola1Dataset, ZoneStore } from './ola1-mock'
import { envelope, mockNow, ola1State, userRef } from './ola1-mock'

const SYSTEM: UserRef = { sub: 'system', name: 'Configuración inicial', initials: 'CI' }
const clone = (zones: readonly Zone[]): Zone[] => zones.map(z => ({ ...z, polygon: z.polygon.map(p => [p[0], p[1]] as [number, number]), cameraIds: [...z.cameraIds], activeEventTypeIds: [...z.activeEventTypeIds] }))
const key = (pointId: string, version: number) => `${pointId}:${version}`
/** "Z-P01-ACC" -> "P-01". */
export const zonePointId = (zoneId: string) => `P-${zoneId.slice(3, 5)}`

// ---------------------------------------------------------------- zones
export function zoneStore(ds: Ola1Dataset): ZoneStore {
  const state = ola1State()
  if (state.zones) return state.zones
  const store: ZoneStore = { published: new Map(), drafts: new Map(), versions: new Map(), snapshots: new Map(), delivery: new Map() }
  for (const point of ds.points.filter(p => p.activation === 'active')) {
    const zones = clone(ds.api.zones.filter(z => z.pointId === point.id)).map(z => ({ ...z, draftVersion: null }))
    const version = zones[0]?.publishedVersion ?? 1
    const fixture = ds.api.zoneVersions.get(point.id)
    store.published.set(point.id, zones)
    store.snapshots.set(key(point.id, version), clone(zones))
    store.delivery.set(point.id, 'delivered')
    store.versions.set(point.id, fixture
      ? fixture.filter(v => v.status !== 'draft').map(v => ({ ...v, status: 'delivered' as const }))
      : [{ version, pointId: point.id, publishedAt: point.activatedAt, by: SYSTEM, reason: 'Configuración inicial del punto.', status: 'delivered', changes: ['Crea las zonas del punto'] }])
    // The fixtures have one draft: "Uso de celular" active in the exclusion zone of P-01 (zones.versions.P-01.json).
    const drafted = ds.api.zones.filter(z => z.pointId === point.id && z.draftVersion !== null)
    if (drafted.length) {
      store.drafts.set(point.id, clone(zones).map(z => (drafted.some(d => d.id === z.id) && !z.activeEventTypeIds.includes('phone_use') ? { ...z, activeEventTypeIds: [...z.activeEventTypeIds, 'phone_use' as const] } : z)))
    }
  }
  state.zones = store
  return store
}

const publishedVersion = (store: ZoneStore, pointId: string) => store.versions.get(pointId)?.[0]?.version ?? 0
const isOnline = (ds: Ola1Dataset, pointId: string) => {
  const row = ds.api.points.items.find(p => p.id === pointId)
  // Sim mode: the live status of the edge decides if a zone version is delivered.
  return (row ? overlayRow(row) : undefined)?.status !== 'offline'
}

/** Zones of the published version. The other screens (P3) read the zones from here. */
export function publishedZones(ds: Ola1Dataset, pointId: string): Zone[] {
  return zoneStore(ds).published.get(pointId) ?? []
}

/** `withDraft` is false for users without `ola1-config:write`: they see only the published version. */
export function zonesView(ds: Ola1Dataset, pointId: string, withDraft = true): ZonesResponse {
  const store = zoneStore(ds)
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
/** A draft equal to the published version is not a draft. */
function prune(store: ZoneStore, pointId: string) {
  const draft = store.drafts.get(pointId)
  if (draft && !zoneChanges(store.published.get(pointId) ?? [], draft).length) store.drafts.delete(pointId)
}

/** Saves a zone in the draft of its point. Returns false if the zone does not exist. */
export function saveZone(ds: Ola1Dataset, zoneId: string, update: ZoneUpdate): boolean {
  const store = zoneStore(ds)
  const pointId = zonePointId(zoneId)
  const zone = workingCopy(store, pointId).find(z => z.id === zoneId)
  if (zone) Object.assign(zone, { ...update, kindLabel: ZONE_KIND_LABELS[update.kind] })
  prune(store, pointId)
  return !!zone
}

export const MAX_ZONES_PER_POINT = 40
const MAX_VERSIONS_PER_POINT = 100

/** New zone in the draft, or null at the limit of zones per point. */
export function createZone(ds: Ola1Dataset, body: ZoneCreate): Zone | null {
  const store = zoneStore(ds)
  const draft = workingCopy(store, body.pointId)
  if (draft.length >= MAX_ZONES_PER_POINT) return null
  const taken = new Set([...draft, ...(store.published.get(body.pointId) ?? [])].map(z => z.id))
  const cameras = ds.api.pointDetails.get(body.pointId)?.cameras.filter(c => c.kind === 'ptz_ai').map(c => c.id) ?? []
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
    cameraIds: cameras.slice(0, 1),
    activeEventTypeIds: body.activeEventTypeIds,
    schedule: body.schedule,
    publishedVersion: publishedVersion(store, body.pointId),
    draftVersion: publishedVersion(store, body.pointId) + 1,
    referenceImageUrl: cameras[0] ? `/api/ola1/cameras/${cameras[0]}/snapshot` : '',
  }
  draft.push(zone)
  return zone
}

export function deleteZone(ds: Ola1Dataset, zoneId: string): boolean {
  const store = zoneStore(ds)
  const pointId = zonePointId(zoneId)
  const draft = workingCopy(store, pointId)
  const index = draft.findIndex(z => z.id === zoneId)
  if (index >= 0) draft.splice(index, 1)
  prune(store, pointId)
  return index >= 0
}

export function discardDraft(ds: Ola1Dataset, pointId: string): boolean {
  return zoneStore(ds).drafts.delete(pointId)
}

/** Publishes the draft as a new version. Null if there is no change to publish. */
export function publishZones(ds: Ola1Dataset, auth: AuthContext, pointId: string, reason: string): ZoneVersion | null {
  const store = zoneStore(ds)
  const draft = store.drafts.get(pointId)
  const changes = draft ? zoneChanges(store.published.get(pointId) ?? [], draft) : []
  if (!draft || !changes.length) return null
  const version = publishedVersion(store, pointId) + 1
  // Sim mode: a version for an edge point is delivered only when the edge confirms it (cfg/ack).
  const delivery: ZoneDelivery = !isEdgePoint(pointId) && isOnline(ds, pointId) ? 'delivered' : 'pending_delivery'
  const zones = clone(draft).map(z => ({ ...z, publishedVersion: version, draftVersion: null }))
  const entry: ZoneVersion = { version, pointId, publishedAt: new Date(mockNow()).toISOString(), by: userRef(auth), reason, status: delivery, changes }
  store.published.set(pointId, zones)
  store.snapshots.set(key(pointId, version), clone(zones))
  store.delivery.set(pointId, delivery)
  const history = [entry, ...(store.versions.get(pointId) ?? [])]
  // Keep the newest versions. The zones of a dropped version are dropped too.
  for (const old of history.splice(MAX_VERSIONS_PER_POINT)) store.snapshots.delete(key(pointId, old.version))
  store.versions.set(pointId, history)
  store.drafts.delete(pointId)
  return entry
}

/** Copies the zones of an old version to the draft. False if the server has no snapshot of it. */
export function restoreVersion(ds: Ola1Dataset, pointId: string, version: number): boolean {
  const store = zoneStore(ds)
  const snapshot = store.snapshots.get(key(pointId, version))
  if (!snapshot) return false
  store.drafts.set(pointId, clone(snapshot))
  prune(store, pointId)
  return true
}

export function zoneVersions(ds: Ola1Dataset, pointId: string, withDraft = true): ZoneVersion[] {
  const store = zoneStore(ds)
  const view = zonesView(ds, pointId, withDraft)
  const published = (store.versions.get(pointId) ?? []).map(v => ({ ...v, restorable: store.snapshots.has(key(pointId, v.version)) && v.version !== view.publishedVersion }))
  return view.draft ? [{ version: view.draft.version, pointId, publishedAt: null, by: SYSTEM, reason: null, status: 'draft', changes: view.draft.changes }, ...published] : published
}

// ---------------------------------------------------------------- event rules
export function eventRules(ds: Ola1Dataset): EventRule[] {
  const state = ola1State()
  state.rules ??= ds.api.eventRules.items.map(r => ({ ...r, params: r.params ? { ...r.params } : undefined }))
  return state.rules
}

// ---------------------------------------------------------------- users and models
export function usersView(ds: Ola1Dataset): UsersResponse {
  return {
    ...envelope(ds),
    items: ds.users.map(u => ({ sub: u.sub, name: u.name, initials: u.initials, roles: u.roles, pointScope: u.pointScope })),
    note: 'Los roles vienen del IdP (OIDC). La plataforma solo guarda el alcance por punto.',
    points: ds.points.filter(p => p.activation === 'active').map(p => ({ id: p.id, name: p.name })),
  }
}

export function modelsView(ds: Ola1Dataset, scope: PointScope): ModelsResponse {
  return {
    ...envelope(ds),
    items: ds.api.models.items.map(m => (m.points ? { ...m, points: m.points.filter(id => inScope(scope, id)) } : m)),
    rules: ds.api.models.rules,
    byPoint: ds.api.points.items.filter(p => p.edge && inScope(scope, p.id)).map(p => ({ pointId: p.id, name: p.name, modelVersion: p.edge?.modelVersion ?? '', rulesVersion: p.edge?.rulesVersion ?? '' })),
  }
}

// ---------------------------------------------------------------- audit
/** Audit rows: actions of this server session first, then the fixture log. No IP address in the response. */
export function auditRows(ds: Ola1Dataset): AuditRow[] {
  const session: AuditRow[] = ola1State().audit.map(e => ({ id: e.id, at: e.at, action: e.action, actionLabel: auditActionLabel(e.action), user: e.user, role: e.role, target: e.target, reason: e.reason, result: e.result }))
  const fixture: AuditRow[] = ds.api.auditLog.map(e => ({ id: e.id, at: e.at, action: e.action, actionLabel: e.actionLabel ?? auditActionLabel(e.action), user: e.user, role: e.role, target: e.target, reason: e.reason, result: e.result }))
  return [...session, ...fixture].sort((a, b) => b.at.localeCompare(a.at))
}

export function filterAudit(rows: readonly AuditRow[], q: Pick<AuditQuery, 'action' | 'user' | 'result'>): AuditRow[] {
  return rows.filter(r => (!q.action || r.action === q.action) && (!q.user || r.user.sub === q.user) && (!q.result || r.result === q.result))
}

export function auditPage(ds: Ola1Dataset, q: AuditQuery): AuditResponse {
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

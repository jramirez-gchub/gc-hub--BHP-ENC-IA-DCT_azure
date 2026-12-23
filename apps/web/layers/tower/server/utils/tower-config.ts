// P9 · Configuración. Zones have a published version and a draft per point. The first version of a point is the
// zone list of its `inventory` (what the edge applies). Event rules and schedules have defaults in code. Changes are
// user state: SQL Server keeps them and the startup loads them again (ADR 0025).
import type { AuthContext } from '~~/server/utils/authz'
import type { UserRef } from '../../shared/tower'
import { EVENT_TYPE_LABELS, ZONE_KIND_LABELS } from '../../shared/tower'
import type { PointScope } from '../../shared/tower-compute'
import { inScope } from '../../shared/tower-compute'
import type { AuditQuery, AuditResponse, AuditRow, EventRule, ModelsResponse, UsersResponse, Zone, ZoneCreate, ZoneDelivery, ZonesResponse, ZoneUpdate, ZoneVersion } from '../../shared/tower-config'
import { auditActionLabel, zoneChanges, zoneIdFor } from '../../shared/tower-config'
import { isEdgePoint } from '../edge/cloud'
import type { TowerStore } from '../store/store'
import { towerNow } from '../store/store'
import type { TowerStateChange } from '../persistence/port'
import type { ActionUser, CommitNow } from './tower-data'
import { commitNumbered, defaultEventRules, defaultPointScope, envelope, MAX_VERSIONS_PER_POINT, mutableCopy, towerState, pointScope, runAction, seedScopeWithin, storedSequenceFloor, userRef } from './tower-data'
import { pointOnline } from './tower-views'

const SYSTEM: UserRef = { sub: 'system', name: 'Configuración inicial', initials: 'CI' }
const clone = (zones: readonly Zone[]): Zone[] => zones.map(z => ({ ...z, polygon: z.polygon.map(p => [p[0], p[1]] as [number, number]), cameraIds: [...z.cameraIds], activeEventTypeIds: [...z.activeEventTypeIds] }))
const key = (pointId: string, version: number) => `${pointId}:${version}`
/** "Z-P01-ACC" -> "P-01". */
export const zonePointId = (zoneId: string) => `P-${zoneId.slice(3, 5)}`

// ---------------------------------------------------------------- zones
/** Zone state of one point as the screens read it: what is stored, or the first version derived from the inventory. */
export interface PointZoneState {
  published: Zone[]
  draft: Zone[] | undefined
  draftBy: UserRef | undefined
  /** Newest first. */
  versions: ZoneVersion[]
  delivery: ZoneDelivery
  /** True when the point has a stored publication. False: `published` and `versions` come from the inventory (nothing stored). */
  stored: boolean
  snapshotOf: (version: number) => Zone[] | undefined
}

/**
 * First version of a point: the zones of its inventory, with the version that the edge reports (`zonesVersion`, at
 * least 1). The next publication is that version + 1, so the edge never gets an older version. It is built in memory
 * on every read and is NOT stored: it is stored with the first publication (`zones.published`). Null when the point
 * is not activated.
 */
function baselineOf(ds: TowerStore, pointId: string): { version: ZoneVersion, zones: Zone[] } | null {
  if (!ds.isActivated(pointId)) return null
  const inventory = ds.inventory.get(pointId)!.data
  const version = Math.max(1, inventory.zonesVersion)
  // The reference image of a zone is the snapshot of the first panoramic camera of the point.
  const reference = (inventory.cameras.find(c => c.role === 'panoramic') ?? inventory.cameras[0])?.cameraId
  const zones: Zone[] = ds.currentZones(pointId).map(z => ({ ...z, polygon: z.polygon.map(p => [p[0], p[1]] as [number, number]), cameraIds: [...z.cameraIds], activeEventTypeIds: [...z.activeEventTypeIds], publishedVersion: version, draftVersion: null, referenceImageUrl: reference ? `/api/tower/cameras/${reference}/snapshot` : '' }))
  return { zones, version: { version, pointId, publishedAt: inventory.activatedAt, by: SYSTEM, reason: 'Zonas del inventario del punto.', status: 'delivered', changes: ['Crea las zonas del punto'] } }
}

/** Reads the zone state of a point. It never writes: a point without a publication reads from the inventory. */
export function pointZoneState(ds: TowerStore, pointId: string): PointZoneState {
  const stored = towerState().zones
  const draft = stored?.drafts.get(pointId)
  const draftBy = stored?.draftBy.get(pointId)
  const published = stored?.published.get(pointId)
  // Copies: a caller may change what it gets, the state changes only with a committed change.
  const own = draft && mutableCopy<Zone[]>(draft)
  if (stored && published) {
    return {
      published: mutableCopy<Zone[]>(published),
      draft: own,
      draftBy,
      versions: mutableCopy<ZoneVersion[]>(stored.versions.get(pointId) ?? []),
      delivery: stored.delivery.get(pointId) ?? 'delivered',
      stored: true,
      snapshotOf: (version) => {
        const zones = stored.snapshots.get(key(pointId, version))
        return zones && mutableCopy<Zone[]>(zones)
      },
    }
  }
  const baseline = baselineOf(ds, pointId)
  return {
    published: baseline?.zones ?? [],
    draft: own,
    draftBy,
    versions: baseline ? [baseline.version] : [],
    delivery: 'delivered',
    stored: false,
    snapshotOf: version => (baseline && version === baseline.version.version ? baseline.zones : undefined),
  }
}

const publishedVersion = (state: PointZoneState) => state.versions[0]?.version ?? 0
const isOnline = (ds: TowerStore, pointId: string) => pointOnline(ds, pointId)

/** Zones of the published version. The other screens (P3) read the zones from here. */
export function publishedZones(ds: TowerStore, pointId: string): Zone[] {
  return pointZoneState(ds, pointId).published
}

/** `withDraft` is false for users without `tower-config:write`: they see only the published version. */
export function zonesView(ds: TowerStore, pointId: string, withDraft = true): ZonesResponse {
  const state = pointZoneState(ds, pointId)
  const published = state.published
  const draft = withDraft ? state.draft : undefined
  const version = publishedVersion(state)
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
    delivery: state.delivery,
    draft: draft && changes.length ? { version: version + 1, changes } : null,
    pointOnline: isOnline(ds, pointId),
  }
}

/**
 * The change that stores a new draft. A draft equal to the published version is not a draft (it drops the stored one).
 * `by` (when given) becomes the author of the draft: else the author stays.
 */
function draftChanges(state: PointZoneState, pointId: string, draft: Zone[], by?: UserRef): TowerStateChange[] {
  if (!zoneChanges(state.published, draft).length) return state.draft ? [{ kind: 'zones.draft.dropped', pointId }] : []
  return [{ kind: 'zones.draft.set', pointId, zones: clone(draft), draftBy: by ?? state.draftBy ?? null }]
}

/**
 * Runs a zone action of a point in its queue (key `zones:<pointId>`: every action reads the draft it changes). The scope
 * check of the user (`user.recheck`) is its first step, right before the commit.
 */
function zoneAction<T>(pointId: string, user: ActionUser<never> | undefined, task: (commit: CommitNow) => Promise<T>): Promise<T> {
  return runAction(`zones:${pointId}`, async (commit) => {
    await user?.recheck()
    return task(commit)
  })
}

/** Commits the changes of a zone action with its audit entry (`audit`: the change of `ActionUser.audit`). */
const commitZoneAction = (commit: CommitNow, changes: TowerStateChange[], audit?: TowerStateChange) => commit(audit ? [...changes, audit] : changes)

/**
 * True when every vertex is inside the site plan of the point (`inventory.plan.extent`, the terrain of the point).
 * A zone outside the terrain cannot be watched by a camera of the point. A point without a plan accepts the schema
 * limit only (`VERTEX_LIMIT_M`).
 */
export function polygonInsidePlan(ds: TowerStore, pointId: string, polygon: readonly (readonly number[])[]): boolean {
  const extent = ds.inventory.get(pointId)?.data.plan?.extent
  if (!extent) return true
  return polygon.every(([x = Number.NaN, y = Number.NaN]) => x >= extent.minX && x <= extent.maxX && y >= extent.minY && y <= extent.maxY)
}

/** Saves a zone in the draft of its point. Returns false if the zone does not exist. `by`: the user who saves it. */
export function saveZone(ds: TowerStore, zoneId: string, update: ZoneUpdate, by?: UserRef, user?: ActionUser): Promise<boolean> {
  const pointId = zonePointId(zoneId)
  return zoneAction(pointId, user, async (commit) => {
    const state = pointZoneState(ds, pointId)
    const draft = clone(state.draft ?? state.published)
    const zone = draft.find(z => z.id === zoneId)
    if (!zone) return false
    Object.assign(zone, { ...update, kindLabel: ZONE_KIND_LABELS[update.kind] })
    await commitZoneAction(commit, draftChanges(state, pointId, draft, by), user?.audit())
    return true
  })
}

export const MAX_ZONES_PER_POINT = 40

/** New zone in the draft, or null at the limit of zones per point. `by`: the user who creates it. */
export function createZone(ds: TowerStore, body: ZoneCreate, by?: UserRef, user?: ActionUser<Zone>): Promise<Zone | null> {
  return zoneAction(body.pointId, user, async (commit) => {
    const state = pointZoneState(ds, body.pointId)
    const draft = clone(state.draft ?? state.published)
    if (draft.length >= MAX_ZONES_PER_POINT) return null
    const taken = new Set([...draft, ...state.published].map(z => z.id))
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
      publishedVersion: publishedVersion(state),
      draftVersion: publishedVersion(state) + 1,
      referenceImageUrl: reference ? `/api/tower/cameras/${reference}/snapshot` : '',
    }
    draft.push(zone)
    await commitZoneAction(commit, draftChanges(state, body.pointId, draft, by), user?.audit(zone))
    return zone
  })
}

export function deleteZone(ds: TowerStore, zoneId: string, by?: UserRef, user?: ActionUser): Promise<boolean> {
  const pointId = zonePointId(zoneId)
  return zoneAction(pointId, user, async (commit) => {
    const state = pointZoneState(ds, pointId)
    const draft = clone(state.draft ?? state.published)
    const index = draft.findIndex(z => z.id === zoneId)
    if (index < 0) return false
    draft.splice(index, 1)
    await commitZoneAction(commit, draftChanges(state, pointId, draft, by), user?.audit())
    return true
  })
}

/** Deletes the draft of a point. False when there is none. */
export function discardDraft(ds: TowerStore, pointId: string, user?: ActionUser): Promise<boolean> {
  return zoneAction(pointId, user, async (commit) => {
    if (!pointZoneState(ds, pointId).draft) return false
    await commitZoneAction(commit, [{ kind: 'zones.draft.dropped', pointId }], user?.audit())
    return true
  })
}

/** Publishes the draft as a new version. Null if there is no change to publish. The first publication stores version 1 too. */
export function publishZones(ds: TowerStore, auth: AuthContext, pointId: string, reason: string, user?: ActionUser<ZoneVersion>): Promise<ZoneVersion | null> {
  return zoneAction(pointId, user, async (commit) => {
    const state = pointZoneState(ds, pointId)
    const draft = state.draft
    const changes = draft ? zoneChanges(state.published, draft) : []
    if (!draft || !changes.length) return null
    // After a failed publication the stored versions are read first: one that timed out but committed keeps its number.
    const sequence = { kind: 'zone-version', pointId } as const
    const version = Math.max(publishedVersion(state), await storedSequenceFloor(sequence)) + 1
    // A version for a point with a live edge is delivered only when the edge confirms it (cfg/ack).
    const delivery: ZoneDelivery = !isEdgePoint(pointId) && isOnline(ds, pointId) ? 'delivered' : 'pending_delivery'
    const zones = clone(draft).map(z => ({ ...z, publishedVersion: version, draftVersion: null }))
    const entry: ZoneVersion = { version, pointId, publishedAt: new Date(towerNow()).toISOString(), by: userRef(auth), reason, status: delivery, changes }
    const baseline = state.stored ? null : baselineOf(ds, pointId)
    const history = [entry, ...state.versions]
    const droppedVersions = history.slice(MAX_VERSIONS_PER_POINT).map(v => v.version)
    const audit = user?.audit(entry)
    await commitNumbered(sequence, commit, [{ kind: 'zones.published', pointId, version: entry, zones, delivery, baseline, droppedVersions }, ...(audit ? [audit] : [])])
    return entry
  })
}

/**
 * Copies the zones of an old version to the draft. False if the server has no snapshot of it, or if it is the
 * published version (the history marks both `restorable: false`). `by`: the user who restores it.
 */
export function restoreVersion(ds: TowerStore, pointId: string, version: number, by?: UserRef, user?: ActionUser): Promise<boolean> {
  return zoneAction(pointId, user, async (commit) => {
    const state = pointZoneState(ds, pointId)
    const snapshot = state.snapshotOf(version)
    if (!snapshot || version === publishedVersion(state)) return false
    await commitZoneAction(commit, draftChanges(state, pointId, clone(snapshot), by), user?.audit())
    return true
  })
}

export function zoneVersions(ds: TowerStore, pointId: string, withDraft = true): ZoneVersion[] {
  const state = pointZoneState(ds, pointId)
  const view = zonesView(ds, pointId, withDraft)
  const published = state.versions.map(v => ({ ...v, restorable: state.snapshotOf(v.version) !== undefined && v.version !== view.publishedVersion }))
  // The draft row names the user who last changed the draft, like the rows of the published versions.
  return view.draft ? [{ version: view.draft.version, pointId, publishedAt: null, by: state.draftBy ?? SYSTEM, reason: null, status: 'draft', changes: view.draft.changes }, ...published] : published
}

// ---------------------------------------------------------------- event rules
/** Event rules: the defaults of the catalog in code, then the changes of P9. A copy: change a rule with `event-rule.set`. */
export function eventRules(): EventRule[] {
  return mutableCopy<EventRule[]>(towerState().rules ?? defaultEventRules())
}

/** Id of a new draft rule: one more than the highest `draft_<n>` that exists, so an id is never given twice. */
export function nextDraftRuleId(rules: readonly EventRule[]): string {
  let top = 0
  for (const r of rules) top = Math.max(top, Number(/^draft_(\d{1,9})$/.exec(r.id)?.[1] ?? 0))
  return `draft_${top + 1}`
}

// ---------------------------------------------------------------- users and models
/**
 * Known users: the actors of the history (seed audit and reviews) and every user with a session (`pointScope` records
 * them). Roles come from the IdP: the session roles, or the role of the history. Only the point scope is stored here.
 */
export function usersView(ds: TowerStore, auth: AuthContext): UsersResponse {
  pointScope(ds, auth)
  const state = towerState()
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
export function modelsView(ds: TowerStore, scope: PointScope): ModelsResponse {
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
export function auditRows(ds: TowerStore): AuditRow[] {
  const row = (e: Omit<AuditRow, 'actionLabel' | 'source'>, source: AuditRow['source']): AuditRow => ({ id: e.id, at: e.at, action: e.action, actionLabel: auditActionLabel(e.action), user: e.user, role: e.role, target: e.target, reason: e.reason, result: e.result, source })
  return [...towerState().audit.map(e => row(e, 'live')), ...ds.seedAudit.map(e => row(e, e.source))].sort((a, b) => b.at.localeCompare(a.at))
}

export function filterAudit(rows: readonly AuditRow[], q: Pick<AuditQuery, 'action' | 'user' | 'result'>): AuditRow[] {
  return rows.filter(r => (!q.action || r.action === q.action) && (!q.user || r.user.sub === q.user) && (!q.result || r.result === q.result))
}

export function auditPage(ds: TowerStore, q: AuditQuery): AuditResponse {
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

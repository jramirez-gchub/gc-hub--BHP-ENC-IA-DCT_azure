// Live ingestion into the store (ADR 0020). Every applied message changes the store of server/store; the views of
// P1 to P9 read the same store, so a live message reaches every screen. Times are real: no shift of the clock.
// Every change goes through a method of the store (apply then persist: the store journals the durable changes). A
// change of the user state inside a message (an automatic incident) goes through `applyMachineChange`.
import type { CloudEvent, EdgeState, EvidenceManifest, Finding, Health, Inventory, Observations, StateMessage, Telemetry } from '@gchub/edge-contract'
import { toListItem } from '../../shared/tower-compute'
import type { Incident, TraceEntry } from '../../shared/tower'
import { EVENT_TYPE_LABELS, INCIDENT_COMPONENT_LABELS } from '../../shared/tower'
import { applyMachineChange, nextIncidentId, towerState, publish } from '../utils/tower-data'
import type { CommittedPlan } from '../persistence/journal'
import { readBounded } from '../persistence/port'
import { isRealPoint } from '../store/real'
import { pointStatus } from '../store/status'
import type { EvidenceExpectation, TowerStore, PointPresence, StoredFinding, StoredOutage } from '../store/store'
import { towerNow, STORE_LIMITS } from '../store/store'
import {
  chooseZone,
  formatFindingCode,
  HEALTH_COMPONENT,
  healthKey,
  healthTitle,
  mapFinding,
  normalizeBoxes,
  normalizePath,
  telemetrySample,
} from './map'

export type EvidenceKind = 'thumbnail' | 'clip'
export const EVIDENCE_KINDS: readonly EvidenceKind[] = ['thumbnail', 'clip']
export interface ExpectedFile { sha256: string, bytes: number }

/** Contract limit of a thumbnail (`evidenceDescriptorSchema`). The manifest allows more: the cloud keeps this one. */
export const MAX_THUMBNAIL_BYTES = 1_048_576
const MAX_PENDING_MANIFESTS = 1000
/** Manifests of one point that wait for their finding: one point never takes the share of another one. */
const MAX_PENDING_MANIFESTS_PER_POINT = MAX_PENDING_MANIFESTS / STORE_LIMITS.points
const SLA = { responseMinutes: 60, resolutionMinutes: 480 } // TBD-18 proposal, same as POST /incidents
/** A flapping component cannot fill the memory: no automatic incident above this count. */
const MAX_INCIDENTS = 2000
/** Automatic incidents of one point: a flapping edge never blocks the incidents of the other points. */
const MAX_AUTO_INCIDENTS_PER_POINT = MAX_INCIDENTS / STORE_LIMITS.points
const AUTO_INCIDENT_NOTE = 'Abierto por un evento de salud del borde.'

export interface IngestStats {
  received: number
  accepted: number
  duplicates: number
  ignored: number
  gaps: number
  missing: number
  reordered: number
  late: number
  clockSkew: number
  /** Invalid messages by reason (`too_large`, `invalid_json`, `invalid_schema`, `unknown_topic`, …). */
  invalid: Record<string, number>
  /** Valid messages that the cloud refused, by reason (`source_mismatch`, `unknown_point`, …). */
  rejected: Record<string, number>
  /** Messages whose commit could never succeed: acknowledged and dropped (persistence/journal.ts, ADR 0025). */
  quarantined: number
}

export function emptyStats(): IngestStats {
  return { received: 0, accepted: 0, duplicates: 0, ignored: 0, gaps: 0, missing: 0, reordered: 0, late: 0, clockSkew: 0, invalid: {}, rejected: {}, quarantined: 0 }
}

const stats: IngestStats = emptyStats()
/** Manifests that arrived before their finding (bounded). */
const pendingManifests = new Map<string, EvidenceManifest>()
/** State messages of a point whose inventory has not arrived yet (retained messages arrive in any order). */
const pendingStates = new Map<string, { event: CloudEvent<StateMessage>, receivedMs: number }>()

export function ingestStats(): IngestStats {
  return stats
}

/** Tests: forget the counters and the pending manifests. */
export function resetIngestMemory(): void {
  Object.assign(stats, emptyStats())
  pendingManifests.clear()
  pendingStates.clear()
}

export function count(bucket: Record<string, number>, reason: string): void {
  bucket[reason] = (bucket[reason] ?? 0) + 1
}

/** Structured log line of the ingestion. Never put message content, tokens or file paths in `data`. */
export function edgeLog(action: string, data: Record<string, string | number | boolean | null | undefined> = {}, type: 'edge' | 'security' = 'edge'): void {
  console.info(JSON.stringify({ type, action, ...data, at: new Date().toISOString() }))
}

const iso = (ms: number) => new Date(ms).toISOString()

/** Any valid message of the edge (except the Will) is a signal of life. */
function signal(ds: TowerStore, pointId: string, receivedMs: number): Readonly<PointPresence> {
  const p = ds.presenceOf(pointId)
  // A live message proves the link: it ends an outage of the history (P-04) or a Will. A later `state` with
  // `online: false` sets it back.
  ds.updatePresence(pointId, { live: true, lastSignalMs: Math.max(p.lastSignalMs, receivedMs), ...(p.state?.online !== false ? { connected: true } : {}) })
  ds.noteLiveData(receivedMs)
  return p
}

/** A command response or a config ack is a signal of life too (only for a known point). */
export function noteSignal(ds: TowerStore, pointId: string, receivedMs: number): void {
  if (ds.knowsPoint(pointId)) {
    const p = signal(ds, pointId, receivedMs)
    if (p.state?.online !== false) ds.updatePresence(pointId, { connected: true })
    refreshPoint(ds, pointId, receivedMs)
  }
}

// ---------------------------------------------------------------- inventory and observations
export type InventoryOutcome = 'applied' | 'full'

/** Retained `inventory`: it creates the point, or replaces what the app knows of it (cameras, zones, plan). */
export function applyInventory(ds: TowerStore, event: CloudEvent<Inventory>, receivedMs: number): InventoryOutcome {
  if (!ds.setInventory(event.data, 'live', receivedMs)) return 'full'
  const pointId = event.data.pointId
  signal(ds, pointId, receivedMs)
  const waiting = pendingStates.get(pointId)
  if (waiting) {
    pendingStates.delete(pointId)
    applyState(ds, waiting.event, waiting.receivedMs, pointId)
  }
  refreshPoint(ds, pointId, receivedMs)
  return 'applied'
}

export type ObservationsOutcome = 'merged' | 'replaced' | 'unknown_point' | 'unknown_zone' | 'overlap' | 'full' | 'out_of_window' | 'stale'

/** A live period must end at most 5 min after the reception and start at most 62 days before it (retention + margin). */
const OBSERVATIONS_FUTURE_MS = 5 * 60_000
const OBSERVATIONS_PAST_MS = 62 * 86_400_000

/**
 * Zones where a point may report observations now: the zones of its current inventory and of its published zone
 * version (P9). An older zone that the point reported once is not enough.
 */
export function observableZones(ds: TowerStore, pointId: string): Set<string> {
  const zones = new Set(ds.currentZones(pointId).map(z => z.id))
  for (const z of towerState().zones?.published.get(pointId) ?? []) zones.add(z.id)
  return zones
}

/**
 * `observations` of one zone and period, merged into its hour bucket (idempotent by zone and `periodStart`).
 * A replacement of a period is counted. Only a live period of the last 2 hours may be replaced (`stale` otherwise),
 * never a period of the seed.
 */
export function applyObservations(ds: TowerStore, event: CloudEvent<Observations>, receivedMs: number): ObservationsOutcome {
  const o = event.data
  if (!ds.isActivated(o.pointId)) return 'unknown_point'
  if (ds.zonesById.get(o.zoneId)?.pointId !== o.pointId || !observableZones(ds, o.pointId).has(o.zoneId)) return 'unknown_zone'
  // A wrong edge clock (or a bad edge) cannot fill the store with buckets far in the past or the future.
  if (Date.parse(o.periodEnd) > receivedMs + OBSERVATIONS_FUTURE_MS || Date.parse(o.periodStart) < receivedMs - OBSERVATIONS_PAST_MS) return 'out_of_window'
  signal(ds, o.pointId, receivedMs)
  return ds.mergeObservations(o, { source: 'live', nowMs: receivedMs })
}

// ---------------------------------------------------------------- findings and evidence
export type FindingOutcome = 'created' | 'closed' | 'repeated' | 'conflict' | 'unknown_point' | 'full'

function listItemOf(ds: TowerStore, f: StoredFinding) {
  return toListItem(f, ds.eventTypes.get(f.typeId)?.label ?? EVENT_TYPE_LABELS[f.typeId], ds.zonesById.get(f.zoneId)?.name ?? f.zoneId)
}

/** Applies a `finding` event. `opened` creates the finding; `closed` sets its end. */
export function applyFinding(ds: TowerStore, event: CloudEvent<Finding>, receivedMs: number): { outcome: FindingOutcome, finding?: StoredFinding } {
  const f = event.data
  const known = ds.findingsById.get(f.findingId)
  if (known) {
    // A finding of the seed keeps its data: an edge message never overwrites it.
    if (known.source !== 'live' || known.pointId !== f.pointId) return { outcome: 'conflict' }
    signal(ds, f.pointId, receivedMs)
    if (f.status !== 'closed' || f.closedAt === null || known.closedAt !== null) return { outcome: 'repeated' }
    ds.closeFinding(known.id, iso(Math.min(Date.parse(f.closedAt), receivedMs)), normalizePath(f))
    publish({ event: 'finding.updated', data: { id: known.id, reviewStatus: known.review.status, decidedBy: known.review.decidedBy, decidedAt: known.review.decidedAt } })
    return { outcome: 'closed', finding: known }
  }
  const inventory = ds.inventory.get(f.pointId)?.data
  const zone = inventory && ds.isActivated(f.pointId) ? chooseZone(ds.currentZones(f.pointId), f.pointId, f.cameraId, f.zoneId) : null
  if (!inventory || !zone) return { outcome: 'unknown_point' }
  if (ds.findingsById.size >= STORE_LIMITS.findings) return { outcome: 'full' }
  const p = signal(ds, f.pointId, receivedMs)
  const typeLabel = ds.eventTypes.get(f.eventTypeId)?.label ?? EVENT_TYPE_LABELS[f.eventTypeId]
  const { finding, timing } = mapFinding(f, {
    receivedWallMs: receivedMs,
    eventWallMs: Date.parse(event.time),
    sentWallMs: Date.parse(event.sentat),
    code: ds.nextCode(),
    zone,
    zones: ds.zonesById,
    point: inventory,
    typeLabel,
    modelVersion: p.state?.modelVersion ?? inventory.modelVersion,
    rulesVersion: p.state?.rulesVersion ?? inventory.rulesVersion,
  })
  finding.live = {
    receivedMs,
    capturedAtEdge: timing.clockSkewSeconds === null ? null : f.capturedAt,
    clockSkewSeconds: timing.clockSkewSeconds,
    zoneSource: zone.source,
  }
  if (!ds.addFinding(finding, event.id)) return { outcome: 'full' }
  ds.announceEvidence(finding.id, EVIDENCE_KINDS.filter(kind => f.evidence[kind] !== null))
  const pending = pendingManifests.get(finding.id)
  if (pending) {
    pendingManifests.delete(finding.id)
    registerManifest(ds, finding.id, pending)
  }
  publish({ event: 'finding.created', data: listItemOf(ds, finding) })
  return { outcome: 'created', finding }
}

function registerManifest(ds: TowerStore, findingId: string, manifest: EvidenceManifest): void {
  for (const file of manifest.files) {
    if (file.kind === 'thumbnail' && file.bytes > MAX_THUMBNAIL_BYTES) {
      edgeLog('edge_manifest_file_refused', { findingId: manifest.findingId, kind: file.kind, reason: 'thumbnail_too_large' })
      continue
    }
    // A stored file is final. A later manifest cannot change its expected hash (`expectEvidence` refuses it).
    ds.expectEvidence(findingId, file.kind, { sha256: file.sha256, bytes: file.bytes, source: 'manifest' })
  }
}

export type ManifestOutcome = 'registered' | 'pending' | 'conflict' | 'full'

/** Applies an evidence manifest. A manifest before its finding waits (bounded) for the finding. */
export function applyManifest(ds: TowerStore, event: CloudEvent<EvidenceManifest>, receivedMs: number): ManifestOutcome {
  const m = event.data
  if (!ds.knowsPoint(m.pointId)) return 'conflict'
  signal(ds, m.pointId, receivedMs)
  const finding = ds.findingsById.get(m.findingId)
  if (finding) {
    if (finding.pointId !== m.pointId || finding.cameraId !== m.cameraId) return 'conflict'
    registerManifest(ds, finding.id, m)
    return 'registered'
  }
  if (!pendingManifests.has(m.findingId)) {
    let ofPoint = 0
    for (const waiting of pendingManifests.values()) if (waiting.pointId === m.pointId) ofPoint++
    if (pendingManifests.size >= MAX_PENDING_MANIFESTS || ofPoint >= MAX_PENDING_MANIFESTS_PER_POINT) return 'full'
  }
  else if (pendingManifests.get(m.findingId)?.pointId !== m.pointId) return 'conflict'
  pendingManifests.set(m.findingId, m)
  return 'pending'
}

/**
 * Registers the file that an edge will upload after an `evidence.fetch` response (it plays the role of the manifest).
 * The boxes and the frame of the response (pixels of its frame) go into the expectation, with the hash and the size:
 * they are the boxes of that render, and `markStored` puts them on the finding when that file is stored. Until then the
 * finding keeps the boxes of the file it already has (none for a finding of the history). A response for a kind that
 * is already stored changes nothing: a stored file is final, and so are its boxes.
 */
export function registerFetchedEvidence(ds: TowerStore, given: StoredFinding, kind: EvidenceKind, file: ExpectedFile & { durationMs?: number }, boxes: Finding['boxes'] | undefined, frame: { width: number, height: number }): void {
  const finding = ds.findingsById.get(given.id)
  if (!finding || ds.evidence.get(finding.id)?.stored[kind]) return
  ds.expectEvidence(finding.id, kind, {
    sha256: file.sha256,
    bytes: file.bytes,
    source: 'fetch',
    ...(file.durationMs ? { durationMs: file.durationMs } : {}),
    ...(boxes ? { render: { boxes: normalizeBoxes({ boxes, frame }, ds.eventTypes.get(finding.typeId)?.label ?? finding.typeId), frame } } : {}),
  })
}

/** The finding and its expected file for an upload of an edge. Null for an unknown finding, another point or no manifest. */
export function uploadTarget(ds: TowerStore, findingId: string, pointId: string, kind: EvidenceKind): { finding: StoredFinding, expected: EvidenceExpectation } | null {
  const finding = ds.findingsById.get(findingId)
  const expected = ds.evidence.get(findingId)?.expected[kind]
  if (!finding || finding.pointId !== pointId || !expected) return null
  return { finding, expected }
}

/**
 * Marks a verified upload. `expected` is the expectation that the file matched (hash and size). A file of
 * `evidence.fetch` brings the boxes, the frame and the clip length of its own render, in the same step: the boxes on the
 * finding are always those of a stored file. The image boxes win: a clip gives the boxes of its thumbnail frame, used
 * only while the finding has none. A live finding is complete when every announced file is stored (KPI-17).
 * `finding` must be the record of the store (`findingsById`, as `uploadTarget` returns it), never a copy.
 */
export function markStored(ds: TowerStore, finding: StoredFinding, kind: EvidenceKind, file: string, expected: EvidenceExpectation): void {
  ds.markEvidenceStored(finding, kind, file, iso(towerNow()), expected)
}

/**
 * `markStored` as a plan for persist then apply (upload endpoint): the changes to commit first, and the function that
 * applies the same values after the commit. Null when the finding left the store (a seed reload during the upload).
 */
export function planMarkStored(ds: TowerStore, findingId: string, kind: EvidenceKind, file: string, expected: EvidenceExpectation): CommittedPlan | null {
  const finding = ds.findingsById.get(findingId)
  if (!finding) return null
  const at = iso(towerNow())
  return {
    changes: ds.evidenceStoredChanges(finding, kind, file, at, expected),
    apply: () => ds.markEvidenceStored(finding, kind, file, at, expected),
  }
}

/** Verified file of a finding. `image` and `thumbnail` share the thumbnail of the edge. */
export function storedEvidenceFile(ds: TowerStore, findingId: string, kind: 'image' | 'thumbnail' | 'clip'): string | null {
  return ds.evidence.get(findingId)?.stored[kind === 'clip' ? 'clip' : 'thumbnail']?.file ?? null
}

/** Extra trace entries and the detail of the `published` step of a finding with live data. */
export function liveTrace(ds: TowerStore, f: StoredFinding): { published?: Record<string, unknown>, extra: TraceEntry[] } {
  const extra: TraceEntry[] = []
  const edge = { kind: 'system' as const, id: `${f.pointId}-edge` }
  if (f.closedAt) extra.push({ step: 'closed', label: 'Fin del evento informado por el borde', at: f.closedAt, actor: edge })
  const evidence = ds.evidence.get(f.id)
  for (const kind of EVIDENCE_KINDS) {
    const stored = evidence?.stored[kind]
    if (stored) extra.push({ step: 'published', label: kind === 'clip' ? 'Clip recibido y verificado (SHA-256)' : 'Miniatura recibida y verificada (SHA-256)', at: stored.at, actor: { kind: 'system', id: 'platform' } })
  }
  if (!f.live) return { extra }
  const published: Record<string, unknown> = { source: isRealPoint(f.pointId) ? 'borde real' : 'borde simulado' }
  if (f.live.clockSkewSeconds !== null) {
    published.clockSkewSeconds = f.live.clockSkewSeconds
    published.capturedAtEdge = f.live.capturedAtEdge
  }
  if (f.live.zoneSource !== 'event') published.zone = f.live.zoneSource === 'default' ? 'zona por defecto del punto' : 'zona desconocida: zona por defecto'
  return { published, extra }
}

// ---------------------------------------------------------------- state, health and telemetry
function isEdgeState(data: StateMessage): data is EdgeState {
  return 'softwareVersion' in data
}

export type StateOutcome = 'applied' | 'stale' | 'unknown_point' | 'deferred'

/** Retained state or Will. The Will (seq 0) always sets the point offline. */
export function applyState(ds: TowerStore, event: CloudEvent<StateMessage>, receivedMs: number, pointId: string): StateOutcome {
  if (!ds.knowsPoint(pointId)) {
    // Retained messages arrive in any order: keep the newest state until the inventory of the point arrives.
    if (pendingStates.has(pointId) || pendingStates.size < STORE_LIMITS.pendingStates) {
      pendingStates.set(pointId, { event, receivedMs })
      return 'deferred'
    }
    return 'unknown_point'
  }
  const data = event.data
  if (!isEdgeState(data)) {
    ds.updatePresence(pointId, { connected: false })
    refreshPoint(ds, pointId, receivedMs)
    return 'applied'
  }
  const p = signal(ds, pointId, receivedMs)
  const time = Date.parse(event.time)
  if (time < p.stateTimeMs) return 'stale'
  ds.updatePresence(pointId, { stateTimeMs: time, state: data, connected: data.online, queuedEvents: data.queuedEvents })
  // The schema checks the camera id format only: keep the cameras of this point.
  for (const camera of data.cameras) {
    if (camera.cameraId.startsWith(`${pointId}-`)) ds.setCameraOnline(pointId, camera.cameraId, camera.online)
  }
  refreshPoint(ds, pointId, receivedMs)
  return 'applied'
}

function openIncident(ds: TowerStore, p: PointPresence, h: Health, receivedMs: number): void {
  const state = towerState()
  const ofPoint = state.incidents.reduce((n, i) => n + (i.pointId === p.pointId && i.note === AUTO_INCIDENT_NOTE ? 1 : 0), 0)
  if (state.incidents.length >= MAX_INCIDENTS || ofPoint >= MAX_AUTO_INCIDENTS_PER_POINT) {
    edgeLog('edge_incident_dropped', { pointId: p.pointId, reason: 'limit' })
    return
  }
  const component = HEALTH_COMPONENT[h.component]
  const incident: Incident = {
    id: nextIncidentId(ds),
    pointId: p.pointId,
    pointName: ds.inventory.get(p.pointId)?.data.name ?? null,
    component,
    componentLabel: INCIDENT_COMPONENT_LABELS[component],
    title: healthTitle(h),
    note: AUTO_INCIDENT_NOTE,
    openedAt: iso(receivedMs),
    status: 'open',
    resolvedAt: null,
    rootCause: null,
    correctiveAction: null,
    assignee: null,
    sla: {
      ...SLA,
      responseDueAt: iso(receivedMs + SLA.responseMinutes * 60_000),
      resolutionDueAt: iso(receivedMs + SLA.resolutionMinutes * 60_000),
      proposal: true,
      tbdId: 'TBD-18',
    },
    slaBreached: false,
    slaAtRisk: false,
  }
  const key = healthKey(h)
  applyMachineChange(ds, { kind: 'incident.added', incident, healthKey: key })
  ds.setHealthIncident(p.pointId, key, incident.id)
}

export function applyHealth(ds: TowerStore, event: CloudEvent<Health>, receivedMs: number, pointId: string): 'applied' | 'duplicate' | 'unknown_point' {
  if (!ds.knowsPoint(pointId)) return 'unknown_point'
  const h = event.data
  // The health schema does not tie the camera to a point: check it against the point of the topic.
  if (h.cameraId !== null && !h.cameraId.startsWith(`${pointId}-`)) return 'unknown_point'
  const p = signal(ds, pointId, receivedMs)
  // The edge clock is not trusted beyond the receive time.
  const observedAt = iso(Math.min(Date.parse(h.observedAt), receivedMs))
  // A redelivery of an event that the log holds (a reload from the database reset the dedupe of the ingestor).
  if (!ds.addHealth({ ...h, observedAt, pointId, source: 'live' }, event.id)) return 'duplicate'
  const key = healthKey(h)
  ds.setPresenceHealth(pointId, key, h)
  if (h.cameraId !== null) ds.setCameraOnline(pointId, h.cameraId, h.status !== 'down')
  const open = p.incidents.get(key)
  if (h.status === 'ok' && open) {
    const incident = towerState().incidents.find(i => i.id === open)
    if (incident && incident.status !== 'resolved') {
      applyMachineChange(ds, { kind: 'incident.updated', incidentId: incident.id, status: 'resolved', resolvedAt: iso(receivedMs) })
    }
    ds.setHealthIncident(pointId, key, null)
  }
  else if (h.status !== 'ok' && !open && ds.isActivated(pointId)) {
    openIncident(ds, p, h, receivedMs)
  }
  refreshPoint(ds, pointId, receivedMs)
  return 'applied'
}

export function applyTelemetry(ds: TowerStore, event: CloudEvent<Telemetry>, receivedMs: number, pointId: string): 'applied' | 'unknown_point' {
  if (!ds.knowsPoint(pointId)) return 'unknown_point'
  const t = event.data
  signal(ds, pointId, receivedMs)
  ds.updatePresence(pointId, { queuedEvents: t.queueLength })
  // The edge clock is not trusted beyond the receive time (clock skew guard).
  const at = Math.min(Date.parse(t.observedAt), receivedMs)
  ds.setLatestTelemetry(pointId, t, at)
  ds.addSample(pointId, telemetrySample(t, at))
  refreshPoint(ds, pointId, receivedMs)
  return 'applied'
}

// ---------------------------------------------------------------- point status, derived outages and SSE
const DERIVED_NOTE = 'Sin enlace con el borde. Corte calculado por la plataforma desde la presencia del borde.'

/**
 * Sends `point.status` when the status of a point changes, and keeps the outages of the link: a change to offline opens
 * a derived outage (from the last signal, or from the Will); the first status that is not offline closes the open
 * outage (seed or derived) of the point. Maintenance outages are never closed here.
 */
export function refreshPoint(ds: TowerStore, pointId: string, nowMs: number): void {
  const p = ds.presence.get(pointId)
  if (!p) return
  const next = pointStatus(ds, pointId, nowMs)
  const wasOffline = p.published ? p.published.status === 'offline' : p.openOutage !== null
  if (next.status === 'offline' && !wasOffline && !p.openOutage && ds.isActivated(pointId)) {
    const outage: StoredOutage = { id: crypto.randomUUID(), pointId, start: iso(p.connected ? p.lastSignalMs || nowMs : nowMs), end: null, cause: 'link', note: DERIVED_NOTE, source: 'derived' }
    if (ds.addOutage(outage)) ds.updatePresence(pointId, { openOutage: outage })
  }
  else if (next.status !== 'offline' && p.openOutage && p.openOutage.cause !== 'maintenance' && p.live) {
    ds.closeOutage(p.openOutage, iso(Math.max(nowMs, Date.parse(p.openOutage.start) + 1000)))
    ds.updatePresence(pointId, { openOutage: null })
  }
  if (p.published && p.published.status === next.status && p.published.statusReason === next.statusReason) return
  if (p.published?.status !== next.status) edgeLog('edge_point_status', { pointId, status: next.status })
  ds.updatePresence(pointId, { published: next })
  publish({ event: 'point.status', data: { id: pointId, ...next, lastSignalAt: p.lastSignalMs ? iso(p.lastSignalMs) : null } })
}

/** Periodic presence check: 2 heartbeat periods without a message set the point offline. */
export function refreshPresence(ds: TowerStore, nowMs: number): void {
  for (const pointId of ds.presence.keys()) refreshPoint(ds, pointId, nowMs)
}

/**
 * Live state of a camera, for live video, PTZ, snapshots and evidence. `reason` is a fixed Spanish text for the UI
 * (409 of the camera handlers).
 */
export function liveCameraState(ds: TowerStore, cameraId: string, nowMs = towerNow()): { available: true } | { available: false, reason: string } {
  const pointId = cameraId.slice(0, 4)
  if (pointStatus(ds, pointId, nowMs).status === 'offline' || !ds.presence.get(pointId)?.live) return { available: false, reason: 'El punto no tiene enlace' }
  if (ds.presence.get(pointId)?.cameras.get(cameraId) === false) return { available: false, reason: 'Cámara sin video' }
  return { available: true }
}

/** Points with a live edge that is not offline (snapshot scheduler). */
export function onlineEdgePoints(ds: TowerStore, nowMs = towerNow()): { pointId: string, cameras: string[] }[] {
  return [...ds.presence.values()]
    .filter(p => p.live && ds.isActivated(p.pointId) && pointStatus(ds, p.pointId, nowMs).status !== 'offline')
    .map((p) => {
      const known = ds.inventory.get(p.pointId)?.data.cameras.map(c => c.cameraId) ?? []
      return { pointId: p.pointId, cameras: known.filter(id => p.cameras.get(id) !== false) }
    })
}

// ---------------------------------------------------------------- PTZ position and snapshots read back from the edge
export function setLivePtzPosition(ds: TowerStore, cameraId: string, position: { panDeg: number, tiltDeg: number, zoom: number }): void {
  ds.setPtzPosition(cameraId, position)
}
export function setLiveSnapshot(ds: TowerStore, cameraId: string, file: string, capturedMs: number): void {
  const plan = planLiveSnapshot(ds, cameraId, file, capturedMs)
  plan.apply()
}

/** `setLiveSnapshot` as a plan for persist then apply (snapshot upload endpoint). */
export function planLiveSnapshot(ds: TowerStore, cameraId: string, file: string, capturedMs: number): CommittedPlan {
  const nowMs = towerNow()
  const at = iso(Math.min(capturedMs, nowMs))
  return {
    changes: [{ kind: 'snapshot.stored', cameraId, file, at }, { kind: 'snapshot.receipt', cameraId, at: iso(nowMs) }],
    apply: () => {
      ds.setSnapshot(cameraId, file, at)
      ds.addSnapshotReceipt(cameraId, nowMs)
    },
  }
}

/** Counts a received snapshot (P4, IND-24). It keeps the last 2 days, at most 6000 per camera. */
export function recordSnapshotReceipt(ds: TowerStore, cameraId: string, nowMs: number): void {
  ds.addSnapshotReceipt(cameraId, nowMs)
}
/** Absolute paths of the files that the store uses: stored evidence and the last snapshot of each camera. */
export function liveFilesInUse(ds: TowerStore): Set<string> {
  const files = new Set<string>()
  for (const evidence of ds.evidence.values()) {
    for (const stored of Object.values(evidence.stored)) if (stored) files.add(stored.file)
  }
  for (const shot of ds.snapshots.values()) files.add(shot.file)
  return files
}

/**
 * The files that the clean-ups of the evidence folder must keep: the files of the store (`liveFilesInUse`) and every
 * file that a durable row references (`TowerPersistence.referencedFiles`, with no time window: a preserved finding older
 * than the load window keeps its file). Null when the persistence cannot answer: the clean-up then deletes no file
 * that may be referenced.
 */
export async function evidenceFilesInUse(ds: TowerStore): Promise<Set<string> | null> {
  const files = liveFilesInUse(ds)
  try {
    const referenced = await readBounded(async (persistence, options) => (persistence.referencedFiles ? persistence.referencedFiles(options) : new Set<string>()))
    for (const file of referenced) files.add(file)
    return files
  }
  catch {
    edgeLog('edge_evidence_references_unavailable', { reason: 'persistence_read_failed' })
    return null
  }
}

export { formatFindingCode }

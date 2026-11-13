// Live data of the sim mode, in memory like the mock state (ADR 0013: no database).
// Live findings go into the dataset arrays, so every Ola 1 view (P1, P2, P3, P6, SSE) sees them.
// Point status, health and telemetry stay here: the views overlay them on the fixture rows.
import type { CloudEvent, EdgeState, EvidenceManifest, Finding, Health, StateMessage, Telemetry } from '@gchub/edge-contract'
import type { DatasetFinding } from '../../shared/ola1-compute'
import { toListItem } from '../../shared/ola1-compute'
import type { CameraDetail, Incident, PointRow, PointStatus, TelemetrySample, TraceEntry } from '../../shared/ola1'
import { EVENT_TYPE_LABELS, INCIDENT_COMPONENT_LABELS } from '../../shared/ola1'
import type { MockPointDetail, Ola1Dataset } from '../utils/ola1-mock'
import { datasetTime, ola1State, publish } from '../utils/ola1-mock'
import { edgeConfig } from './config'
import type { ZoneChoice } from './map'
import {
  chooseZone,
  derivePointStatus,
  fleetLinkType,
  formatFindingCode,
  HEALTH_COMPONENT,
  healthKey,
  healthTitle,
  highestCodeNumber,
  mapFinding,
  telemetrySample,
} from './map'

export type EvidenceKind = 'thumbnail' | 'clip'
export const EVIDENCE_KINDS: readonly EvidenceKind[] = ['thumbnail', 'clip']
export interface ExpectedFile { sha256: string, bytes: number }

/** Contract limit of a thumbnail (`evidenceDescriptorSchema`). The manifest allows more: the cloud keeps this one. */
const MAX_THUMBNAIL_BYTES = 1_048_576
/** Memory limits of the sim mode. Over the limit, new data is dropped and counted. */
export const MAX_LIVE_FINDINGS = 20_000
const MAX_PENDING_MANIFESTS = 1000
const MAX_SAMPLES_PER_POINT = 1440
const SLA = { responseMinutes: 60, resolutionMinutes: 480 } // TBD-18 proposal, same as POST /incidents
/** A flapping component cannot fill the memory: no automatic incident above this count. */
const MAX_INCIDENTS = 2000

export interface LiveFinding {
  pointId: string
  receivedWallMs: number
  /** Capture time as the edge sent it. Kept only when the clock skew guard replaced it. */
  capturedAtEdge: string | null
  clockSkewSeconds: number | null
  zoneSource: ZoneChoice['source']
  /** Dataset time (ISO) when the edge closed the event. */
  closedAt: string | null
  /** Kinds that the finding announced in its evidence descriptor or that a manifest added. */
  expected: Set<EvidenceKind>
  manifest: Partial<Record<EvidenceKind, ExpectedFile>>
  /** Absolute path of each verified file, and the dataset time (ISO) of the upload. */
  stored: Partial<Record<EvidenceKind, { file: string, at: string }>>
  uploading: Set<EvidenceKind>
}

export interface LivePoint {
  pointId: string
  connected: boolean
  /** Edge time (ms) of the newest applied state. Older retained states are ignored. */
  stateTimeMs: number
  lastSignalWallMs: number
  state: EdgeState | null
  telemetry: Telemetry | null
  queuedEvents: number
  cameras: Map<string, boolean>
  health: Map<string, Health>
  samples: TelemetrySample[]
  /** Last status sent by SSE `point.status`. */
  published: { status: PointStatus, statusReason: string | null } | null
  /** Open incident id per health key. */
  incidents: Map<string, string>
}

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
}

export function emptyStats(): IngestStats {
  return { received: 0, accepted: 0, duplicates: 0, ignored: 0, gaps: 0, missing: 0, reordered: 0, late: 0, clockSkew: 0, invalid: {}, rejected: {} }
}

export interface LiveStore {
  findings: Map<string, LiveFinding>
  points: Map<string, LivePoint>
  pendingManifests: Map<string, EvidenceManifest>
  nextCode: number | null
  stats: IngestStats
}

const store: LiveStore = { findings: new Map(), points: new Map(), pendingManifests: new Map(), nextCode: null, stats: emptyStats() }

export function liveStore(): LiveStore {
  return store
}

export function count(bucket: Record<string, number>, reason: string): void {
  bucket[reason] = (bucket[reason] ?? 0) + 1
}

/** Structured log line of the ingestion. Never put message content, tokens or file paths in `data`. */
export function edgeLog(action: string, data: Record<string, string | number | boolean | null | undefined> = {}, type: 'edge' | 'security' = 'edge'): void {
  console.info(JSON.stringify({ type, action, ...data, at: new Date().toISOString() }))
}

const iso = (ms: number) => new Date(ms).toISOString()

function livePoint(pointId: string): LivePoint {
  let p = store.points.get(pointId)
  if (!p) {
    p = {
      pointId,
      connected: true,
      stateTimeMs: 0,
      lastSignalWallMs: 0,
      state: null,
      telemetry: null,
      queuedEvents: 0,
      cameras: new Map(),
      health: new Map(),
      samples: [],
      published: null,
      incidents: new Map(),
    }
    store.points.set(pointId, p)
  }
  return p
}

/** Any valid message of the edge (except the Will) is a signal of life. */
function signal(pointId: string, receivedWallMs: number): LivePoint {
  const p = livePoint(pointId)
  p.lastSignalWallMs = Math.max(p.lastSignalWallMs, receivedWallMs)
  const state = ola1State()
  const at = datasetTime(receivedWallMs)
  if (state.liveDataAsOf === null || at > state.liveDataAsOf) state.liveDataAsOf = at
  return p
}

/** A command response or a config ack is a signal of life too (only for a known, active point). */
export function noteSignal(ds: Ola1Dataset, pointId: string, receivedWallMs: number): void {
  if (store.points.has(pointId) && activePoint(ds, pointId)) signal(pointId, receivedWallMs)
}

function activePoint(ds: Ola1Dataset, pointId: string) {
  return ds.points.find(p => p.id === pointId && p.activation === 'active')
}

// ---------------------------------------------------------------- findings and evidence
export type FindingOutcome = 'created' | 'closed' | 'repeated' | 'conflict' | 'unknown_point' | 'full'

function listItemOf(ds: Ola1Dataset, f: DatasetFinding) {
  return toListItem(f, ds.eventTypes.get(f.typeId)?.label ?? EVENT_TYPE_LABELS[f.typeId], ds.zonesById.get(f.zoneId)?.name ?? f.zoneId)
}

function closedAtOf(f: Finding, receivedWallMs: number): string | null {
  if (f.status !== 'closed' || f.closedAt === null) return null
  return iso(datasetTime(Math.min(Date.parse(f.closedAt), receivedWallMs)))
}

/** Applies a `finding` event. `opened` creates the finding; `closed` sets its end. */
export function applyFinding(ds: Ola1Dataset, event: CloudEvent<Finding>, receivedWallMs: number): { outcome: FindingOutcome, finding?: DatasetFinding, live?: LiveFinding } {
  const f = event.data
  const known = store.findings.get(f.findingId)
  if (known) {
    signal(f.pointId, receivedWallMs)
    if (known.pointId !== f.pointId) return { outcome: 'conflict' }
    const closedAt = closedAtOf(f, receivedWallMs)
    if (closedAt === null || known.closedAt !== null) return { outcome: 'repeated' }
    known.closedAt = closedAt
    const finding = ds.findingsById.get(f.findingId)
    if (finding) {
      publish({ event: 'finding.updated', data: { id: finding.id, reviewStatus: finding.review.status, decidedBy: finding.review.decidedBy, decidedAt: finding.review.decidedAt } })
    }
    return { outcome: 'closed', finding, live: known }
  }
  // A fixture finding keeps its data: an edge message never overwrites it.
  if (ds.findingsById.has(f.findingId)) return { outcome: 'conflict' }
  const point = activePoint(ds, f.pointId)
  const zone = point ? chooseZone(ds.zones, f.pointId, f.cameraId, f.zoneId) : null
  if (!point || !zone) return { outcome: 'unknown_point' }
  if (store.findings.size >= MAX_LIVE_FINDINGS) return { outcome: 'full' }
  const p = signal(f.pointId, receivedWallMs)

  store.nextCode ??= highestCodeNumber(ds.findings) + 1
  const code = formatFindingCode(store.nextCode++)
  const { finding, timing } = mapFinding(f, {
    receivedWallMs,
    eventWallMs: Date.parse(event.time),
    sentWallMs: Date.parse(event.sentat),
    toDataset: datasetTime,
    code,
    zone,
    zones: ds.zonesById,
    point,
    typeLabel: ds.eventTypes.get(f.eventTypeId)?.label ?? EVENT_TYPE_LABELS[f.eventTypeId],
    modelVersion: p.state?.modelVersion ?? point.modelVersion ?? 'sin dato',
    rulesVersion: p.state?.rulesVersion ?? point.rulesVersion ?? 'sin dato',
  })
  const live: LiveFinding = {
    pointId: f.pointId,
    receivedWallMs,
    capturedAtEdge: timing.clockSkewSeconds === null ? null : f.capturedAt,
    clockSkewSeconds: timing.clockSkewSeconds,
    zoneSource: zone.source,
    closedAt: closedAtOf(f, receivedWallMs),
    expected: new Set(EVIDENCE_KINDS.filter(kind => f.evidence[kind] !== null)),
    manifest: {},
    stored: {},
    uploading: new Set(),
  }
  ds.findings.push(finding)
  ds.findingsById.set(finding.id, finding)
  store.findings.set(finding.id, live)
  const pending = store.pendingManifests.get(finding.id)
  if (pending) {
    store.pendingManifests.delete(finding.id)
    registerManifest(live, pending)
  }
  publish({ event: 'finding.created', data: listItemOf(ds, finding) })
  return { outcome: 'created', finding, live }
}

function registerManifest(live: LiveFinding, manifest: EvidenceManifest): void {
  for (const file of manifest.files) {
    if (file.kind === 'thumbnail' && file.bytes > MAX_THUMBNAIL_BYTES) {
      edgeLog('edge_manifest_file_refused', { findingId: manifest.findingId, kind: file.kind, reason: 'thumbnail_too_large' })
      continue
    }
    // A stored file is final. A later manifest cannot change its expected hash.
    if (live.stored[file.kind]) continue
    live.manifest[file.kind] = { sha256: file.sha256, bytes: file.bytes }
    live.expected.add(file.kind)
  }
}

export type ManifestOutcome = 'registered' | 'pending' | 'conflict' | 'full'

/** Applies an evidence manifest. A manifest before its finding waits (bounded) for the finding. */
export function applyManifest(ds: Ola1Dataset, event: CloudEvent<EvidenceManifest>, receivedWallMs: number): ManifestOutcome {
  const m = event.data
  signal(m.pointId, receivedWallMs)
  const live = store.findings.get(m.findingId)
  if (live) {
    if (live.pointId !== m.pointId) return 'conflict'
    registerManifest(live, m)
    return 'registered'
  }
  if (ds.findingsById.has(m.findingId)) return 'conflict'
  if (store.pendingManifests.size >= MAX_PENDING_MANIFESTS) return 'full'
  store.pendingManifests.set(m.findingId, m)
  return 'pending'
}

/** Live finding of a point, for the upload endpoint. Null for fixture findings and other points. */
export function liveFindingOf(ds: Ola1Dataset, findingId: string, pointId: string): { finding: DatasetFinding, live: LiveFinding } | null {
  const live = store.findings.get(findingId)
  const finding = ds.findingsById.get(findingId)
  if (!live || !finding || live.pointId !== pointId || finding.pointId !== pointId) return null
  return { finding, live }
}

/** Marks a verified upload. The clip URL appears only now, so the UI never shows a missing clip. */
export function markStored(finding: DatasetFinding, live: LiveFinding, kind: EvidenceKind, file: string): void {
  live.stored[kind] = { file, at: iso(datasetTime(Date.now())) }
  if (kind === 'clip') finding.evidence.clipUrl = `/api/ola1/findings/${finding.id}/evidence/clip`
  finding.evidence.complete = [...live.expected].every(k => live.stored[k] !== undefined)
}

/** Verified file of a live finding. `image` and `thumbnail` share the thumbnail of the edge. */
export function liveEvidenceFile(findingId: string, kind: 'image' | 'thumbnail' | 'clip'): { live: true, file: string | null } | { live: false } {
  const live = store.findings.get(findingId)
  if (!live) return { live: false }
  return { live: true, file: live.stored[kind === 'clip' ? 'clip' : 'thumbnail']?.file ?? null }
}

/** Extra trace entries and the detail of the `published` step of a live finding. */
export function liveTrace(f: DatasetFinding): { published?: Record<string, unknown>, extra: TraceEntry[] } {
  const live = store.findings.get(f.id)
  if (!live) return { extra: [] }
  const edge = { kind: 'system' as const, id: `${f.pointId}-edge` }
  const published: Record<string, unknown> = { source: 'borde simulado' }
  if (live.clockSkewSeconds !== null) {
    published.clockSkewSeconds = live.clockSkewSeconds
    published.capturedAtEdge = live.capturedAtEdge
  }
  if (live.zoneSource !== 'event') published.zone = live.zoneSource === 'default' ? 'zona por defecto del punto' : 'zona desconocida: zona por defecto'
  const extra: TraceEntry[] = []
  if (live.closedAt) extra.push({ step: 'closed', label: 'Fin del evento informado por el borde', at: live.closedAt, actor: edge })
  for (const kind of EVIDENCE_KINDS) {
    const stored = live.stored[kind]
    if (stored) extra.push({ step: 'published', label: kind === 'clip' ? 'Clip recibido y verificado (SHA-256)' : 'Miniatura recibida y verificada (SHA-256)', at: stored.at, actor: { kind: 'system', id: 'platform' } })
  }
  return { published, extra }
}

// ---------------------------------------------------------------- state, health and telemetry
function isEdgeState(data: StateMessage): data is EdgeState {
  return 'softwareVersion' in data
}

export type StateOutcome = 'applied' | 'stale' | 'unknown_point'

/** Retained state or Will. The Will (seq 0) always sets the point offline. */
export function applyState(ds: Ola1Dataset, event: CloudEvent<StateMessage>, receivedWallMs: number, pointId: string): StateOutcome {
  if (!activePoint(ds, pointId)) return 'unknown_point'
  const data = event.data
  if (!isEdgeState(data)) {
    livePoint(pointId).connected = false
    refreshPoint(pointId, Date.now())
    return 'applied'
  }
  const p = signal(pointId, receivedWallMs)
  const time = Date.parse(event.time)
  if (time < p.stateTimeMs) return 'stale'
  p.stateTimeMs = time
  p.state = data
  p.connected = data.online
  p.queuedEvents = data.queuedEvents
  // The schema checks the camera id format only: keep the cameras of this point.
  for (const camera of data.cameras) {
    if (camera.cameraId.startsWith(`${pointId}-`)) p.cameras.set(camera.cameraId, camera.online)
  }
  refreshPoint(pointId, Date.now())
  return 'applied'
}

function openIncident(ds: Ola1Dataset, p: LivePoint, h: Health, receivedWallMs: number): void {
  const state = ola1State()
  if (state.incidents.length >= MAX_INCIDENTS) {
    edgeLog('edge_incident_dropped', { pointId: p.pointId, reason: 'limit' })
    return
  }
  const opened = datasetTime(receivedWallMs)
  const component = HEALTH_COMPONENT[h.component]
  const incident: Incident = {
    id: `INC-${String(ds.incidents.length + state.incidents.length + 1).padStart(4, '0')}`,
    pointId: p.pointId,
    pointName: ds.points.find(point => point.id === p.pointId)?.name ?? null,
    component,
    componentLabel: INCIDENT_COMPONENT_LABELS[component],
    title: healthTitle(h),
    note: 'Abierto por un evento de salud del borde simulado.',
    openedAt: iso(opened),
    status: 'open',
    resolvedAt: null,
    rootCause: null,
    correctiveAction: null,
    assignee: null,
    sla: {
      ...SLA,
      responseDueAt: iso(opened + SLA.responseMinutes * 60_000),
      resolutionDueAt: iso(opened + SLA.resolutionMinutes * 60_000),
      proposal: true,
      tbdId: 'TBD-18',
    },
    slaBreached: false,
    slaAtRisk: false,
  }
  state.incidents.unshift(incident)
  p.incidents.set(healthKey(h), incident.id)
}

export function applyHealth(ds: Ola1Dataset, event: CloudEvent<Health>, receivedWallMs: number, pointId: string): 'applied' | 'unknown_point' {
  if (!activePoint(ds, pointId)) return 'unknown_point'
  const h = event.data
  // The health schema does not tie the camera to a point: check it against the point of the topic.
  if (h.cameraId !== null && !h.cameraId.startsWith(`${pointId}-`)) return 'unknown_point'
  const p = signal(pointId, receivedWallMs)
  const key = healthKey(h)
  p.health.set(key, h)
  if (h.cameraId !== null) p.cameras.set(h.cameraId, h.status !== 'down')
  const open = p.incidents.get(key)
  if (h.status === 'ok' && open) {
    const incident = ola1State().incidents.find(i => i.id === open)
    if (incident && incident.status !== 'resolved') {
      incident.status = 'resolved'
      incident.resolvedAt = iso(datasetTime(receivedWallMs))
    }
    p.incidents.delete(key)
  }
  else if (h.status !== 'ok' && !open) {
    openIncident(ds, p, h, receivedWallMs)
  }
  refreshPoint(pointId, Date.now())
  return 'applied'
}

export function applyTelemetry(ds: Ola1Dataset, event: CloudEvent<Telemetry>, receivedWallMs: number, pointId: string): 'applied' | 'unknown_point' {
  if (!activePoint(ds, pointId)) return 'unknown_point'
  const t = event.data
  const p = signal(pointId, receivedWallMs)
  p.telemetry = t
  p.queuedEvents = t.queueLength
  // The edge clock is not trusted beyond the receive time (clock skew guard).
  const at = datasetTime(Math.min(Date.parse(t.observedAt), receivedWallMs))
  const sample = telemetrySample(t, at)
  const last = p.samples.at(-1)
  // One sample per minute: the charts of P5 use 5-minute samples of the fixtures.
  if (last && Math.floor(Date.parse(last.at) / 60_000) === Math.floor(at / 60_000)) p.samples[p.samples.length - 1] = sample
  else if (!last || Date.parse(last.at) < at) p.samples.push(sample)
  if (p.samples.length > MAX_SAMPLES_PER_POINT) p.samples.splice(0, p.samples.length - MAX_SAMPLES_PER_POINT)
  refreshPoint(pointId, Date.now())
  return 'applied'
}

// ---------------------------------------------------------------- point status (SSE point.status)
function currentStatus(p: LivePoint, nowWallMs: number) {
  return derivePointStatus(p, nowWallMs, edgeConfig().heartbeatSeconds)
}

function lastSignalAt(p: LivePoint): string | null {
  return p.lastSignalWallMs ? iso(datasetTime(p.lastSignalWallMs)) : null
}

/** Sends `point.status` when the status of a live point changes. */
export function refreshPoint(pointId: string, nowWallMs: number): void {
  const p = store.points.get(pointId)
  if (!p) return
  const next = currentStatus(p, nowWallMs)
  if (p.published && p.published.status === next.status && p.published.statusReason === next.statusReason) return
  if (p.published?.status !== next.status) edgeLog('edge_point_status', { pointId, status: next.status })
  p.published = next
  publish({ event: 'point.status', data: { id: pointId, ...next, lastSignalAt: lastSignalAt(p) } })
}

/** Periodic presence check: 2 heartbeat periods without a message set the point offline. */
export function refreshPresence(nowWallMs: number): void {
  for (const pointId of store.points.keys()) refreshPoint(pointId, nowWallMs)
}

// ---------------------------------------------------------------- overlays for the views
type LiveFields = Pick<PointRow, 'status' | 'statusReason' | 'lastSignalAt' | 'queuedEvents' | 'link' | 'energy' | 'edge' | 'liveSource'>

function liveFields(p: LivePoint, base: Pick<PointRow, 'link' | 'energy' | 'edge' | 'lastSignalAt'>): LiveFields {
  const { status, statusReason } = currentStatus(p, Date.now())
  const t = p.telemetry
  return {
    status,
    statusReason,
    lastSignalAt: lastSignalAt(p) ?? base.lastSignalAt,
    queuedEvents: p.queuedEvents,
    link: base.link && t ? { ...base.link, type: fleetLinkType(t.link.type) ?? base.link.type, latencyMs: t.link.latencyMs } : base.link,
    energy: base.energy && t ? { ...base.energy, batterySocPct: t.batteryPct, solarW: t.solarW, loadW: t.loadW ?? base.energy.loadW } : base.energy,
    edge: base.edge
      ? {
          ...base.edge,
          tempC: t ? t.edgeTempC : base.edge.tempC,
          inferenceFps: t ? t.inferenceFps : base.edge.inferenceFps,
          modelVersion: p.state?.modelVersion ?? base.edge.modelVersion,
          rulesVersion: p.state?.rulesVersion ?? base.edge.rulesVersion,
        }
      : base.edge,
    liveSource: 'simulated_edge',
  }
}

/** Fleet row with the live data of its edge. Unchanged without live data (mock mode). */
export function overlayRow(row: PointRow): PointRow {
  const p = store.points.get(row.id)
  if (!p) return row
  const total = row.cameras?.total ?? p.cameras.size
  const online = row.cameras && p.cameras.size ? total - [...p.cameras.values()].filter(v => !v).length : row.cameras?.online ?? 0
  const shot = row.lastSnapshot ? liveSnapshot(row.lastSnapshot.cameraId) : undefined
  const lastSnapshot = row.lastSnapshot && shot ? { ...row.lastSnapshot, at: shot.at, stale: false } : row.lastSnapshot
  return { ...row, ...liveFields(p, row), cameras: { online: Math.max(0, online), total }, ...(lastSnapshot ? { lastSnapshot } : {}) }
}

/** Point detail with the live data of its edge. Unchanged without live data (mock mode). */
export function overlayDetail(detail: MockPointDetail): MockPointDetail {
  const p = store.points.get(detail.id)
  if (!p) return detail
  const camera = (c: MockPointDetail['cameras'][number]): MockPointDetail['cameras'][number] => {
    const online = p.cameras.get(c.id)
    const state = liveCameraState(c.id)
    const shot = liveSnapshot(c.id)
    const position = livePtzPosition(c.id)
    return {
      ...c,
      online: online ?? c.online,
      live: state && !state.available ? { ...c.live, available: false, reasonUnavailable: state.reason } as CameraDetail['live'] : c.live,
      snapshot: shot ? { ...c.snapshot, at: shot.at } : c.snapshot,
      ...(c.ptz && position ? { ptz: { ...c.ptz, position } } : {}),
    }
  }
  return { ...detail, ...liveFields(p, detail), cameras: detail.cameras.map(camera) }
}

/**
 * Live state of a camera of an edge point (sim mode), for live video, PTZ and snapshots.
 * Null when the point has no live data: the camera then follows the mock mode.
 * `reason` is a fixed Spanish text for the UI (409 of the camera handlers).
 */
export function liveCameraState(cameraId: string, nowWallMs = Date.now()): { available: true } | { available: false, reason: string } | null {
  const p = store.points.get(cameraId.slice(0, 4))
  if (!p) return null
  if (currentStatus(p, nowWallMs).status === 'offline') return { available: false, reason: 'Punto sin enlace' }
  if (p.cameras.get(cameraId) === false) return { available: false, reason: 'Cámara sin video' }
  return { available: true }
}

/** Points with live data whose edge is not offline (snapshot scheduler). */
export function onlineEdgePoints(nowWallMs = Date.now()): { pointId: string, cameras: string[] }[] {
  return [...store.points.values()]
    .filter(p => currentStatus(p, nowWallMs).status !== 'offline')
    .map(p => ({ pointId: p.pointId, cameras: [...p.cameras].filter(([, online]) => online).map(([id]) => id) }))
}

// ---------------------------------------------------------------- PTZ position and snapshots read back from the edge
/** Last PTZ position the edge read back through ONVIF, in the units of the app (pan 0 to 360). */
const ptzPositions = new Map<string, { panDeg: number, tiltDeg: number, zoom: number }>()
/** Last verified snapshot per camera: file and dataset time (ISO). */
const snapshots = new Map<string, { file: string, at: string }>()

export function livePtzPosition(cameraId: string) {
  return ptzPositions.get(cameraId)
}
export function setLivePtzPosition(cameraId: string, position: { panDeg: number, tiltDeg: number, zoom: number }): void {
  ptzPositions.set(cameraId, position)
}
export function liveSnapshot(cameraId: string) {
  return snapshots.get(cameraId)
}
export function setLiveSnapshot(cameraId: string, file: string, capturedWallMs: number): void {
  snapshots.set(cameraId, { file, at: iso(datasetTime(Math.min(capturedWallMs, Date.now()))) })
}
/** Absolute paths of the files that the live data uses: stored evidence and the last snapshot of each camera. */
export function liveFilesInUse(): Set<string> {
  const files = new Set<string>()
  for (const live of store.findings.values()) {
    for (const stored of Object.values(live.stored)) if (stored) files.add(stored.file)
  }
  for (const shot of snapshots.values()) files.add(shot.file)
  return files
}

/** Tests: forget the positions and the snapshots. */
export function clearLiveMedia(): void {
  ptzPositions.clear()
  snapshots.clear()
}

/** Telemetry samples of the live edge of a point, in dataset time. */
export function liveSamples(pointId: string): TelemetrySample[] {
  return store.points.get(pointId)?.samples ?? []
}

// Pure mapping from the I2 messages (packages/edge-contract) to the control tower model of the app.
// No I/O and no state here: every rule has a unit test (map.spec.ts).
// PRIVACY: the contract has no person fields. This file never adds one (PR-1, PR-6).
import type { Finding, Health, Telemetry } from '@gchub/edge-contract'
import type { DatasetFinding, DatasetZone } from '../../shared/tower-compute'
import { shiftOf } from '../../shared/tower-compute'
import type { FindingPathPoint, IncidentComponent, PointStatus, TelemetrySample } from '../../shared/tower'
import { INCIDENT_COMPONENT_LABELS, PUBLISH_DEADLINE_SECONDS } from '../../shared/tower'
import type { StoredFinding } from '../store/store'

/** A capture time later than the receive time by more than this is a clock skew of the edge. */
export const CLOCK_SKEW_TOLERANCE_SECONDS = 30
/** A finding sent this long after its capture waited in the local queue of the edge. */
export const QUEUED_AFTER_SECONDS = 10

// ---------------------------------------------------------------- latency (KPI-15, TBD-10)
export interface PublicationTiming {
  /** receivedAt - capturedAt, in whole seconds. Null when the edge clock is ahead (skew). */
  latencySeconds: number | null
  publishedOnTime: boolean | null
  /** Seconds the capture time is ahead of the cloud. Null without a skew. */
  clockSkewSeconds: number | null
}

/**
 * Latency of KPI-15 = receivedAt (cloud) - capturedAt (edge). A capture time in the future beyond the
 * tolerance is a clock skew: the finding is flagged and gets no latency, never a negative one.
 */
export function publicationTiming(capturedWallMs: number, receivedWallMs: number): PublicationTiming {
  const seconds = (receivedWallMs - capturedWallMs) / 1000
  if (seconds < -CLOCK_SKEW_TOLERANCE_SECONDS) {
    return { latencySeconds: null, publishedOnTime: null, clockSkewSeconds: Math.round(-seconds) }
  }
  const latency = Math.max(0, Math.round(seconds))
  return { latencySeconds: latency, publishedOnTime: latency <= PUBLISH_DEADLINE_SECONDS, clockSkewSeconds: null }
}

// ---------------------------------------------------------------- codes and zones
const CODE = /^H-(\d{1,6})$/

/** Highest number of the `H-…` codes of a list of findings. */
export function highestCodeNumber(findings: readonly { code: string }[]): number {
  let max = 0
  for (const f of findings) {
    const n = Number(CODE.exec(f.code)?.[1] ?? 0)
    if (n > max) max = n
  }
  return max
}

/** Human code: `H-02674`. */
export function formatFindingCode(n: number): string {
  return `H-${String(n).padStart(5, '0')}`
}

export interface ZoneChoice {
  zoneId: string
  /** `event`: the zone of the message. `default`: the message had no zone. `unknown_zone`: the zone of the message is not in the inventory of the point. */
  source: 'event' | 'default' | 'unknown_zone'
}

/**
 * Zone of a finding. The zone of the message when the inventory of the point has it. Otherwise the default
 * zone of the point: the first zone that lists the camera, else the first zone of the point.
 * Null when the point has no zone (the finding is rejected).
 */
export function chooseZone(zones: readonly DatasetZone[], pointId: string, cameraId: string, zoneId: string | null): ZoneChoice | null {
  const ofPoint = zones.filter(z => z.pointId === pointId)
  if (zoneId !== null && ofPoint.some(z => z.id === zoneId)) return { zoneId, source: 'event' }
  const fallback = ofPoint.find(z => z.cameraIds.includes(cameraId)) ?? ofPoint[0]
  if (!fallback) return null
  return { zoneId: fallback.id, source: zoneId === null ? 'default' : 'unknown_zone' }
}

const round3 = (n: number) => Math.round(n * 1000) / 1000
const round1 = (n: number) => Math.round(n * 10) / 10

/**
 * Boxes in pixels of `frame` -> boxes as fractions of the frame (0 to 1). The only place that normalizes: the browser
 * draws the fractions as they are.
 */
export function normalizeBoxes(f: Pick<Finding, 'boxes' | 'frame'>, typeLabel: string): DatasetFinding['evidence']['boxes'] {
  const { width, height } = f.frame
  return f.boxes.map(box => ({
    label: box.kind === 'vehicle' ? 'Equipo móvil' : typeLabel,
    kind: box.kind,
    bbox: [round3(box.bbox[0] / width), round3(box.bbox[1] / height), round3(box.bbox[2] / width), round3(box.bbox[3] / height)],
  }))
}

/**
 * Path in pixels of `frame` -> points as fractions of the frame (0 to 1), 4 decimals. The only place that normalizes the
 * path, as `normalizeBoxes` does for the boxes: the browser draws the fractions as they are. A message without path
 * gives an empty list.
 */
export function normalizePath(f: Pick<Finding, 'path' | 'frame'>): FindingPathPoint[] {
  const { width, height } = f.frame
  const round4 = (n: number) => Math.round(n * 10_000) / 10_000
  return (f.path ?? []).map(point => ({ at: new Date(Date.parse(point.at)).toISOString(), x: round4(point.x / width), y: round4(point.y / height) }))
}

export function zoneCenter(zone: DatasetZone | undefined): { x: number, y: number } {
  if (!zone?.polygon.length) return { x: 0, y: 0 }
  const sum = zone.polygon.reduce((acc, [x, y]) => ({ x: acc.x + x, y: acc.y + y }), { x: 0, y: 0 })
  return { x: round1(sum.x / zone.polygon.length), y: round1(sum.y / zone.polygon.length) }
}

// ---------------------------------------------------------------- findings
export interface FindingContext {
  /** Cloud clock at reception (ms). */
  receivedWallMs: number
  /** Envelope `time` (edge clock, ms): the detection. */
  eventWallMs: number
  /** Envelope `sentat` (edge clock, ms). */
  sentWallMs: number
  code: string
  zone: ZoneChoice
  zones: ReadonlyMap<string, DatasetZone>
  point: { location: { lat: number, lon: number } }
  typeLabel: string
  /** Versions of the edge state or the inventory, when the finding does not carry its own (contract v0.1). */
  modelVersion: string
  rulesVersion: string
}

export interface MappedFinding {
  finding: StoredFinding
  timing: PublicationTiming
}

/** An opened (or closed) finding of the edge -> a finding of the store, review `pending` (RH rules). */
export function mapFinding(f: Finding, ctx: FindingContext): MappedFinding {
  const capturedWall = Date.parse(f.capturedAt)
  const timing = publicationTiming(capturedWall, ctx.receivedWallMs)
  const skewed = timing.clockSkewSeconds !== null
  // With a skew the edge clock is not trusted: the capture gets the receive time.
  const captured = skewed ? ctx.receivedWallMs : capturedWall
  const detected = skewed ? ctx.receivedWallMs : Math.min(Math.max(ctx.eventWallMs, captured), ctx.receivedWallMs)
  const queuedLocally = !skewed && (ctx.sentWallMs - capturedWall) / 1000 > QUEUED_AFTER_SECONDS
  const iso = (ms: number) => new Date(ms).toISOString()
  const persons = f.boxes.filter(box => box.kind === 'person').length
  const zone = ctx.zones.get(ctx.zone.zoneId)
  // Contract v0.2: the edge sends the position. Without it (v0.1), the center of the zone, marked as estimated.
  const location = f.location ?? zoneCenter(zone)
  const finding: StoredFinding = {
    id: f.findingId,
    code: ctx.code,
    typeId: f.eventTypeId,
    severity: f.severity,
    pointId: f.pointId,
    zoneId: ctx.zone.zoneId,
    cameraId: f.cameraId,
    capturedAt: iso(captured),
    detectedAt: iso(detected),
    publishedAt: iso(ctx.receivedWallMs),
    latencySeconds: timing.latencySeconds,
    publishedOnTime: timing.publishedOnTime,
    queuedLocally,
    shift: shiftOf(captured),
    condition: f.condition,
    confidence: round3(f.confidence),
    modelVersion: f.modelVersion ?? ctx.modelVersion,
    rulesVersion: f.rulesVersion ?? ctx.rulesVersion,
    location: { x: location.x, y: location.y, lat: ctx.point.location.lat, lon: ctx.point.location.lon },
    groupSize: f.groupSize ?? Math.max(1, persons),
    evidence: {
      // The contract fixes both values: the edge anonymizes before sending (PR-2).
      anonymized: f.anonymized,
      anonymizedAt: f.anonymizedAt,
      imageUrl: `/api/tower/findings/${f.findingId}/evidence/image`,
      clipUrl: `/api/tower/findings/${f.findingId}/evidence/clip`,
      clipSeconds: f.evidence.clip ? Math.round(f.evidence.clip.durationMs / 1000) : 0,
      complete: false,
      boxes: normalizeBoxes(f, ctx.typeLabel),
    },
    review: { status: 'pending', decidedAt: null, decidedBy: null, reason: null, note: null, escalatedTo: null },
    preserved: false,
    preservation: null,
    closedAt: f.status === 'closed' && f.closedAt !== null ? iso(Math.min(Date.parse(f.closedAt), ctx.receivedWallMs)) : null,
    source: 'live',
    locationEstimated: f.location === undefined,
    frame: f.frame,
  }
  const path = normalizePath(f)
  if (path.length) finding.path = path
  return { finding, timing }
}

// ---------------------------------------------------------------- telemetry
export function telemetrySample(t: Telemetry, atMs: number): TelemetrySample {
  return {
    at: new Date(atMs).toISOString(),
    noData: false,
    batterySocPct: t.batteryPct,
    solarW: t.solarW,
    loadW: t.loadW,
    linkType: t.link.type,
    linkLatencyMs: t.link.latencyMs,
    edgeTempC: t.edgeTempC,
    inferenceFps: t.inferenceFps,
    camerasOnline: t.camerasOnline,
    linkTxKb: t.linkTxKb ?? null,
    storageUsedPct: t.storageUsedPct ?? null,
    cpuPct: t.cpuPct ?? null,
    gpuPct: t.gpuPct ?? null,
    framesVideo: t.framesVideo ?? null,
    framesAnalyzed: t.framesAnalyzed ?? null,
    inferenceMs: t.inferenceMs ?? null,
  }
}

// ---------------------------------------------------------------- health and point status
export const HEALTH_REASON_LABELS: Record<NonNullable<Health['reason']>, string> = {
  video_loss: 'Pérdida de video',
  tamper: 'Manipulación de la cámara',
  image_too_dark: 'Imagen muy oscura',
  image_too_blurry: 'Imagen borrosa',
  low_fps: 'Tasa de cuadros baja',
  battery_low: 'Batería baja',
  edge_overheat: 'Temperatura alta del borde',
  edge_restart: 'Reinicio del borde',
  link_degraded: 'Enlace degradado',
  clock_skew: 'Desfase de reloj',
}

export const HEALTH_COMPONENT: Record<Health['component'], IncidentComponent> = {
  camera: 'camera',
  link: 'link',
  energy: 'energy',
  edge: 'edge',
}

export function healthKey(h: Pick<Health, 'component' | 'cameraId'>): string {
  return `${h.component}:${h.cameraId ?? ''}`
}

/** Spanish title of a health problem. Closed lists only: no text of the message reaches the UI. */
export function healthTitle(h: Pick<Health, 'component' | 'cameraId' | 'reason'>): string {
  const reason = h.reason ? HEALTH_REASON_LABELS[h.reason] : 'Falla'
  return `${reason} · ${h.cameraId ?? INCIDENT_COMPONENT_LABELS[HEALTH_COMPONENT[h.component]]}`
}

export interface PresenceView {
  /** False after the Will message (connection lost), until a new online state. */
  connected: boolean
  lastSignalMs: number
  cameras: ReadonlyMap<string, boolean>
  /** Latest health message per component and camera. */
  health: ReadonlyMap<string, Pick<Health, 'component' | 'cameraId' | 'status' | 'reason'>>
}

/**
 * Status of a point with a live edge: Will or 2 heartbeat periods without a message -> offline;
 * a camera down or a component not ok -> attention; else operating.
 */
export function derivePointStatus(p: PresenceView, nowWallMs: number, heartbeatSeconds: number): { status: PointStatus, statusReason: string | null } {
  if (!p.connected) return { status: 'offline', statusReason: 'Sin enlace con el borde: conexión perdida' }
  if (nowWallMs - p.lastSignalMs > 2 * heartbeatSeconds * 1000) {
    return { status: 'offline', statusReason: `Sin señal del borde por más de ${2 * heartbeatSeconds} s` }
  }
  const camerasDown = [...p.cameras].filter(([, online]) => !online).map(([id]) => id).sort()
  if (camerasDown.length) return { status: 'attention', statusReason: `Cámara sin video: ${camerasDown.join(', ')}` }
  const problem = [...p.health.values()].find(h => h.status !== 'ok')
  if (problem) return { status: 'attention', statusReason: healthTitle(problem) }
  return { status: 'operating', statusReason: null }
}

// Torre de Control HSS dashboards: enums, labels, Zod schemas and DTO types.
// Contract: docs/dashboards/tower/04_contrato_api.md. Every response comes from the store (ADR 0020).
import type { CameraRole } from '@gchub/edge-contract'
import { z } from 'zod'

// ---------------------------------------------------------------- enums
export const SEVERITIES = ['critical', 'non_critical'] as const
export const EVENT_TYPE_IDS = [
  'no_helmet',
  'no_vest',
  'restricted_zone_entry',
  'person_vehicle_proximity',
  'phone_in_prohibited_zone',
  'phone_use',
] as const
export const REVIEW_STATUSES = ['pending', 'confirmed', 'dismissed', 'escalated'] as const
export const DISMISS_REASONS = ['false_positive', 'duplicate', 'outside_zone', 'other'] as const
export const PRESERVE_REASONS = ['incident', 'investigation', 'legal_request'] as const
export const SHIFTS = ['day', 'night'] as const
export const CONDITIONS = ['normal', 'backlight', 'dust', 'night'] as const
export const POINT_STATUSES = ['operating', 'attention', 'offline', 'maintenance', 'relocating', 'not_activated'] as const
export const ZONE_KINDS = ['monitoring', 'restricted', 'exclusion', 'operational_limit'] as const
export const KPI_STATUSES = ['ok', 'warning', 'critical', 'tbd', 'neutral', 'no_data'] as const
export const INCIDENT_COMPONENTS = ['link', 'energy', 'edge', 'camera', 'platform'] as const
export const PERIODS = ['current_shift', 'today', '7d', '30d', 'custom'] as const
export const FINDING_SORTS = ['review_then_time', 'captured_desc', 'latency_desc'] as const

export type Severity = (typeof SEVERITIES)[number]
export type EventTypeId = (typeof EVENT_TYPE_IDS)[number]
export type ReviewStatus = (typeof REVIEW_STATUSES)[number]
export type DismissReason = (typeof DISMISS_REASONS)[number]
export type PreserveReason = (typeof PRESERVE_REASONS)[number]
export type Shift = (typeof SHIFTS)[number]
export type Condition = (typeof CONDITIONS)[number]
export type PointStatus = (typeof POINT_STATUSES)[number]
export type ZoneKind = (typeof ZONE_KINDS)[number]
export type KpiStatus = (typeof KPI_STATUSES)[number]
export type IncidentComponent = (typeof INCIDENT_COMPONENTS)[number]
export type Period = (typeof PERIODS)[number]
export type FindingSort = (typeof FINDING_SORTS)[number]

// ---------------------------------------------------------------- labels (UI text in Spanish)
export const SEVERITY_LABELS: Record<Severity, string> = { critical: 'Crítico', non_critical: 'No crítico' }
/** Labels of the event types (shared/tower-catalog.ts). The list is a proposal (TBD-02). */
export const EVENT_TYPE_LABELS: Record<EventTypeId, string> = {
  no_helmet: 'Sin casco',
  no_vest: 'Sin chaleco reflectante',
  restricted_zone_entry: 'Ingreso a zona restringida',
  person_vehicle_proximity: 'Persona a menos de 12 m de equipo móvil',
  phone_in_prohibited_zone: 'Uso de celular en zona prohibida',
  phone_use: 'Uso de celular',
}
export const REVIEW_LABELS: Record<ReviewStatus, string> = {
  pending: 'Pendiente',
  confirmed: 'Confirmada',
  dismissed: 'Descartada',
  escalated: 'Escalada a HSS',
}
export const DISMISS_REASON_LABELS: Record<DismissReason, string> = {
  false_positive: 'Falso positivo',
  duplicate: 'Duplicado',
  outside_zone: 'Fuera de zona',
  other: 'Otro',
}
export const PRESERVE_REASON_LABELS: Record<PreserveReason, string> = {
  incident: 'Incidente',
  investigation: 'Investigación',
  legal_request: 'Requerimiento legal',
}
export const POINT_STATUS_LABELS: Record<PointStatus, string> = {
  operating: 'Operando',
  attention: 'Atención',
  offline: 'Sin enlace',
  maintenance: 'Mantención',
  relocating: 'En traslado',
  not_activated: 'No activado',
}
export const CONDITION_LABELS: Record<Condition, string> = {
  normal: 'Normal · sol',
  backlight: 'Contraluz',
  dust: 'Polvo en suspensión',
  night: 'Noche · torres',
}
export const KPI_STATUS_LABELS: Record<KpiStatus, string> = {
  ok: 'Cumple',
  warning: 'En riesgo',
  critical: 'No cumple',
  tbd: 'Meta por definir',
  neutral: 'Sin meta',
  no_data: 'Sin datos',
}
export const SHIFT_LABELS: Record<Shift, string> = { day: 'Día', night: 'Noche' }
export const PERIOD_LABELS: Record<Period, string> = {
  current_shift: 'Turno actual',
  today: 'Hoy',
  '7d': '7 días',
  '30d': '30 días',
  custom: 'Personalizado',
}
export const ZONE_KIND_LABELS: Record<ZoneKind, string> = {
  monitoring: 'Zona de monitoreo',
  restricted: 'Zona restringida',
  exclusion: 'Zona de exclusión',
  operational_limit: 'Límite operacional',
}
export const INCIDENT_COMPONENT_LABELS: Record<IncidentComponent, string> = {
  link: 'Enlace',
  energy: 'Energía',
  edge: 'Cómputo de borde',
  camera: 'Cámara',
  platform: 'Plataforma',
}

/** Escalation recipients are roles, never person names (PR-1). Closed list, checked by the server. */
export const ESCALATION_TARGETS = ['HSS BHP · Supervisor de turno', 'HSS BHP · Jefe de área', 'EPCM · Supervisor de frente'] as const

// ---------------------------------------------------------------- limits
export const MAX_CUSTOM_DAYS = 60 // retention (DAT-04)
export const MAX_PAGE_SIZE = 100
export const STALE_AFTER_MINUTES = 30
export const PUBLISH_DEADLINE_SECONDS = 120
export const PTZ_LOCK_SECONDS = 300
export const LIVE_SESSION_SECONDS = 300
export const TIME_ZONE = 'America/Santiago'

// ---------------------------------------------------------------- ids
export const POINT_ID = /^P-\d{2}$/
export const ZONE_ID = /^Z-P\d{2}-[A-Z]{2,4}$/
/** Same regex as `CAMERA_ID` of `@gchub/edge-contract` (ADR 0024). Not imported: the contract barrel pulls `node:crypto` into the browser bundle. `tower-contract-parity.spec.ts` keeps both equal. */
export const CAMERA_ID = /^P-\d{2}-(?:PAN|PTZ)-[1-8]$/
export const FINDING_CODE = /^H-\d{1,6}$/

/** CSV list in a query string -> validated, de-duplicated array. */
export function csv<T extends z.ZodType>(item: T, max: number) {
  return z.preprocess(
    value => (typeof value === 'string' && value.length <= max * 24
      ? [...new Set(value.split(',').map(part => part.trim()).filter(Boolean))]
      : value),
    z.array(item).max(max),
  )
}

export const isoDate = z.iso.datetime({ offset: true })

// ---------------------------------------------------------------- query and body schemas
export const commonFilterShape = {
  period: z.enum(PERIODS).optional(),
  from: isoDate.optional(),
  to: isoDate.optional(),
  shift: z.enum(['all', ...SHIFTS]).default('all'),
  pointIds: csv(z.string().regex(POINT_ID), 10).optional(),
  zoneIds: csv(z.string().regex(ZONE_ID), 40).optional(),
}

type CustomRange = { period?: Period, from?: string, to?: string }

/** `from`/`to` only with period=custom, both required, from < to, max 60 days. */
export function checkCustomRange(value: CustomRange, ctx: z.RefinementCtx) {
  if (value.period !== 'custom') {
    if (value.from || value.to) ctx.addIssue({ code: 'custom', message: 'from/to need period=custom', path: ['from'] })
    return
  }
  if (!value.from || !value.to) {
    ctx.addIssue({ code: 'custom', message: 'period=custom needs from and to', path: ['from'] })
    return
  }
  const span = Date.parse(value.to) - Date.parse(value.from)
  if (span <= 0) ctx.addIssue({ code: 'custom', message: 'from must be before to', path: ['to'] })
  if (span > MAX_CUSTOM_DAYS * 86_400_000) ctx.addIssue({ code: 'custom', message: `Max ${MAX_CUSTOM_DAYS} days`, path: ['to'] })
}

export const summaryQuerySchema = z.strictObject(commonFilterShape).superRefine(checkCustomRange)
export type SummaryQuery = z.infer<typeof summaryQuerySchema>

export const findingsQuerySchema = z
  .strictObject({
    ...commonFilterShape,
    typeIds: csv(z.enum(EVENT_TYPE_IDS), EVENT_TYPE_IDS.length).optional(),
    severity: z.enum(SEVERITIES).optional(),
    review: csv(z.enum(REVIEW_STATUSES), REVIEW_STATUSES.length).optional(),
    cameraIds: csv(z.string().regex(CAMERA_ID), 40).optional(),
    /** Local hour of capture, 0-23 (link from the P6 heat map). */
    hour: z.coerce.number().int().min(0).max(23).optional(),
    condition: z.enum(CONDITIONS).optional(),
    /** Publication latency range in seconds (link from the P7 histogram). */
    latencyFrom: z.coerce.number().int().min(0).max(86_400).optional(),
    latencyTo: z.coerce.number().int().min(1).max(86_400).optional(),
    q: z.string().trim().max(20).optional(),
    sort: z.enum(FINDING_SORTS).default('review_then_time'),
    page: z.coerce.number().int().min(1).max(1000).default(1),
    pageSize: z.coerce.number().int().min(1).max(MAX_PAGE_SIZE).default(25),
  })
  .superRefine(checkCustomRange)
export type FindingsQuery = z.infer<typeof findingsQuerySchema>

export const findingIdParamsSchema = z.strictObject({ id: z.uuid() })
export const EVIDENCE_VIEW_KINDS = ['image', 'clip', 'thumbnail'] as const
export type EvidenceViewKind = (typeof EVIDENCE_VIEW_KINDS)[number]
export const evidenceParamsSchema = z.strictObject({ id: z.uuid(), kind: z.enum(EVIDENCE_VIEW_KINDS) })
export const pointIdParamsSchema = z.strictObject({ id: z.string().regex(POINT_ID) })
export const cameraIdParamsSchema = z.strictObject({ id: z.string().regex(CAMERA_ID) })
export const telemetryQuerySchema = z.strictObject({ hours: z.coerce.number().int().min(1).max(24).default(24) })
/** Longest range of the occupancy map: the store keeps this many hours of grids (ADR 0034). */
export const OCCUPANCY_MAX_HOURS = 48
/** `cameraId` picks the camera of the grid: each camera of a point has its own grid. Without it, the newest one. */
export const occupancyQuerySchema = z.strictObject({ hours: z.coerce.number().int().min(1).max(OCCUPANCY_MAX_HOURS).default(1), cameraId: z.string().regex(CAMERA_ID).optional() })
export const pointsQuerySchema = z.strictObject({})

const note = z.string().trim().min(1).max(1000)

export const decisionBodySchema = z.discriminatedUnion('decision', [
  z.strictObject({ decision: z.literal('confirm'), note: note.optional() }),
  z.strictObject({ decision: z.literal('dismiss'), reason: z.enum(DISMISS_REASONS), note: note.optional() }),
  z.strictObject({ decision: z.literal('escalate'), escalatedTo: z.enum(ESCALATION_TARGETS), note }),
])
export type DecisionBody = z.infer<typeof decisionBodySchema>

export const noteBodySchema = z.strictObject({ note })
export const exportBodySchema = z.strictObject({ reason: z.string().trim().min(5).max(500) })
/** Export id: `EXP-<year>-<sequence>`, sequence of 6 digits or more (ADR 0021). */
export const EXPORT_ID = /^EXP-\d{4}-\d{6,9}$/
/** Verification code of an export: 10 Crockford base32 characters in groups of 4, 4 and 2 (`K7Q2-M9TX-4B`, ADR 0021). */
export const VERIFICATION_CODE = /^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{2}$/
/**
 * Answer of POST /api/tower/findings/:id/export (ADR 0021). The server writes the export record and the audit entry
 * first. The browser then draws the watermarked file with these fields. `exporterRole` is a role label, never a name.
 * `verificationCode` is computed by the server (HMAC): the file prints it and the audit entry keeps it.
 */
export const evidenceExportResponseSchema = z.strictObject({
  exportId: z.string().regex(EXPORT_ID),
  verificationCode: z.string().regex(VERIFICATION_CODE),
  findingId: z.uuid(),
  findingCode: z.string().regex(FINDING_CODE),
  exportedAt: isoDate,
  exporterRole: z.string().min(1).max(40),
  fileName: z.string().regex(/^GC-HUB_H-\d{1,6}_EXP-\d{4}-\d{6,9}\.jpg$/),
})
export type EvidenceExport = z.infer<typeof evidenceExportResponseSchema>
export const preserveBodySchema = z.strictObject({ reason: z.enum(PRESERVE_REASONS), note: note.optional() })

export const ptzCommandSchema = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('move'),
    panDelta: z.number().min(-45).max(45).default(0),
    tiltDelta: z.number().min(-30).max(30).default(0),
  }),
  z.strictObject({ action: z.literal('zoom'), zoomDelta: z.number().int().min(-10).max(10) }),
  z.strictObject({ action: z.literal('preset'), presetId: z.number().int().min(1).max(32) }),
  z.strictObject({ action: z.literal('home') }),
  // Point of the panoramic frame (0 to 1, origin top left): the PTZ looks there.
  z.strictObject({ action: z.literal('aim'), x: z.number().min(0).max(1), y: z.number().min(0).max(1) }),
])
export type PtzCommand = z.infer<typeof ptzCommandSchema>

export const MLAC_REQUIREMENT_LABELS = {
  cameras: 'Las 2 cámaras están conectadas',
  panorama_stream: 'La panorámica usa el stream principal',
  gpu_matcher: 'El equipo tiene el comparador de imágenes por GPU',
  no_calibration: 'No hay otra calibración en curso',
  no_manual_work: 'No hay un barrido o comparación sin terminar',
  not_recording: 'No hay una grabación en curso',
  box_software: 'El software del equipo del punto está actualizado',
} as const
export type MlacRequirement = keyof typeof MLAC_REQUIREMENT_LABELS
const MLAC_REQUIREMENT_IDS = Object.keys(MLAC_REQUIREMENT_LABELS) as [MlacRequirement, ...MlacRequirement[]]

export const mlacBodySchema = z.strictObject({ action: z.enum(['start', 'cancel']) })
/** The requirements that do not pass, in the order of the edge. */
export const failedMlacRequirements = (state: { requirements: { id: MlacRequirement, ok: boolean }[] }): MlacRequirement[] =>
  state.requirements.filter(r => !r.ok).map(r => r.id)

/** State of the automatic calibration (MLAC) of the panoramic camera and the PTZ, as the edge reports it. */
export const mlacStateSchema = z.strictObject({
  state: z.enum(['idle', 'running', 'done', 'failed', 'cancelled']),
  stage: z.enum(['capturing', 'matching', 'checking']).nullable(),
  stageDone: z.number().int().min(0),
  stageTotal: z.number().int().min(0),
  elapsedSec: z.number().min(0),
  points: z.number().int().min(0),
  message: z.string().max(300).nullable(),
  requirements: z.array(z.strictObject({ id: z.enum(MLAC_REQUIREMENT_IDS), ok: z.boolean() })).max(MLAC_REQUIREMENT_IDS.length),
})
export type MlacState = z.infer<typeof mlacStateSchema>

export const incidentCreateSchema = z.strictObject({
  pointId: z.string().regex(POINT_ID),
  component: z.enum(INCIDENT_COMPONENTS),
  description: z.string().trim().min(10).max(1000),
})
export type IncidentCreate = z.infer<typeof incidentCreateSchema>

// ---------------------------------------------------------------- DTO types
export interface Envelope {
  generatedAt: string
  dataAsOf: string
  /**
   * True while the data come from the development seed or the simulated edges (ADR 0020). The UI shows "Datos simulados".
   * False when every point is real and there is no seed (ADR 0038).
   */
  simulated: boolean
  /** Activated points that a real device feeds (not the simulator). Empty or missing: every point is simulated. */
  realPointIds?: string[]
}

export interface Page<T> extends Envelope {
  items: T[]
  total: number
  page: number
  pageSize: number
}

export interface UserRef { sub: string, name: string, initials: string }

export interface KpiTile {
  id: string
  label: string
  value: number | null
  value2?: number | null
  /** Change against the previous period, in percentage points. */
  deltaPts?: number
  unit: 'percent' | 'count' | 'seconds' | 'minutes' | 'text'
  of?: number
  target?: number | null
  targetLabel?: string
  secondary?: string
  trend?: (number | null)[] | null
  status?: KpiStatus
  link?: string
  tbdId?: string
  /** Set with status `no_data`: why the value has no source yet, and where it will come from. Spanish, for the UI. */
  noDataReason?: string
}

export interface FindingListItem {
  id: string
  code: string
  typeId: EventTypeId
  typeLabel: string
  severity: Severity
  pointId: string
  zoneId: string
  zoneName: string
  cameraId: string
  capturedAt: string
  publishedAt: string | null
  latencySeconds: number | null
  publishedOnTime: boolean | null
  shift: Shift
  condition: Condition
  confidence: number
  groupSize: number
  reviewStatus: ReviewStatus
  thumbnailUrl: string
}

export interface FindingsPage extends Page<FindingListItem> {
  filters: Record<string, unknown>
  counts: { critical: number, nonCritical: number, pending: number }
}

export interface FindingReview {
  status: ReviewStatus
  decidedAt: string | null
  decidedBy: UserRef | null
  reason: DismissReason | null
  note: string | null
  escalatedTo: string | null
}

export type TraceStep = 'captured' | 'detected' | 'queued' | 'published' | 'closed' | 'viewed' | 'decided' | 'noted' | 'preserved' | 'exported' | 'reported'

export interface TraceEntry {
  step: TraceStep
  label: string
  at: string
  actor: { kind: 'system' | 'user', id?: string } & Partial<UserRef>
  detail?: Record<string, unknown>
}

/**
 * A point of the path of a finding: where the person stood, as fractions (0 to 1) of the frame of the finding, at
 * `at`. Normalized once, on the server, like the boxes. PRIVACY (ADR 0034): the path is the route of the one person of
 * this finding, only while the episode lasted. It has no id and it is never linked to another finding.
 */
export interface FindingPathPoint { at: string, x: number, y: number }

export interface FindingDetail extends FindingListItem, Envelope {
  /** End of the event, reported by the edge. Null while the episode of the person goes on. */
  closedAt: string | null
  /** Route of the person during the episode, oldest first. Empty when the edge sent none. */
  path: FindingPathPoint[]
  typeRule: string
  pointName: string
  zoneKind: ZoneKind
  detectedAt: string
  queuedLocally: boolean
  modelVersion: string
  rulesVersion: string
  location: { x: number, y: number, lat: number, lon: number }
  evidence: {
    anonymized: true
    anonymizedAt: 'edge'
    imageUrl: string
    clipUrl: string | null
    clipSeconds: number
    /** KPI-17: the edge reported complete evidence. */
    complete: boolean
    /** Boxes as fractions of the frame. Empty until the edge sends them (with the finding or with the evidence). */
    boxes: { label: string, kind: 'person' | 'vehicle', bbox: [number, number, number, number] }[]
    /** Where each file is: stored in the cloud, or on the edge (the app asks for it when a user opens it). */
    image: EvidenceAvailability
    clip: EvidenceAvailability
  }
  review: FindingReview
  preserved: boolean
  retentionUntil: string | null
  trace: TraceEntry[]
  requirementIds: string[]
}

/** `stored`: the cloud has the file. `on_demand`: the app asks the edge when a user opens it (ADR 0020). */
export type EvidenceAvailability = 'stored' | 'on_demand'

/** States of the evidence status endpoint (04_contrato_api.md §8). */
export const EVIDENCE_STATES = ['ready', 'pending', 'unavailable', 'not_found', 'gone'] as const
export type EvidenceState = (typeof EVIDENCE_STATES)[number]

/** Stable codes of the `reason` of the evidence status endpoint (04_contrato_api.md §8.6). The UI picks its title by code. */
export const EVIDENCE_REASON_CODES = ['pending', 'point_offline', 'no_cloud_link', 'edge_failed', 'rejected', 'no_space', 'not_found', 'gone', 'rate_limited', 'daily_limit'] as const
export type EvidenceReasonCode = (typeof EVIDENCE_REASON_CODES)[number]

/**
 * Answer of GET /api/tower/findings/:id/evidence/:kind/status. HTTP 200 `ready`, 202 `pending` (with Retry-After),
 * 409 `unavailable`, 404 `not_found`, 410 `gone`. `reason` is a fixed Spanish text for the UI.
 */
export interface EvidenceStatus {
  findingId: string
  kind: EvidenceViewKind
  state: EvidenceState
  reason: string | null
  /** Stable code of `reason` (null when `reason` is null). */
  code: EvidenceReasonCode | null
  /** URL of the file. Set only when `state` is `ready`. */
  url: string | null
  retryAfterSeconds: number | null
  /** Boxes of the image as fractions of the frame (they come with the file). */
  boxes: FindingDetail['evidence']['boxes']
}

export interface MapPoint {
  id: string
  name: string | null
  status: PointStatus
  statusReason: string | null
  mapPosition: { x: number, y: number }
  lastSignalAt: string | null
}

export interface HealthRow {
  component: IncidentComponent | 'cameras'
  label: string
  status: KpiStatus
  value: string
  detail: string
}

export interface HourlyBar {
  hourStart: string
  label: string
  critical: number
  nonCritical: number
  inProgress: boolean
  future: boolean
}

export interface SummaryResponse extends Envelope {
  filters: Record<string, unknown>
  period: { from: string, to: string, label: string }
  kpis: KpiTile[]
  feed: (FindingListItem & { isNew: boolean })[]
  hourly: HourlyBar[]
  hourlyMode: 'hours' | 'hour_of_day'
  map: { background: 'schematic', points: MapPoint[] }
  health: HealthRow[]
  staleAfterMinutes: number
}

export const LINK_TYPE_LABELS: Record<string, string> = {
  fiber: 'Fibra',
  lte: 'Celular LTE',
  '5g': 'Celular 5G',
  radio: 'Radio',
  satellite: 'Satelital',
  other: 'Otro',
}

/**
 * Row of the fleet (P4). Every field comes from the store: `inventory`, presence, `telemetry`, `health`, snapshots
 * and outages. A field without a source is null and the UI shows "—" or "Sin datos".
 */
export interface PointRow {
  id: string
  name: string | null
  front?: string
  activation: 'active' | 'go_no_go_pending' | 'available'
  activatedAt?: string
  status: PointStatus
  statusReason: string | null
  cameras?: { online: number, total: number }
  /** Link of the newest telemetry sample. `txKb`: kilobytes sent since the sample before. */
  link?: { type: string, label: string, latencyMs: number | null, txKb: number | null }
  /** Energy of the newest telemetry sample. `autonomyDays` has no source in the contract yet (TBD-05): always null. */
  energy?: { batterySocPct: number | null, autonomyDays: number | null, solarW: number | null, loadW: number | null }
  edge?: { tempC: number | null, inferenceFps: number | null, softwareVersion: string, modelVersion: string, rulesVersion: string, storageUsedPct: number | null, uptimeSec: number | null }
  lastSignalAt?: string
  queuedEvents?: number
  availabilityMonthPct?: number | null
  lastSnapshot?: { cameraId: string, at: string, url: string, stale: boolean, hasFinding: boolean }
  mapPosition: { x: number, y: number }
  location?: { lat: number, lon: number }
  /** True when a real device feeds the point (ZED Box `hss-edge`). Decided by the server, never by the point. */
  real?: boolean
  /** The point sent a live message since the server started (simulated edge). Never set on a real point. */
  liveSource?: 'simulated_edge'
}

export interface PointsResponse extends Envelope {
  kpis: KpiTile[]
  items: PointRow[]
  maxPoints: number
}

export interface PtzState {
  lockedBy: UserRef | null
  lockExpiresAt: string | null
  position: { panDeg: number, tiltDeg: number, zoom: number }
  homePreset: string
  presets: { id: number, name: string }[]
}

export interface CameraDetail {
  id: string
  /** `PAN-n` (panoramic) or `PTZ-n`. */
  code: string
  role: CameraRole
  label: string
  online: boolean
  panDeg: number
  fovDeg: number
  rangeM: number
  protocol: string[]
  /** Last snapshot of the edge. Null when the cloud has none: the UI shows "Sin imagen". */
  snapshot: { at: string, url: string, intervalSeconds: number, anonymized: true } | null
  live: { available: boolean, maxSessionSeconds: number, estimatedMbps: number | null, reasonUnavailable: string | null }
  ptz?: PtzState
}

export interface Maintenance {
  id: string
  pointId: string
  kind: string
  title: string
  start: string
  end: string
  impact: string
  status: string
  excludedFromAvailability: boolean
}

/** Note: in the detail, `cameras` is the camera list, not the online/total counter of PointRow. */
export interface PointDetail extends Omit<PointRow, 'cameras'>, Envelope {
  zones: { id: string, name: string, kind: ZoneKind }[]
  cameras: CameraDetail[]
  recentFindings: FindingListItem[]
  maintenance: Maintenance[]
}

export interface TelemetrySample {
  at: string
  noData: boolean
  reason?: string
  batterySocPct: number | null
  solarW: number | null
  loadW: number | null
  linkType: string
  linkLatencyMs: number | null
  edgeTempC: number | null
  inferenceFps: number | null
  camerasOnline: number
  /** Contract v0.2 extras. Null when the edge does not send them. */
  linkTxKb: number | null
  storageUsedPct: number | null
  /** Load of the edge (contract v0.2). Null when the edge does not send it. */
  cpuPct: number | null
  gpuPct: number | null
  /** Frames since the previous sample. The store adds them up inside one minute: a sample is one minute. */
  framesVideo: number | null
  framesAnalyzed: number | null
  /** Mean ms per analysed frame. */
  inferenceMs: number | null
}

/**
 * Anonymous occupancy of one camera of a point over a range (`GET /points/:id/occupancy?cameraId=`): person-samples per
 * cell of a `cols` x `rows` grid over the frame, summed over the periods of the range (ADR 0034). Counts only: no id, no
 * path. `cells` is empty (and `cols`, `rows` are 0) when no period has occupancy.
 */
export interface OccupancyResponse extends Envelope {
  pointId: string
  /** The camera of the grid. The one asked for (`cameraId`), else the camera of the newest period. */
  cameraId: string | null
  /** Cameras of the point with a grid in the range, by id. The card offers a choice when there is more than one. */
  cameraIds: string[]
  hours: number
  from: string
  to: string
  cols: number
  rows: number
  frame: { width: number, height: number } | null
  /** Row by row from the top left: `cells[row * cols + col]`. */
  cells: number[]
  /** Periods summed. */
  periods: number
}

export interface TelemetryResponse extends Envelope {
  pointId: string
  intervalMinutes: number
  from: string
  to: string
  limits: { edgeTempMaxC: number, batteryLowPct: number }
  samples: TelemetrySample[]
}

export interface Incident {
  id: string
  pointId: string
  pointName: string | null
  component: IncidentComponent
  componentLabel: string
  title: string
  note?: string
  openedAt: string
  status: 'open' | 'assigned' | 'resolved'
  resolvedAt: string | null
  rootCause: string | null
  correctiveAction: string | null
  assignee: UserRef | null
  sla: { responseMinutes: number, resolutionMinutes: number, responseDueAt: string, resolutionDueAt: string, proposal: boolean, tbdId: string }
  slaBreached: boolean
  slaAtRisk: boolean
}

export type IncidentsResponse = Page<Incident>

export interface MaintenanceResponse extends Envelope { items: Maintenance[] }

/** Live session (VIS-03). `streamUrl` is the WHEP endpoint of the app (POST an SDP offer, get the answer). */
export interface LiveSession { sessionId: string, streamUrl: string, expiresAt: string, transport: 'webrtc' }

/** SSE events sent by /api/tower/stream. */
export type StreamEvent =
  | { event: 'finding.created', data: FindingListItem }
  | { event: 'finding.updated', data: { id: string, reviewStatus: ReviewStatus, decidedBy: UserRef | null, decidedAt: string | null } }
  | { event: 'point.status', data: { id: string, status: PointStatus, statusReason: string | null, lastSignalAt: string | null } }
  | { event: 'kpi.refreshed', data: { dataAsOf: string, nextRefreshAt: string } }
  | { event: 'heartbeat', data: { at: string } }

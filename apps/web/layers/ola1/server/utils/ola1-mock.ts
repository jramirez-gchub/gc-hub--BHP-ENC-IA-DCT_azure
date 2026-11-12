// Mock data source for the Ola 1 dashboards (ADR 0011). Active only with NUXT_OLA1_MOCK=true.
// Reads fixtures/ola1 once and keeps user actions (decisions, notes, PTZ locks, audit) in memory.
// The memory state is per server process and is lost on restart. It is only for development and tests.
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { H3Event } from 'h3'
import type { AuthContext } from '~~/server/utils/authz'
import type {
  DatasetBucket,
  DatasetEventType,
  DatasetFinding,
  DatasetOutage,
  DatasetPoint,
  DatasetZone,
  PointScope,
} from '../../shared/ola1-compute'
import type {
  CameraDetail,
  Envelope,
  FindingReview,
  Incident,
  Maintenance,
  PointDetail,
  PointsResponse,
  StreamEvent,
  SummaryResponse,
  TelemetryResponse,
  TraceEntry,
  UserRef,
} from '../../shared/ola1'
import { POINT_ID } from '../../shared/ola1'
import type { EventRule, EventRulesResponse, ModelVersion, Zone, ZoneDelivery, ZoneVersion } from '../../shared/ola1-config'
import type { KpisBase } from '../../shared/ola1-kpis'
import type { Report, ReportDetail, ReportSchedule } from '../../shared/ola1-reports'
import type { SpatialBase } from '../../shared/ola1-spatial'
import { edgeModeActive } from '../edge/config'
import { syntheticMediaPath, syntheticSidecarPath } from './ola1-media'
import { alignSyntheticEvidence } from './ola1-synthetic-evidence'

interface DatasetUser extends UserRef { roles: string[], pointScope: 'all' | string[] }

/** Camera of a point detail fixture. `syntheticSource` exists only in the fixtures, never in a response. */
export type MockCamera = CameraDetail & { snapshot: CameraDetail['snapshot'] & { syntheticSource?: { thumbnail: string } } }
export type MockPointDetail = Omit<PointDetail, 'cameras'> & { cameras: MockCamera[] }

export interface Ola1Dataset {
  now: number
  dataAsOf: string
  findings: DatasetFinding[]
  findingsById: Map<string, DatasetFinding>
  buckets: DatasetBucket[]
  zones: DatasetZone[]
  zonesById: Map<string, DatasetZone>
  points: DatasetPoint[]
  outages: DatasetOutage[]
  eventTypes: Map<string, DatasetEventType>
  users: DatasetUser[]
  incidents: Incident[]
  maintenance: Maintenance[]
  api: {
    summary: SummaryResponse
    points: PointsResponse
    pointDetails: Map<string, MockPointDetail>
    telemetry: Map<string, TelemetryResponse>
    spatial: Map<string, SpatialBase>
    /** Monthly KPI files by month "YYYY-MM". */
    kpis: Map<string, KpisBase>
    reports: Report[]
    reportDetail: ReportDetail
    schedules: ReportSchedule[]
    zones: Zone[]
    /** Zone versions of the fixtures, by point (only P-01 has a file). */
    zoneVersions: Map<string, ZoneVersion[]>
    eventRules: Pick<EventRulesResponse, 'status' | 'tbdId' | 'note' | 'items'>
    models: { items: ModelVersion[], rules: { id: string, status: string }[] }
    auditLog: (Omit<AuditEntry, 'target'> & { actionLabel?: string, ip?: string, target: AuditEntry['target'] | { kind: string, id: string, code?: string, version?: number } })[]
  }
}

export interface AuditEntry {
  id: string
  at: string
  action: string
  user: UserRef
  role: string
  target: { kind: string, id: string, code?: string } | null
  reason: string | null
  result: 'ok' | 'denied'
}

/** In-memory state for user actions in mock mode. */
export interface Ola1State {
  reviews: Map<string, FindingReview>
  extraTrace: Map<string, TraceEntry[]>
  preserved: Set<string>
  ptzLocks: Map<string, { by: UserRef, expiresAt: number, position: { panDeg: number, tiltDeg: number, zoom: number } }>
  liveSessions: Map<string, { cameraId: string, sub: string, expiresAt: number, transport: 'file' | 'webrtc' }>
  incidents: Incident[]
  audit: AuditEntry[]
  listeners: Set<(event: StreamEvent) => void>
  /** Open SSE streams per user `sub` (limit in stream.get.ts). */
  streams: Map<string, number>
  /** Functions that close the open SSE streams of a user. A scope change calls them. */
  streamClosers: Map<string, Set<() => void>>
  /** Reports requested with "Generar ahora" (P8). */
  reports: Report[]
  /** Report schedules after the first read or change (P8). */
  schedules: ReportSchedule[] | null
  /** Zone drafts, published versions and history after the first read (P9). */
  zones: ZoneStore | null
  /** Event rules after the first read or change (P9). */
  rules: EventRule[] | null
  /** Sim mode: dataset time of the newest live message of an edge. Null in mock mode. */
  liveDataAsOf: number | null
}

export interface ZoneStore {
  published: Map<string, Zone[]>
  drafts: Map<string, Zone[]>
  versions: Map<string, ZoneVersion[]>
  /** Zones of a version, by `${pointId}:${version}`. A version without a snapshot cannot be restored. */
  snapshots: Map<string, Zone[]>
  delivery: Map<string, ZoneDelivery>
}

const AUDIT_MAX = 5000

let dataset: Promise<Ola1Dataset> | undefined
const state: Ola1State = {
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
  liveDataAsOf: null,
}

export function ola1Config() {
  return useRuntimeConfig().ola1 as { mock: boolean, fixturesDir: string, syntheticMediaDir: string, mockDefaultScope: string }
}

/** 503 when no data source is configured. Real data (database per a future ADR, edge, VMS) is outside this plan. */
export function requireOla1Source(): void {
  if (!ola1Config().mock) {
    throw createError({ statusCode: 503, statusMessage: 'Data source not available' })
  }
}

async function readJson<T>(dir: string, rel: string): Promise<T> {
  return JSON.parse(await readFile(join(dir, rel), 'utf8')) as T
}

/** Loads fixtures/ola1. Exported for tests; handlers use ola1Dataset(). */
export async function loadOla1Dataset(dir: string): Promise<Ola1Dataset> {
  const [meta, findings, buckets, zones, points, outages, eventTypes, users, incidents, maintenance, summary, pointsList] = await Promise.all([
    readJson<{ now: string }>(dir, 'dataset/meta.json'),
    readJson<DatasetFinding[]>(dir, 'dataset/findings.json'),
    readJson<DatasetBucket[]>(dir, 'dataset/observation-buckets.json'),
    readJson<DatasetZone[]>(dir, 'dataset/zones.json'),
    readJson<DatasetPoint[]>(dir, 'dataset/points.json'),
    readJson<DatasetOutage[]>(dir, 'dataset/outages.json'),
    readJson<DatasetEventType[]>(dir, 'dataset/event-types.json'),
    readJson<DatasetUser[]>(dir, 'dataset/users.json'),
    readJson<Incident[]>(dir, 'dataset/incidents.json'),
    readJson<Maintenance[]>(dir, 'dataset/maintenance.json'),
    readJson<SummaryResponse>(dir, 'api/summary.json'),
    readJson<PointsResponse>(dir, 'api/points.list.json'),
  ])
  const active = points.filter(p => p.activation === 'active' && POINT_ID.test(p.id))
  const details = await Promise.all(active.map(p => readJson<MockPointDetail>(dir, `api/points.detail.${p.id}.json`)))
  const telemetry = await Promise.all(active.map(p => readJson<TelemetryResponse>(dir, `api/points.telemetry.${p.id}.json`)))
  const spatial = await Promise.all(active.map(p => readJson<SpatialBase>(dir, `api/spatial.${p.id}.json`)))
  const kpiFiles = (await readdir(join(dir, 'api'))).filter(name => /^kpis\.\d{4}-\d{2}\.json$/.test(name)).sort()
  const kpis = await Promise.all(kpiFiles.map(name => readJson<KpisBase>(dir, `api/${name}`)))
  const [reports, reportDetail, schedules] = await Promise.all([
    readJson<{ items: Report[] }>(dir, 'api/reports.list.json'),
    readJson<ReportDetail>(dir, 'api/reports.detail.daily.json'),
    readJson<{ items: ReportSchedule[] }>(dir, 'api/report-schedules.json'),
  ])
  const [zonesList, zoneVersionsP01, eventRules, models, auditLog] = await Promise.all([
    readJson<{ items: Zone[] }>(dir, 'api/zones.list.json'),
    readJson<{ pointId: string, items: ZoneVersion[] }>(dir, 'api/zones.versions.P-01.json'),
    readJson<Ola1Dataset['api']['eventRules']>(dir, 'api/event-rules.json'),
    readJson<Ola1Dataset['api']['models']>(dir, 'api/models.json'),
    readJson<Ola1Dataset['api']['auditLog']>(dir, 'dataset/audit.json'),
  ])
  return {
    now: Date.parse(meta.now),
    dataAsOf: summary.dataAsOf,
    findings,
    findingsById: new Map(findings.map(f => [f.id, f])),
    buckets,
    zones,
    zonesById: new Map(zones.map(z => [z.id, z])),
    points,
    outages,
    eventTypes: new Map(eventTypes.map(e => [e.id, e])),
    users,
    incidents,
    maintenance,
    api: {
      summary,
      points: pointsList,
      pointDetails: new Map(details.map(d => [d.id, d])),
      telemetry: new Map(telemetry.map(t => [t.pointId, t])),
      spatial: new Map(spatial.map(s => [s.pointId, s])),
      kpis: new Map(kpis.map(k => [k.month, k])),
      reports: reports.items,
      reportDetail,
      schedules: schedules.items,
      zones: zonesList.items,
      zoneVersions: new Map([[zoneVersionsP01.pointId, zoneVersionsP01.items]]),
      eventRules: { status: eventRules.status, tbdId: eventRules.tbdId, note: eventRules.note, items: eventRules.items },
      models: { items: models.items, rules: models.rules },
      auditLog,
    },
  }
}

export function ola1Dataset(): Promise<Ola1Dataset> {
  requireOla1Source()
  if (!dataset) {
    dataset = loadOla1Dataset(ola1Config().fixturesDir).then(async (ds) => {
      await alignSyntheticEvidence(ds, { sidecar: syntheticSidecarPath, media: syntheticMediaPath })
      clock = { base: ds.now, since: Date.now() }
      // Sim mode: "now" of the dataset advances in real time, so live findings fall inside the
      // current shift and today. Mock mode keeps the frozen "now" (the tests depend on it).
      if (edgeModeActive()) Object.defineProperty(ds, 'now', { get: mockNow, enumerable: true })
      return ds
    })
    dataset.catch(() => {
      dataset = undefined
    })
  }
  return dataset
}

/**
 * Clock of the mock mode: the fixed "now" of the dataset plus the time since the server loaded it.
 * User actions (audit, zone versions) get this time, so they sort after the fixture records.
 */
let clock: { base: number, since: number } | null = null
export function mockNow(): number {
  return datasetTime(Date.now())
}

/**
 * Wall-clock time (ms) in the time base of the dataset: the same shift as `mockNow()`.
 * Sim mode maps every live time with it, so differences (latency) do not change.
 */
export function datasetTime(wallMs: number): number {
  return clock ? clock.base + (wallMs - clock.since) : wallMs
}

export function ola1State(): Ola1State {
  return state
}

/**
 * Envelope of every response. Mock mode fixes "now" at dataset/meta.json -> now. Sim mode moves
 * `dataAsOf` to the newest live message. The data stay simulated: `simulated` is always true.
 */
export function envelope(ds: Ola1Dataset): Envelope {
  const fixtureAsOf = Date.parse(ds.dataAsOf)
  const live = state.liveDataAsOf
  const dataAsOf = live !== null && live > fixtureAsOf ? new Date(live).toISOString() : ds.dataAsOf
  return { generatedAt: new Date(ds.now).toISOString(), dataAsOf, simulated: true }
}

export function userRef(auth: AuthContext): UserRef {
  const name = auth.user.name || auth.user.sub
  const initials = name.split(/\s+/).filter(Boolean).slice(0, 2).map(part => part[0]?.toUpperCase() ?? '').join('') || '?'
  return { sub: auth.user.sub, name, initials }
}

/**
 * Point scope of the user (05_roles_permisos.md §3). In mock mode it comes from dataset/users.json
 * by `sub`. A user that is not in the list gets no points (deny by default), unless the dev config
 * sets NUXT_OLA1_MOCK_DEFAULT_SCOPE=all. The real scope will come from P9.
 */
export function pointScope(ds: Ola1Dataset, auth: AuthContext): PointScope {
  const listed = ds.users.find(u => u.sub === auth.user.sub)?.pointScope
  if (listed) return listed
  return ola1Config().mockDefaultScope === 'all' ? 'all' : []
}

/**
 * Global data and global settings (contract KPI, reports, event rules, schedules, users, audit) cover
 * every point. A user with a partial point scope cannot read or change them (05_roles_permisos.md §3).
 */
export function hasFullScope(ds: Ola1Dataset, auth: AuthContext): boolean {
  return pointScope(ds, auth) === 'all'
}
export function requireFullScope(ds: Ola1Dataset, auth: AuthContext): void {
  if (!hasFullScope(ds, auth)) throw createError({ statusCode: 403, statusMessage: 'Forbidden' })
}

/** Finding with the in-memory review applied. */
export function currentFinding(f: DatasetFinding): DatasetFinding {
  const review = state.reviews.get(f.id)
  return review || state.preserved.has(f.id) ? { ...f, review: review ?? f.review, preserved: f.preserved || state.preserved.has(f.id) } : f
}

/** Finding by id inside the user scope. Out of scope and unknown ids are the same 404. */
export async function findingInScope(id: string, auth: AuthContext): Promise<{ ds: Ola1Dataset, finding: DatasetFinding }> {
  const ds = await ola1Dataset()
  const raw = ds.findingsById.get(id)
  const scope = pointScope(ds, auth)
  if (!raw || !raw.publishedAt || (scope !== 'all' && !scope.includes(raw.pointId))) {
    throw createError({ statusCode: 404, statusMessage: 'Not found' })
  }
  return { ds, finding: currentFinding(raw) }
}

export async function pointInScope(id: string, auth: AuthContext): Promise<{ ds: Ola1Dataset, detail: MockPointDetail }> {
  const ds = await ola1Dataset()
  const detail = ds.api.pointDetails.get(id)
  const scope = pointScope(ds, auth)
  if (!detail || (scope !== 'all' && !scope.includes(id))) {
    throw createError({ statusCode: 404, statusMessage: 'Not found' })
  }
  return { ds, detail }
}

/** Audit entry (PR-4). Kept in memory and written as a structured log line without personal data. */
export function audit(event: H3Event, auth: AuthContext, action: string, target: AuditEntry['target'], reason: string | null = null, result: AuditEntry['result'] = 'ok') {
  const entry: AuditEntry = {
    id: crypto.randomUUID(),
    at: new Date(mockNow()).toISOString(),
    action,
    user: userRef(auth),
    role: auth.user.roles.join(','),
    target,
    reason,
    result,
  }
  state.audit.unshift(entry)
  if (state.audit.length > AUDIT_MAX) {
    // Evidence views are the most frequent entries: drop the oldest one first, so they never push out a configuration change.
    const oldestView = state.audit.findLastIndex(e => e.action.startsWith('evidence_view'))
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

export function addTrace(id: string, entry: TraceEntry) {
  const list = state.extraTrace.get(id) ?? []
  list.push(entry)
  state.extraTrace.set(id, list)
}

/** Camera by id inside the user scope. The camera id starts with its point id (P-01-TOP). */
export async function cameraInScope(id: string, auth: AuthContext): Promise<{ ds: Ola1Dataset, detail: MockPointDetail, camera: MockCamera }> {
  const { ds, detail } = await pointInScope(id.slice(0, 4), auth)
  const camera = detail.cameras.find(c => c.id === id)
  if (!camera) throw createError({ statusCode: 404, statusMessage: 'Not found' })
  return { ds, detail, camera }
}

/** Synthetic video of a camera in mock mode: the thumbnail name without the "_miniatura.jpg" suffix. */
export function cameraVideoName(camera: MockCamera): string | undefined {
  return camera.snapshot.syntheticSource?.thumbnail.replace(/_miniatura\.jpg$/, '.mp4')
}

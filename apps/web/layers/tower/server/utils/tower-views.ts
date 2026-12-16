// Responses of P1 (summary), P2 (findings) and P4/P5 (points), computed from the store (ADR 0020).
import type { PointScope, Window } from '../../shared/tower-compute'
import {
  applyFindingFilters,
  bucketsIn,
  complianceRate,
  DAY,
  filterFindings,
  hourlyBars,
  inScope,
  localDayStart,
  median,
  MINUTE,
  onTimeRate,
  precedingWindows,
  resolveWindow,
  sortFindings,
  statusAgainst,
  toListItem,
} from '../../shared/tower-compute'
import type {
  PreserveReason,
  FindingDetail,
  FindingListItem,
  FindingsPage,
  FindingsQuery,
  Incident,
  KpiTile,
  MapPoint,
  PointDetail,
  PointsResponse,
  SummaryQuery,
  SummaryResponse,
  TraceEntry,
} from '../../shared/tower'
import { INCIDENT_COMPONENT_LABELS, POINT_STATUS_LABELS, PRESERVE_REASON_LABELS, STALE_AFTER_MINUTES } from '../../shared/tower'
import { liveTrace } from '../edge/live'
import { pointStatus } from '../store/status'
import type { TowerStore, StoredFinding, StoredIncident } from '../store/store'
import { currentFinding, envelope, towerState } from './tower-data'
import { availabilityOf, cameraView, healthRows, monthStartOf, pointRows } from './tower-points'

const iso = (ms: number) => new Date(ms).toISOString()

export function listItem(ds: TowerStore, f: StoredFinding): FindingListItem {
  return toListItem(f, ds.eventTypes.get(f.typeId)?.label ?? f.typeId, ds.zonesById.get(f.zoneId)?.name ?? f.zoneId)
}

function eppZones(ds: TowerStore): Set<string> {
  return new Set(ds.zones.filter(z => z.activeEventTypeIds.includes('no_helmet')).map(z => z.id))
}

function filtersOf(q: SummaryQuery | FindingsQuery): Record<string, unknown> {
  return Object.fromEntries(Object.entries(q).filter(([, v]) => v !== undefined))
}

export function allFindings(ds: TowerStore): StoredFinding[] {
  return ds.findings.map(currentFinding)
}

// ---------------------------------------------------------------- P2 findings
export function findingsPage(ds: TowerStore, q: FindingsQuery, scope: PointScope): FindingsPage {
  const w = resolveWindow(q, ds.now, 'today')
  const base = filterFindings(allFindings(ds), w, q, scope)
  const filtered = sortFindings(applyFindingFilters(base, q), q.sort)
  const start = (q.page - 1) * q.pageSize
  return {
    ...envelope(ds),
    items: filtered.slice(start, start + q.pageSize).map(f => listItem(ds, f)),
    total: filtered.length,
    page: q.page,
    pageSize: q.pageSize,
    filters: { ...filtersOf(q), period: w.period },
    counts: {
      critical: base.filter(f => f.severity === 'critical').length,
      nonCritical: base.filter(f => f.severity !== 'critical').length,
      pending: base.filter(f => f.review.status === 'pending').length,
    },
  }
}

export function findingDetail(ds: TowerStore, f: StoredFinding): FindingDetail {
  const state = towerState()
  const zone = ds.zonesById.get(f.zoneId)
  const type = ds.eventTypes.get(f.typeId)
  const point = ds.inventory.get(f.pointId)?.data
  const edge = { kind: 'system' as const, id: `${f.pointId}-edge` }
  const trace: TraceEntry[] = [
    { step: 'captured', label: `Captura en ${f.cameraId.split('-').slice(2).join('-')}`, at: f.capturedAt, actor: edge },
    { step: 'detected', label: 'Detección y anonimización en el borde', at: f.detectedAt, actor: edge, detail: { modelVersion: f.modelVersion, rulesVersion: f.rulesVersion } },
  ]
  if (f.queuedLocally) trace.push({ step: 'queued', label: 'En cola local por falta de enlace', at: f.detectedAt, actor: edge })
  const live = liveTrace(ds, f)
  if (f.publishedAt) trace.push({ step: 'published', label: 'Publicado en la plataforma', at: f.publishedAt, actor: { kind: 'system', id: 'platform' }, ...(live.published ? { detail: live.published } : {}) })
  trace.push(...live.extra)
  if (f.review.decidedAt && f.review.decidedBy) {
    const label = { pending: 'Pendiente', confirmed: 'Hallazgo confirmado', dismissed: 'Hallazgo descartado', escalated: `Escalado a ${f.review.escalatedTo ?? 'HSS'}` }[f.review.status]
    trace.push({ step: 'decided', label, at: f.review.decidedAt, actor: { kind: 'user', ...f.review.decidedBy } })
  }
  if (f.preservation) {
    const reason = PRESERVE_REASON_LABELS[f.preservation.reason as PreserveReason] ?? f.preservation.reason
    trace.push({ step: 'preserved', label: `Evidencia preservada · ${reason}`, at: f.preservation.at, actor: { kind: 'user', ...f.preservation.by } })
  }
  trace.push(...(state.extraTrace.get(f.id) ?? []))
  const captured = Date.parse(f.capturedAt)
  const reportAt = localDayStart(captured) + DAY + 6 * 60 * MINUTE
  if (reportAt < ds.now) trace.push({ step: 'reported', label: 'Incluido en el reporte diario', at: iso(reportAt), actor: { kind: 'system', id: 'reports' } })
  trace.sort((a, b) => a.at.localeCompare(b.at))

  const stored = ds.evidence.get(f.id)?.stored
  return {
    ...listItem(ds, f),
    ...envelope(ds),
    closedAt: f.closedAt,
    path: f.path ?? [],
    typeRule: type?.rule ?? '',
    pointName: point?.name ?? f.pointId,
    zoneKind: zone?.kind ?? 'monitoring',
    detectedAt: f.detectedAt,
    queuedLocally: f.queuedLocally,
    modelVersion: f.modelVersion,
    rulesVersion: f.rulesVersion,
    location: f.location,
    evidence: {
      anonymized: f.evidence.anonymized,
      anonymizedAt: f.evidence.anonymizedAt,
      imageUrl: f.evidence.imageUrl,
      clipUrl: f.evidence.clipUrl,
      clipSeconds: f.evidence.clipSeconds,
      complete: f.evidence.complete,
      boxes: f.evidence.boxes,
      image: stored?.thumbnail ? 'stored' : 'on_demand',
      clip: stored?.clip ? 'stored' : 'on_demand',
    },
    review: f.review,
    preserved: f.preserved,
    retentionUntil: f.preserved ? null : iso(captured + 60 * DAY),
    trace,
    requirementIds: ['PUB-04', 'PUB-05', 'PUB-09', ...(type?.requirementIds ?? [])],
  }
}

// ---------------------------------------------------------------- incidents
/** Incident of the store or of the user state, with the computed fields (point name, SLA state). */
export function incidentView(ds: TowerStore, i: StoredIncident | Incident): Incident {
  const now = ds.now
  const due = Date.parse(i.sla.resolutionDueAt)
  const end = i.resolvedAt ? Date.parse(i.resolvedAt) : now
  return {
    ...i,
    pointName: ds.inventory.get(i.pointId)?.data.name ?? null,
    componentLabel: INCIDENT_COMPONENT_LABELS[i.component],
    slaBreached: end > due,
    slaAtRisk: !i.resolvedAt && end <= due && due - end < 60 * MINUTE,
  }
}

/** Every incident (users and live health first, then the history), newest first. */
export function allIncidents(ds: TowerStore): Incident[] {
  return [...towerState().incidents, ...[...ds.incidents].reverse()].map(i => incidentView(ds, i))
}

// ---------------------------------------------------------------- P4 and P5 points
function availabilityKpi(ds: TowerStore, scope: PointScope, label: string): KpiTile {
  const from = monthStartOf(ds.now)
  const pts = ds.points.filter(p => ds.isActivated(p.id) && inScope(scope, p.id))
  const value = availabilityOf(ds, pts, from, ds.now)
  const trend = [7, 6, 5, 4, 3, 2, 1, 0].map(d => availabilityOf(ds, pts, from, ds.now - d * DAY)).filter(v => v !== null)
  return { id: 'KPI-11', label, value, unit: 'percent', target: 97, secondary: 'mes · meta agregada ≥ 97 %', trend, status: value === null ? 'no_data' : statusAgainst(value, 97, 95), ...(value === null ? { noDataReason: 'Sin puntos activados en el mes.' } : {}), link: '/app/tower/performance' }
}

/** Snapshots expected per camera of the points in the list: one every `periodMs`, from the later of the start of the local day and the start of the scheduler. */
export function snapshotCounts(ds: TowerStore, pointIds: readonly string[], nowMs: number): { received: number, expected: number } | null {
  const schedule = ds.snapshotSchedule
  if (!schedule) return null
  const from = Math.max(localDayStart(nowMs), schedule.sinceMs)
  const perCamera = Math.floor((nowMs - from) / schedule.periodMs)
  let received = 0
  let expected = 0
  for (const id of pointIds) {
    if (!ds.presence.get(id)?.live) continue
    for (const camera of ds.inventory.get(id)?.data.cameras ?? []) {
      expected += Math.max(0, perCamera)
      received += (ds.snapshotReceipts.get(camera.cameraId) ?? []).filter(t => t >= from && t <= nowMs).length
    }
  }
  return { received, expected }
}

/** IND-24: snapshots received today against the expected ones (cadence of the scheduler). */
function imagesReceivedKpi(ds: TowerStore, pointIds: readonly string[]): PointsResponse['kpis'][number] {
  const counts = snapshotCounts(ds, pointIds, ds.now)
  const base = { id: 'IND-24', label: 'Imágenes recibidas', unit: 'percent' as const }
  if (!counts || counts.expected === 0) {
    return { ...base, value: null, secondary: 'de las esperadas · hoy', status: 'no_data', noDataReason: counts ? 'Aún no se cumple el primer período de snapshots.' : 'No hay snapshots programados: el punto no tiene enlace en vivo.' }
  }
  const pct = Math.min(100, Math.round((counts.received / counts.expected) * 100))
  return { ...base, value: pct, secondary: `${counts.received} de ${counts.expected} esperadas · hoy`, target: 95, targetLabel: '≥ 95 %', status: pct >= 95 ? 'ok' : 'warning' }
}

export function pointsList(ds: TowerStore, scope: PointScope): PointsResponse {
  const rows = pointRows(ds, scope)
  const active = rows.filter(r => r.status !== 'not_activated')
  const operating = active.filter(r => r.status !== 'offline').length
  const camsOnline = active.reduce((n, r) => n + (r.cameras?.online ?? 0), 0)
  const camsTotal = active.reduce((n, r) => n + (r.cameras?.total ?? 0), 0)
  const incidents = allIncidents(ds).filter(i => inScope(scope, i.pointId) && i.status !== 'resolved')
  const storage = active.map(r => r.edge?.storageUsedPct).filter((v): v is number => typeof v === 'number')
  const storageMax = storage.length ? Math.max(...storage) : null
  return {
    ...envelope(ds),
    kpis: [
      { id: 'KPI-04', label: 'Puntos operando', value: operating, of: active.length, unit: 'count', secondary: `${active.length} activados · tope 10`, status: operating === active.length ? 'ok' : 'warning' },
      availabilityKpi(ds, scope, 'Disponibilidad agregada'),
      { id: 'IND-20', label: 'Cámaras en línea', value: camsOnline, of: camsTotal, unit: 'count', secondary: 'cámaras del inventario', status: camsOnline === camsTotal ? 'ok' : 'warning' },
      imagesReceivedKpi(ds, active.map(r => r.id)),
      { id: 'IND-31', label: 'Incidentes abiertos', value: incidents.length, unit: 'count', secondary: `${incidents.filter(i => i.slaAtRisk).length} en riesgo de SLA`, status: incidents.some(i => i.slaAtRisk || i.slaBreached) ? 'warning' : 'ok' },
      storageMax === null
        ? { id: 'IND-25', label: 'Almacenamiento', value: null, unit: 'percent', status: 'no_data', noDataReason: 'Sin telemetría de almacenamiento del borde.' }
        : { id: 'IND-25', label: 'Almacenamiento', value: storageMax, unit: 'percent', secondary: 'uso máximo del disco del borde', target: 80, targetLabel: '< 80 %', status: storageMax < 80 ? 'ok' : 'warning' },
    ],
    items: rows,
    maxPoints: 10,
  }
}

export function pointDetail(ds: TowerStore, pointId: string): PointDetail {
  const row = pointRows(ds, 'all').find(r => r.id === pointId)!
  const inventory = ds.inventory.get(pointId)!.data
  const offline = row.status === 'offline'
  const recent = allFindings(ds)
    .filter(f => f.pointId === pointId && f.publishedAt)
    .sort((a, b) => b.capturedAt.localeCompare(a.capturedAt))
    .slice(0, 10)
  const { cameras: _counts, ...rest } = row
  return {
    ...rest,
    ...envelope(ds),
    zones: ds.currentZones(pointId).map(z => ({ id: z.id, name: z.name, kind: z.kind })),
    cameras: inventory.cameras.map(c => cameraView(ds, c, offline)),
    recentFindings: recent.map(f => listItem(ds, f)),
    maintenance: ds.maintenance.filter(m => m.pointId === pointId),
  }
}

// ---------------------------------------------------------------- P1 summary
export function summary(ds: TowerStore, q: SummaryQuery, scope: PointScope): SummaryResponse {
  const w: Window = resolveWindow(q, ds.now, 'current_shift')
  const findings = allFindings(ds)
  const epp = eppZones(ds)
  const windows = precedingWindows(w, 6)
  const stats = windows.map(([from, to]) => {
    const fs = filterFindings(findings, { from, to }, q, scope)
    return {
      critical: fs.filter(f => f.severity === 'critical').length,
      compliance: complianceRate(bucketsIn(ds.buckets, from, to, q, scope), epp).rate,
      onTime: onTimeRate(fs),
    }
  })
  const current = filterFindings(findings, w, q, scope)
  const critical = current.filter(f => f.severity === 'critical')
  const pending = current.filter(f => f.review.status === 'pending' && f.publishedAt)
  const oldestPending = pending.length ? Math.round((ds.now - Math.min(...pending.map(f => Date.parse(f.publishedAt ?? '')))) / MINUTE) : null
  const compliance = stats.at(-1)?.compliance ?? null
  const onTime = stats.at(-1)?.onTime ?? null
  const medianLatency = median(critical.flatMap(f => (f.latencySeconds === null ? [] : [f.latencySeconds])))
  const rows = pointRows(ds, scope)
  const active = rows.filter(r => r.status !== 'not_activated')
  const operating = active.filter(r => r.status !== 'offline').length
  const offline = active.length - operating
  const periodQuery = w.period === 'custom' ? `period=custom&from=${iso(w.from)}&to=${iso(w.to)}` : `period=${w.period}`
  const { mode, bars } = hourlyBars(current, w, ds.now)

  const kpis: KpiTile[] = [
    { id: 'IND-01', label: 'Hallazgos críticos', value: critical.length, unit: 'count', secondary: `${current.length - critical.length} no críticos`, trend: stats.map(s => s.critical), status: 'neutral', link: `/app/tower/alerts?severity=critical&${periodQuery}` },
    { id: 'IND-10', label: 'Pendientes de revisión', value: pending.length, unit: 'count', secondary: oldestPending !== null ? `más antiguo: hace ${oldestPending} min` : 'sin pendientes', trend: null, status: oldestPending !== null && oldestPending > 30 ? 'critical' : pending.length ? 'warning' : 'ok', link: `/app/tower/alerts?review=pending&${periodQuery}` },
    { id: 'IND-03', label: 'Cumplimiento EPP', value: compliance, unit: 'percent', target: 95, targetLabel: 'ref. 95 % (BHP define)', secondary: 'casco y chaleco', trend: stats.map(s => s.compliance), status: compliance === null ? 'neutral' : compliance >= 95 ? 'ok' : 'warning', link: `/app/tower/compliance?${periodQuery}` },
    { id: 'KPI-15', label: 'Críticos en ≤ 2 min', value: onTime, unit: 'percent', target: 95, secondary: `meta ≥ 95 % · mediana ${medianLatency ?? '—'} s`, trend: stats.map(s => s.onTime), status: onTime === null ? 'neutral' : onTime >= 95 ? 'ok' : 'critical', link: '/app/tower/performance' },
    availabilityKpi(ds, scope, 'Disponibilidad de puntos'),
    { id: 'KPI-04', label: 'Puntos operando', value: operating, of: active.length, unit: 'count', secondary: offline ? `${offline} sin enlace · tope 10` : 'tope 10', trend: null, status: offline ? 'warning' : 'ok', link: '/app/tower/points' },
  ]

  const map: MapPoint[] = rows.map(r => ({
    id: r.id,
    name: r.name,
    status: r.status,
    statusReason: r.statusReason ?? (r.status === 'not_activated' ? null : POINT_STATUS_LABELS[r.status]),
    mapPosition: r.mapPosition,
    lastSignalAt: r.lastSignalAt ?? null,
  }))

  return {
    ...envelope(ds),
    filters: { ...filtersOf(q), period: w.period },
    period: { from: iso(w.from), to: iso(w.to), label: w.label },
    kpis,
    feed: critical
      .sort((a, b) => b.capturedAt.localeCompare(a.capturedAt))
      .slice(0, 20)
      .map(f => ({ ...listItem(ds, f), isNew: ds.now - Date.parse(f.publishedAt ?? '') < 60_000 })),
    hourly: bars,
    hourlyMode: mode,
    map: { background: 'schematic', points: map },
    health: healthRows(rows, ds),
    staleAfterMinutes: STALE_AFTER_MINUTES,
  }
}

/** Status of one point now (used by P9 to decide the delivery of a zone version). */
export function pointOnline(ds: TowerStore, pointId: string): boolean {
  return pointStatus(ds, pointId, ds.now).status !== 'offline'
}

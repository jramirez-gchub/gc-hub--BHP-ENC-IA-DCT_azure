// Response builders for the Ola 1 mock mode. Shapes follow fixtures/ola1/api (04_contrato_api.md).
import type { DatasetFinding, PointScope, Window } from '../../shared/ola1-compute'
import {
  applyFindingFilters,
  availability,
  bucketsIn,
  complianceRate,
  DAY,
  filterFindings,
  formatHourMinute,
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
} from '../../shared/ola1-compute'
import type {
  CameraDetail,
  FindingDetail,
  FindingListItem,
  FindingsPage,
  FindingsQuery,
  HealthRow,
  KpiTile,
  MapPoint,
  PointDetail,
  PointRow,
  PointsResponse,
  SummaryQuery,
  SummaryResponse,
  TraceEntry,
} from '../../shared/ola1'
import { POINT_STATUS_LABELS, STALE_AFTER_MINUTES } from '../../shared/ola1'
import { liveTrace, overlayDetail, overlayRow } from '../edge/live'
import type { MockPointDetail, Ola1Dataset } from './ola1-mock'
import { currentFinding, envelope, ola1State } from './ola1-mock'

const iso = (ms: number) => new Date(ms).toISOString()

export function listItem(ds: Ola1Dataset, f: DatasetFinding): FindingListItem {
  return toListItem(f, ds.eventTypes.get(f.typeId)?.label ?? f.typeId, ds.zonesById.get(f.zoneId)?.name ?? f.zoneId)
}

function eppZones(ds: Ola1Dataset): Set<string> {
  return new Set(ds.zones.filter(z => z.activeEventTypeIds.includes('no_helmet')).map(z => z.id))
}

function filtersOf(q: SummaryQuery | FindingsQuery): Record<string, unknown> {
  return Object.fromEntries(Object.entries(q).filter(([, v]) => v !== undefined))
}

function allFindings(ds: Ola1Dataset): DatasetFinding[] {
  return ds.findings.map(currentFinding)
}

// ---------------------------------------------------------------- P2 findings
export function findingsPage(ds: Ola1Dataset, q: FindingsQuery, scope: PointScope): FindingsPage {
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

export function findingDetail(ds: Ola1Dataset, f: DatasetFinding): FindingDetail {
  const state = ola1State()
  const zone = ds.zonesById.get(f.zoneId)
  const type = ds.eventTypes.get(f.typeId)
  const point = ds.points.find(p => p.id === f.pointId)
  const edge = { kind: 'system' as const, id: `${f.pointId}-edge` }
  const trace: TraceEntry[] = [
    { step: 'captured', label: `Captura en ${f.cameraId.split('-').slice(2).join('-')}`, at: f.capturedAt, actor: edge },
    { step: 'detected', label: 'Detección y anonimización en el borde', at: f.detectedAt, actor: edge, detail: { modelVersion: f.modelVersion, rulesVersion: f.rulesVersion } },
  ]
  if (f.queuedLocally) trace.push({ step: 'queued', label: 'En cola local por falta de enlace', at: f.detectedAt, actor: edge })
  // Sim mode: a live finding adds its source, the clock skew flag, its end and the verified uploads.
  const live = liveTrace(f)
  if (f.publishedAt) trace.push({ step: 'published', label: 'Publicado en la plataforma', at: f.publishedAt, actor: { kind: 'system', id: 'platform' }, ...(live.published ? { detail: live.published } : {}) })
  trace.push(...live.extra)
  if (f.review.decidedAt && f.review.decidedBy) {
    const label = { pending: 'Pendiente', confirmed: 'Hallazgo confirmado', dismissed: 'Hallazgo descartado', escalated: `Escalado a ${f.review.escalatedTo ?? 'HSS'}` }[f.review.status]
    trace.push({ step: 'decided', label, at: f.review.decidedAt, actor: { kind: 'user', ...f.review.decidedBy } })
  }
  trace.push(...(state.extraTrace.get(f.id) ?? []))
  const captured = Date.parse(f.capturedAt)
  const reportAt = localDayStart(captured) + DAY + 6 * 60 * MINUTE
  if (reportAt < ds.now) trace.push({ step: 'reported', label: 'Incluido en el reporte diario', at: iso(reportAt), actor: { kind: 'system', id: 'reports' } })
  trace.sort((a, b) => a.at.localeCompare(b.at))

  // The synthetic source is an internal mock detail. The browser only sees the evidence URLs.
  const evidence = { ...f.evidence }
  delete evidence.syntheticSource
  return {
    ...listItem(ds, f),
    ...envelope(ds),
    typeRule: type?.rule ?? '',
    pointName: point?.name ?? f.pointId,
    zoneKind: zone?.kind ?? 'monitoring',
    detectedAt: f.detectedAt,
    queuedLocally: f.queuedLocally,
    modelVersion: f.modelVersion,
    rulesVersion: f.rulesVersion,
    location: f.location,
    evidence,
    review: f.review,
    preserved: f.preserved,
    retentionUntil: f.preserved ? null : iso(captured + 60 * DAY),
    trace,
    requirementIds: ['PUB-04', 'PUB-05', 'PUB-09', ...(type?.requirementIds ?? [])],
  }
}

// ---------------------------------------------------------------- P4 and P5 points
function pointRows(ds: Ola1Dataset, scope: PointScope): PointRow[] {
  // Sim mode: a point with a live edge shows its live status, signal, cameras and telemetry.
  return ds.api.points.items.filter(p => p.status === 'not_activated' || inScope(scope, p.id)).map(overlayRow)
}

function healthRows(rows: PointRow[], ds: Ola1Dataset): HealthRow[] {
  const active = rows.filter(r => r.status !== 'not_activated')
  const offline = active.filter(r => r.status === 'offline')
  const attention = active.filter(r => r.status === 'attention')
  const camsOnline = active.reduce((n, r) => n + (r.cameras?.online ?? 0), 0)
  const camsTotal = active.reduce((n, r) => n + (r.cameras?.total ?? 0), 0)
  const queued = active.reduce((n, r) => n + (r.queuedEvents ?? 0), 0)
  const hot = Math.max(0, ...active.map(r => r.edge?.tempC ?? 0))
  return [
    {
      component: 'cameras',
      label: 'Cámaras',
      status: camsOnline === camsTotal ? 'ok' : 'warning',
      value: `${camsOnline} de ${camsTotal}`,
      detail: offline.length ? `${offline.map(r => r.id).join(', ')} sin enlace: ${camsTotal - camsOnline} cámaras sin datos` : 'Todas en línea',
    },
    {
      component: 'link',
      label: 'Enlace',
      status: offline.length ? 'critical' : 'ok',
      value: offline.length ? `${offline.length} ${offline.length === 1 ? 'punto' : 'puntos'} sin enlace` : 'Normal',
      detail: offline.length ? `${offline.map(r => `${r.id} desde ${r.lastSignalAt ? formatHourMinute(r.lastSignalAt) : '—'}`).join(' · ')} · ${queued} eventos en cola local` : 'Enlace principal activo en todos los puntos',
    },
    {
      component: 'energy',
      label: 'Energía',
      status: attention.length ? 'warning' : 'ok',
      value: attention.length ? `${attention.length} en atención` : 'Normal',
      detail: attention.length ? attention.map(r => `${r.id} · batería ${r.energy?.batterySocPct ?? '—'} % · autonomía ${r.energy?.autonomyDays?.toLocaleString('es-CL') ?? '—'} días`).join(' · ') : 'Baterías sobre el umbral',
    },
    {
      component: 'edge',
      label: 'Cómputo de borde',
      status: hot >= 70 ? 'critical' : 'ok',
      value: hot >= 70 ? 'Temperatura alta' : 'Normal',
      detail: `${hot || '—'} °C máx.`,
    },
    {
      component: 'platform',
      label: 'Plataforma y dashboards',
      status: 'ok',
      value: 'Normal',
      detail: `Último cálculo de KPI ${formatHourMinute(ds.dataAsOf)}`,
    },
  ]
}

function monthStart(ds: Ola1Dataset): number {
  const d = new Date(ds.now)
  return localDayStart(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1, 12))
}

function scopedPoints(ds: Ola1Dataset, scope: PointScope) {
  return ds.points.filter(p => p.activatedAt && inScope(scope, p.id))
}

function availabilityKpi(ds: Ola1Dataset, scope: PointScope, label: string): KpiTile {
  const from = monthStart(ds)
  const pts = scopedPoints(ds, scope)
  const value = availability(pts, ds.outages, from, ds.now)
  const trend = [7, 6, 5, 4, 3, 2, 1, 0].map(d => availability(pts, ds.outages, from, ds.now - d * DAY)).filter(v => v !== null)
  return { id: 'KPI-11', label, value, unit: 'percent', target: 97, secondary: 'mes · meta agregada ≥ 97 %', trend, status: statusAgainst(value, 97, 95), link: '/app/ola1/performance' }
}

export function pointsList(ds: Ola1Dataset, scope: PointScope): PointsResponse {
  const rows = pointRows(ds, scope)
  const active = rows.filter(r => r.status !== 'not_activated')
  const operating = active.filter(r => r.status !== 'offline').length
  const camsOnline = active.reduce((n, r) => n + (r.cameras?.online ?? 0), 0)
  const snaps = active.length ? Math.round((active.reduce((n, r) => n + (r.snapshotsReceivedTodayPct ?? 0), 0) / active.length) * 10) / 10 : null
  const incidents = [...ola1State().incidents, ...ds.incidents].filter(i => inScope(scope, i.pointId) && i.status !== 'resolved')
  const storage = ds.api.points.kpis.find(k => k.id === 'IND-25')
  return {
    ...envelope(ds),
    kpis: [
      { id: 'KPI-04', label: 'Puntos operando', value: operating, of: active.length, unit: 'count', secondary: `${active.length} activados · tope 10`, status: operating === active.length ? 'ok' : 'warning' },
      availabilityKpi(ds, scope, 'Disponibilidad agregada'),
      { id: 'IND-20', label: 'Cámaras en línea', value: camsOnline, of: active.length * 4, unit: 'count', secondary: '4 por punto', status: camsOnline === active.length * 4 ? 'ok' : 'warning' },
      { id: 'IND-24', label: 'Imágenes recibidas', value: snaps, unit: 'percent', secondary: 'de las esperadas · hoy', status: statusAgainst(snaps, 98, 95) },
      { id: 'IND-31', label: 'Incidentes abiertos', value: incidents.length, unit: 'count', secondary: `${incidents.filter(i => i.slaAtRisk).length} en riesgo de SLA`, status: incidents.some(i => i.slaAtRisk) ? 'warning' : 'ok' },
      ...(storage ? [{ ...storage, status: statusAgainst(100 - (storage.value ?? 0), 20) }] : []),
    ],
    items: rows,
    maxPoints: 10,
  }
}

function cameraView(camera: MockPointDetail['cameras'][number]): CameraDetail {
  const snapshot = { ...camera.snapshot }
  delete snapshot.syntheticSource
  const lock = ola1State().ptzLocks.get(camera.id)
  const locked = lock && lock.expiresAt > Date.now() ? lock : undefined
  return {
    id: camera.id,
    code: camera.code,
    kind: camera.kind,
    label: camera.label,
    online: camera.online,
    panDeg: camera.panDeg,
    fovDeg: camera.fovDeg,
    rangeM: camera.rangeM,
    protocol: camera.protocol,
    snapshot,
    live: camera.live,
    ...(camera.ptz
      ? {
          ptz: {
            ...camera.ptz,
            lockedBy: locked?.by ?? null,
            lockExpiresAt: locked ? iso(locked.expiresAt) : null,
            position: locked?.position ?? camera.ptz.position,
          },
        }
      : {}),
  }
}

export function pointDetail(ds: Ola1Dataset, fixture: MockPointDetail): PointDetail {
  const detail = overlayDetail(fixture)
  const recent = allFindings(ds)
    .filter(f => f.pointId === detail.id && f.publishedAt)
    .sort((a, b) => b.capturedAt.localeCompare(a.capturedAt))
    .slice(0, 10)
  return {
    ...detail,
    ...envelope(ds),
    cameras: detail.cameras.map(cameraView),
    recentFindings: recent.map(f => listItem(ds, f)),
  }
}

// ---------------------------------------------------------------- P1 summary
export function summary(ds: Ola1Dataset, q: SummaryQuery, scope: PointScope): SummaryResponse {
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
    { id: 'IND-01', label: 'Hallazgos críticos', value: critical.length, unit: 'count', secondary: `${current.length - critical.length} no críticos`, trend: stats.map(s => s.critical), status: 'neutral', link: `/app/ola1/alerts?severity=critical&${periodQuery}` },
    { id: 'IND-10', label: 'Pendientes de revisión', value: pending.length, unit: 'count', secondary: oldestPending !== null ? `más antiguo: hace ${oldestPending} min` : 'sin pendientes', trend: null, status: oldestPending !== null && oldestPending > 30 ? 'critical' : pending.length ? 'warning' : 'ok', link: `/app/ola1/alerts?review=pending&${periodQuery}` },
    { id: 'IND-03', label: 'Cumplimiento EPP', value: compliance, unit: 'percent', target: 95, targetLabel: 'ref. 95 % (BHP define)', secondary: 'casco y chaleco', trend: stats.map(s => s.compliance), status: compliance === null ? 'neutral' : compliance >= 95 ? 'ok' : 'warning', link: `/app/ola1/compliance?${periodQuery}` },
    { id: 'KPI-15', label: 'Críticos en ≤ 2 min', value: onTime, unit: 'percent', target: 95, secondary: `meta ≥ 95 % · mediana ${medianLatency ?? '—'} s`, trend: stats.map(s => s.onTime), status: onTime === null ? 'neutral' : onTime >= 95 ? 'ok' : 'critical', link: '/app/ola1/performance' },
    availabilityKpi(ds, scope, 'Disponibilidad de puntos'),
    { id: 'KPI-04', label: 'Puntos operando', value: operating, of: active.length, unit: 'count', secondary: offline ? `${offline} sin enlace · tope 10` : 'tope 10', trend: null, status: offline ? 'warning' : 'ok', link: '/app/ola1/points' },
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

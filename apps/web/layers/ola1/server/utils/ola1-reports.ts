// P8 · Reportes (mock mode). The generated reports come from fixtures/ola1/api/reports.list.json.
// "Generar ahora" and the schedule changes stay in memory.
import type { PointScope } from '../../shared/ola1-compute'
import { pct } from '../../shared/ola1-compute'
import type { Report, ReportDetail, ReportSchedule, ReportsQuery, ReportsResponse, ReportType } from '../../shared/ola1-reports'
import { REPORT_TYPES } from '../../shared/ola1-reports'
import type { Ola1Dataset } from './ola1-mock'
import { envelope, ola1State } from './ola1-mock'

/** An on-demand report is ready 4 s after the request (simulated job). */
const JOB_SECONDS = 4

/** Reports are global documents. Only a user with every point sees their content. */
export const hasFullAccess = (scope: PointScope) => scope === 'all'

/** Marks an on-demand report as generated when its simulated job ends. `mockNow` is the clock of the mock data. */
function settle(report: Report, at: number, mockNow: number): Report {
  if (!report.onDemand || report.generatedAt || !report.requestedAt) return report
  const requested = Date.parse(report.requestedAt)
  return at - requested >= JOB_SECONDS * 1000 ? { ...report, generatedAt: new Date(mockNow).toISOString(), delivery: 'on_time' } : report
}

export function allReports(ds: Ola1Dataset): Report[] {
  const state = ola1State()
  state.reports = state.reports.map(r => settle(r, Date.now(), ds.now))
  return [...state.reports, ...ds.api.reports]
}

export function reportsPage(ds: Ola1Dataset, q: ReportsQuery, scope: PointScope): ReportsResponse {
  const all = allReports(ds)
  const full = hasFullAccess(scope)
  const committed = all.filter(r => r.dueAt && !r.onDemand)
  const onTime = committed.filter(r => r.delivery === 'on_time').length
  const filtered = all.filter(r => (!q.type || r.type === q.type) && (!q.delivery || r.delivery === q.delivery))
  const start = (q.page - 1) * q.pageSize
  return {
    ...envelope(ds),
    items: filtered.slice(start, start + q.pageSize).map(r => (full ? r : { ...r, summary: undefined })),
    total: filtered.length,
    page: q.page,
    pageSize: q.pageSize,
    kpi: { id: 'KPI-05', value: pct(onTime, committed.length), target: 95, onTime, committed: committed.length },
    countsByType: Object.fromEntries(REPORT_TYPES.map(t => [t, all.filter(r => r.type === t).length])) as Record<ReportType, number>,
    fullAccess: full,
  }
}

const SECTIONS: Record<ReportType, { id: string, title: string, text: string }[]> = {
  daily: [
    { id: 'summary', title: 'Resumen del día', text: 'Críticos, no críticos y cumplimiento EPP.' },
    { id: 'critical', title: 'Hallazgos críticos', text: 'Lista con evidencia anonimizada y decisión humana.' },
    { id: 'non_critical', title: 'Hallazgos no críticos', text: 'Requerido por PUB-03.' },
    { id: 'trends', title: 'Tendencias', text: 'Por zona, turno y hora.' },
    { id: 'points', title: 'Estado de puntos y cámaras', text: 'Disponibilidad, caídas e incidentes.' },
    { id: 'pending', title: 'Pendientes', text: 'Hallazgos sin revisión al cierre.' },
  ],
  weekly: [
    { id: 'summary', title: 'Resumen de la semana', text: 'Hallazgos por tipo y severidad.' },
    { id: 'trends', title: 'Tendencias', text: 'Cumplimiento EPP por zona, turno y hora.' },
    { id: 'kpi', title: 'KPI de la semana', text: 'Publicación en plazo, disponibilidad y revisión humana.' },
    { id: 'incidents', title: 'Incidentes técnicos', text: 'Abiertos, resueltos y en riesgo de SLA.' },
  ],
  monthly: [
    { id: 'summary', title: 'Resumen del mes', text: 'Hallazgos, cumplimiento y disponibilidad.' },
    { id: 'kpi', title: 'KPI contractuales', text: 'KPI-01 a KPI-17 contra su meta.' },
    { id: 'trends', title: 'Tendencias', text: 'Comparación con los meses anteriores.' },
    { id: 'actions', title: 'Acciones y pendientes', text: 'Puntos abiertos para la reunión de desempeño.' },
  ],
  hss_events: [
    { id: 'events', title: 'Eventos HSS', text: 'Cada evento con su evidencia visual anonimizada.' },
    { id: 'decisions', title: 'Decisión humana', text: 'Confirmados, descartados y escalados.' },
    { id: 'trace', title: 'Trazabilidad', text: 'De la captura a la publicación.' },
  ],
  availability: [
    { id: 'cameras', title: 'Estado de cámaras', text: 'Disponibilidad por punto y por cámara.' },
    { id: 'outages', title: 'Caídas', text: 'Causa, duración y acción correctiva.' },
    { id: 'access', title: 'Accesos', text: 'Video en vivo, PTZ y exportaciones.' },
    { id: 'incidents', title: 'Incidentes', text: 'Cumplimiento del SLA.' },
  ],
  timelapse: [],
}

export function reportDetail(ds: Ola1Dataset, report: Report): ReportDetail {
  const fixture = ds.api.reportDetail.id === report.id ? ds.api.reportDetail : null
  return {
    ...envelope(ds),
    ...report,
    sections: fixture?.sections ?? SECTIONS[report.type],
    downloads: report.generatedAt ? report.formats.map(format => ({ format, url: `/api/ola1/reports/${report.id}/download?format=${format}` })) : [],
  }
}

export function schedules(ds: Ola1Dataset): ReportSchedule[] {
  const state = ola1State()
  state.schedules ??= ds.api.schedules.map(s => ({ ...s }))
  return state.schedules
}

const MAX_ON_DEMAND = 50
let requestCounter = 0

/** New on-demand report in state, or null at the limit. `requestedAt` drives the simulated job. */
export function requestReport(type: ReportType, label: string): Report | null {
  if (ola1State().reports.length >= MAX_ON_DEMAND) return null
  const now = Date.now()
  const report: Report = {
    id: `RPT-X-${type.slice(0, 1).toUpperCase()}-${now.toString(36).toUpperCase()}-${(requestCounter++ % 1296).toString(36).toUpperCase()}`,
    type,
    label,
    periodFrom: null,
    periodTo: null,
    generatedAt: null,
    dueAt: null,
    delivery: 'pending',
    languages: ['es'],
    formats: ['pdf', 'xlsx'],
    onDemand: true,
    requestedAt: new Date(now).toISOString(),
  }
  ola1State().reports.unshift(report)
  return report
}

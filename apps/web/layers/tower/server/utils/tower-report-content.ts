// P8 · Content of a report, computed once from the store for its period. The preview (sections), the PDF and the
// XLSX read this one model, so every file shows the same numbers as the API (ADR 0022).
// Privacy (01_principios.md PR-1, PR-6): the model has aggregates and findings by point, zone and type. It never has
// the name of a reviewer, a worker or a free text that a person wrote (notes, incident titles).
import type { ReviewStatus, Severity, Shift } from '../../shared/tower'
import { EVENT_TYPE_LABELS, INCIDENT_COMPONENT_LABELS } from '../../shared/tower'
import { bucketsIn, complianceRate, DAY, HOUR, localDayStart, localParts, shiftOf } from '../../shared/tower-compute'
import type { Report, ReportType } from '../../shared/tower-reports'
import { isProduction } from '../store/config'
import type { TowerStore, StoredFinding } from '../store/store'
import { currentFinding, envelope, towerState } from './tower-data'
import { availabilityOf } from './tower-points'

/** Rows of the table "Hallazgos críticos más recientes" in the PDF. The XLSX has the full list. */
export const REPORT_RECENT_CRITICAL = 10
/** Findings of the period in the model (XLSX sheet "Hallazgos"). Over the cap the XLSX says so. */
export const REPORT_MAX_FINDINGS = 20_000
/** Outages and incidents listed in the availability report. */
export const REPORT_MAX_EVENTS = 200

export type ReportSectionId = 'by_time' | 'by_point' | 'by_type' | 'critical' | 'compliance' | 'points' | 'pending' | 'availability' | 'outages' | 'incidents'

/** Sections of each report type, in the order of the PDF and of the preview. */
export const REPORT_SECTIONS: Record<ReportType, readonly ReportSectionId[]> = {
  daily: ['by_time', 'by_point', 'by_type', 'critical', 'compliance', 'points', 'pending'],
  weekly: ['by_time', 'by_point', 'by_type', 'critical', 'compliance', 'points', 'pending'],
  monthly: ['by_time', 'by_point', 'by_type', 'critical', 'compliance', 'points', 'pending'],
  hss_events: ['by_time', 'by_point', 'by_type', 'critical', 'pending'],
  availability: ['availability', 'outages', 'incidents'],
  timelapse: [],
}

export interface ReportFindingRow { code: string, capturedAt: string, pointId: string, zoneName: string, typeLabel: string, severity: Severity, review: ReviewStatus, shift: Shift }
export interface ReportPointRow {
  pointId: string
  name: string | null
  critical: number
  nonCritical: number
  confirmed: number
  dismissed: number
  escalated: number
  pending: number
  availability: number | null
  cameras: number | null
  /** Outages that are not maintenance, inside the period. */
  outages: number
  maintenance: number
  incidents: number
}
export interface ReportBar { from: number, label: string, day: number, night: number }
export interface ReportOutageRow { pointId: string, start: string, end: string | null, minutes: number, causeLabel: string, maintenance: boolean }
export interface ReportIncidentRow { pointId: string, componentLabel: string, openedAt: string, statusLabel: string }
export interface ReportSection { id: ReportSectionId, title: string, text: string }

export interface ReportContent {
  report: Report
  simulated: boolean
  /** Report of a development server: never evidence of acceptance, also with the data of a real point (ADR 0038). */
  development: boolean
  dataAsOf: string
  period: { from: number, to: number } | null
  activatedPointIds: string[]
  notActivatedPointIds: string[]
  totals: { critical: number, nonCritical: number, total: number, confirmed: number, dismissed: number, escalated: number, pending: number, dayShift: number, nightShift: number }
  compliance: { all: number | null, day: number | null, night: number | null, observations: number }
  /** Availability (KPI-11) of the activated points in the period. */
  availability: number | null
  series: { mode: 'hour' | 'day', bars: ReportBar[] }
  byType: { label: string, count: number }[]
  byPoint: ReportPointRow[]
  /** Findings of the period, newest first, at most REPORT_MAX_FINDINGS. */
  findings: ReportFindingRow[]
  findingsTotal: number
  outages: ReportOutageRow[]
  outagesTotal: number
  incidents: ReportIncidentRow[]
  incidentsTotal: number
  sections: ReportSection[]
}

/** Published findings captured in [from, to), with the decisions of the users. */
export function periodFindings(ds: TowerStore, from: number, to: number): StoredFinding[] {
  return ds.findings.map(currentFinding).filter((f) => {
    const at = Date.parse(f.capturedAt)
    return f.publishedAt !== null && at >= from && at < to
  })
}

export interface PeriodStats { critical: number, nonCritical: number, complianceRate: number | null, pending: number, dayCompliance: number | null, nightCompliance: number | null, observations: number }

/** Numbers of the list summary and of the KPI tiles. One function for both. */
export function periodStats(ds: TowerStore, from: number, to: number, findings = periodFindings(ds, from, to)): PeriodStats {
  const epp = new Set(ds.zones.filter(z => z.activeEventTypeIds.includes('no_helmet')).map(z => z.id))
  const rate = (shift: 'all' | 'day' | 'night') => complianceRate(bucketsIn(ds.buckets, from, to, { shift }, 'all'), epp)
  const critical = findings.filter(f => f.severity === 'critical').length
  const all = rate('all')
  return {
    critical,
    nonCritical: findings.length - critical,
    complianceRate: all.rate,
    pending: findings.filter(f => f.review.status === 'pending').length,
    dayCompliance: rate('day').rate,
    nightCompliance: rate('night').rate,
    observations: all.observations,
  }
}

const OUTAGE_CAUSE_LABELS: Record<string, string> = { ...INCIDENT_COMPONENT_LABELS, maintenance: 'Mantención' }
const INCIDENT_STATUS_LABELS: Record<string, string> = { open: 'Abierto', assigned: 'Asignado', resolved: 'Resuelto' }
const WEEKDAYS_SHORT = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb']

export const fmtNumber = (n: number) => new Intl.NumberFormat('es-CL', { maximumFractionDigits: 1 }).format(n)
/** "93,1 %" with a no-break space, so a line never breaks before the sign. */
export const fmtPercent = (n: number | null) => (n === null ? 'Sin datos' : `${fmtNumber(n)}\u00A0%`)
const plural = (n: number, one: string, many: string) => `${fmtNumber(n)} ${n === 1 ? one : many}`

/** "P-01 a P-04" for consecutive ids, else a list. */
export function pointList(ids: readonly string[]): string {
  if (!ids.length) return 'ninguno'
  const nums = ids.map(id => Number(/^P-(\d+)$/.exec(id)?.[1] ?? Number.NaN))
  const consecutive = ids.length > 2 && nums.every((n, i) => Number.isFinite(n) && (i === 0 || n === nums[i - 1]! + 1))
  if (consecutive) return `${ids[0]} a ${ids.at(-1)}`
  return ids.length === 1 ? ids[0]! : `${ids.slice(0, -1).join(', ')} y ${ids.at(-1)}`
}

function bars(findings: readonly StoredFinding[], from: number, to: number): ReportContent['series'] {
  const byHour = to - from <= 26 * HOUR
  const out: ReportBar[] = []
  const next = (t: number) => (byHour ? t + HOUR : localDayStart(t + 36 * HOUR))
  for (let t = from; t < to && out.length < 62; t = next(t)) {
    const end = Math.min(next(t), to)
    const inBar = findings.filter((f) => {
      const at = Date.parse(f.capturedAt)
      return at >= t && at < end
    })
    const p = localParts(t)
    const label = byHour
      ? String(p.hour).padStart(2, '0')
      : to - from <= 8 * DAY ? `${WEEKDAYS_SHORT[new Date(Date.UTC(p.year, p.month - 1, p.day)).getUTCDay()]} ${p.day}` : String(p.day)
    if (byHour) {
      const n = inBar.length
      out.push({ from: t, label, day: shiftOf(t) === 'day' ? n : 0, night: shiftOf(t) === 'day' ? 0 : n })
    }
    else {
      const day = inBar.filter(f => f.shift === 'day').length
      out.push({ from: t, label, day, night: inBar.length - day })
    }
  }
  return { mode: byHour ? 'hour' : 'day', bars: out }
}

const overlaps = (start: string, end: string | null, from: number, to: number) => Date.parse(start) < to && (end === null || Date.parse(end) > from)

/** The content of a report. A report without a period (none today) has an empty model and no sections. */
export function reportContent(ds: TowerStore, report: Report): ReportContent {
  const env = envelope(ds)
  const activated = ds.points.filter(p => ds.isActivated(p.id))
  const period = report.periodFrom && report.periodTo ? { from: Date.parse(report.periodFrom), to: Date.parse(report.periodTo) } : null
  const from = period?.from ?? 0
  const to = period?.to ?? 0
  const findings = period ? periodFindings(ds, from, to) : []
  const stats = periodStats(ds, from, to, findings)
  const count = (list: readonly StoredFinding[], status: ReviewStatus) => list.filter(f => f.review.status === status).length
  const dayShift = findings.filter(f => f.shift === 'day').length

  const outagesAll = period ? ds.outages.filter(o => overlaps(o.start, o.end, from, to)).sort((a, b) => b.start.localeCompare(a.start)) : []
  const incidentsAll = period
    ? [...towerState().incidents, ...ds.incidents].filter(i => i.openedAt >= report.periodFrom! && i.openedAt < report.periodTo!).sort((a, b) => b.openedAt.localeCompare(a.openedAt))
    : []

  const pointIds = [...new Set([...activated.map(p => p.id), ...findings.map(f => f.pointId)])].sort()
  const byPoint: ReportPointRow[] = pointIds.map((id) => {
    const point = ds.points.find(p => p.id === id)
    const own = findings.filter(f => f.pointId === id)
    const critical = own.filter(f => f.severity === 'critical').length
    const outagesOwn = outagesAll.filter(o => o.pointId === id)
    return {
      pointId: id,
      name: point?.name ?? null,
      critical,
      nonCritical: own.length - critical,
      confirmed: count(own, 'confirmed'),
      dismissed: count(own, 'dismissed'),
      escalated: count(own, 'escalated'),
      pending: count(own, 'pending'),
      availability: point && period ? availabilityOf(ds, [point], from, Math.min(to, ds.now)) : null,
      cameras: ds.inventory.get(id)?.data.cameras.length ?? null,
      outages: outagesOwn.filter(o => o.cause !== 'maintenance').length,
      maintenance: outagesOwn.filter(o => o.cause === 'maintenance').length,
      incidents: incidentsAll.filter(i => i.pointId === id).length,
    }
  })

  const typeCounts = new Map<string, number>()
  for (const f of findings) {
    const label = ds.eventTypes.get(f.typeId)?.label ?? EVENT_TYPE_LABELS[f.typeId] ?? f.typeId
    typeCounts.set(label, (typeCounts.get(label) ?? 0) + 1)
  }
  const sorted = [...findings].sort((a, b) => b.capturedAt.localeCompare(a.capturedAt))

  const content: ReportContent = {
    report,
    simulated: env.simulated,
    development: !isProduction(),
    dataAsOf: env.dataAsOf,
    period,
    activatedPointIds: activated.map(p => p.id),
    notActivatedPointIds: ds.points.filter(p => !ds.isActivated(p.id)).map(p => p.id).sort(),
    totals: {
      critical: stats.critical,
      nonCritical: stats.nonCritical,
      total: findings.length,
      confirmed: count(findings, 'confirmed'),
      dismissed: count(findings, 'dismissed'),
      escalated: count(findings, 'escalated'),
      pending: stats.pending,
      dayShift,
      nightShift: findings.length - dayShift,
    },
    compliance: { all: stats.complianceRate, day: stats.dayCompliance, night: stats.nightCompliance, observations: stats.observations },
    availability: period && activated.length ? availabilityOf(ds, activated, from, Math.min(to, ds.now)) : null,
    series: period ? bars(findings, from, to) : { mode: 'hour', bars: [] },
    byType: [...typeCounts].map(([label, n]) => ({ label, count: n })).sort((a, b) => b.count - a.count || a.label.localeCompare(b.label)),
    byPoint,
    findings: sorted.slice(0, REPORT_MAX_FINDINGS).map(f => ({
      code: f.code,
      capturedAt: f.capturedAt,
      pointId: f.pointId,
      zoneName: ds.zonesById.get(f.zoneId)?.name ?? f.zoneId,
      typeLabel: ds.eventTypes.get(f.typeId)?.label ?? EVENT_TYPE_LABELS[f.typeId] ?? f.typeId,
      severity: f.severity,
      review: f.review.status,
      shift: f.shift,
    })),
    findingsTotal: findings.length,
    outages: outagesAll.slice(0, REPORT_MAX_EVENTS).map((o) => {
      const end = o.end ? Date.parse(o.end) : Math.min(to, ds.now)
      return {
        pointId: o.pointId,
        start: o.start,
        end: o.end,
        minutes: Math.max(0, Math.round((Math.min(end, to) - Math.max(Date.parse(o.start), from)) / 60_000)),
        causeLabel: OUTAGE_CAUSE_LABELS[o.cause] ?? o.cause,
        maintenance: o.cause === 'maintenance',
      }
    }),
    outagesTotal: outagesAll.length,
    incidents: incidentsAll.slice(0, REPORT_MAX_EVENTS).map(i => ({
      pointId: i.pointId,
      componentLabel: INCIDENT_COMPONENT_LABELS[i.component] ?? i.component,
      openedAt: i.openedAt,
      statusLabel: INCIDENT_STATUS_LABELS[i.status] ?? i.status,
    })),
    incidentsTotal: incidentsAll.length,
    sections: [],
  }
  content.sections = period ? REPORT_SECTIONS[report.type].map(id => ({ id, title: sectionTitle(id, content), text: sectionText(id, content) })) : []
  return content
}

export function sectionTitle(id: ReportSectionId, c: ReportContent): string {
  switch (id) {
    case 'by_time': return c.series.mode === 'hour' ? 'Hallazgos por hora' : 'Hallazgos por día'
    case 'by_point': return 'Hallazgos por punto'
    case 'by_type': return 'Hallazgos por tipo'
    case 'critical': return 'Hallazgos críticos más recientes'
    case 'compliance': return 'Tendencia de cumplimiento EPP'
    case 'points': return 'Estado de puntos y cámaras'
    case 'pending': return 'Pendientes'
    case 'availability': return 'Disponibilidad por punto'
    case 'outages': return 'Caídas del período'
    case 'incidents': return 'Incidentes del período'
  }
}

/** Text of a pending section: the same sentence in the preview and in the PDF. */
export function pendingText(c: ReportContent): string {
  const n = c.totals.pending
  if (!n) return 'Todos los hallazgos del período tienen una decisión.'
  const parts = c.byPoint.filter(p => p.pending).map(p => `${fmtNumber(p.pending)} en ${p.pointId}`)
  const where = parts.length > 1 ? `${parts.slice(0, -1).join(', ')} y ${parts.at(-1)}` : parts[0]
  return `${plural(n, 'hallazgo del período sigue', 'hallazgos del período siguen')} sin decisión: ${where}. Una persona debe revisarlos en la pantalla Alertas.`
}

export function notActivatedText(c: ReportContent): string {
  const n = c.notActivatedPointIds.length
  if (!n) return 'Todos los puntos están activados.'
  return `${plural(n, 'punto no está activado', 'puntos no están activados')} (${pointList(c.notActivatedPointIds)}). No entran en este reporte.`
}

export function criticalNote(c: ReportContent): string {
  const shown = Math.min(REPORT_RECENT_CRITICAL, c.totals.critical)
  return `La tabla muestra ${fmtNumber(shown)} de ${plural(c.totals.critical, 'hallazgo crítico', 'hallazgos críticos')}. El archivo XLSX del mismo reporte tiene la lista completa.`
}

export const COMPLIANCE_DEFINITION = 'Cumplimiento EPP: observaciones con casco y chaleco, dividido por el total de observaciones en las zonas con control de EPP.'

function sectionText(id: ReportSectionId, c: ReportContent): string {
  switch (id) {
    case 'by_time':
      return `Turno día (08:00 a 20:00): ${plural(c.totals.dayShift, 'hallazgo', 'hallazgos')} · turno noche: ${plural(c.totals.nightShift, 'hallazgo', 'hallazgos')}.`
    case 'by_point':
      return c.byPoint.map(p => `${p.pointId}: ${fmtNumber(p.critical)} críticos, ${fmtNumber(p.nonCritical)} no críticos`).join(' · ') || 'Sin puntos activados.'
    case 'by_type':
      return c.byType.map(t => `${t.label} ${fmtNumber(t.count)}`).join(' · ') || 'Sin hallazgos en el período.'
    case 'critical':
      return c.totals.critical ? `${plural(c.totals.critical, 'hallazgo crítico', 'hallazgos críticos')} con evidencia anonimizada y decisión humana. ${criticalNote(c)}` : 'Sin hallazgos críticos en el período.'
    case 'compliance':
      return `Turno día ${fmtPercent(c.compliance.day)} · turno noche ${fmtPercent(c.compliance.night)} · total ${fmtPercent(c.compliance.all)}.`
    case 'points': {
      const availability = c.byPoint.filter(p => c.activatedPointIds.includes(p.pointId)).map(p => `${p.pointId} ${fmtPercent(p.availability)}`).join(' · ') || 'sin puntos activados'
      const incidents = c.byPoint.reduce((sum, p) => sum + p.incidents, 0)
      return `Disponibilidad: ${availability}. Incidentes abiertos en el período: ${fmtNumber(incidents)}. ${notActivatedText(c)}`
    }
    case 'pending':
      return pendingText(c)
    case 'availability':
      return `Disponibilidad de la flota: ${fmtPercent(c.availability)}. ${c.byPoint.filter(p => c.activatedPointIds.includes(p.pointId)).map(p => `${p.pointId} ${fmtPercent(p.availability)}`).join(' · ')}`.trim()
    case 'outages': {
      const down = c.byPoint.reduce((sum, p) => sum + p.outages, 0)
      const maintenance = c.byPoint.reduce((sum, p) => sum + p.maintenance, 0)
      return `${plural(down, 'caída', 'caídas')} y ${plural(maintenance, 'mantención', 'mantenciones')} en el período.`
    }
    case 'incidents':
      return c.incidentsTotal ? `${plural(c.incidentsTotal, 'incidente abierto', 'incidentes abiertos')} en el período.` : 'Sin incidentes abiertos en el período.'
  }
}

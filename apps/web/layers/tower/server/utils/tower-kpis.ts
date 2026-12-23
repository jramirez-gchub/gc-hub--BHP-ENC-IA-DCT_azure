// P7 · Desempeño del servicio, computed from the store for one month (ADR 0020, 02_indicadores.md).
// Computed: KPI-04, KPI-05, KPI-07, KPI-11, KPI-12 (operational precision), KPI-15, KPI-17 and the latency histogram.
// An indicator without a source in the simulated world has status `no_data`, value null and a Spanish reason that
// says where the real value will come from. No number is invented (decision of the user, 2026-11-13).
import type { KpiStatus } from '../../shared/tower'
import { localDayStart, median, pct, statusAgainst } from '../../shared/tower-compute'
import type { BusinessKpi, KpisBase, KpisResponse, LatencyBucket, PerformanceKpi } from '../../shared/tower-kpis'
import { KPI_FORMULAS } from '../../shared/tower-kpis'
import type { TowerStore } from '../store/store'
import { currentFinding, envelope } from './tower-data'
import { availabilityOf, historyStart, monthStartOf } from './tower-points'
import { allReports } from './tower-reports'
import { allIncidents } from './tower-views'

const MONTH_RE = /^(\d{4})-(\d{2})$/
const two = (n: number) => String(n).padStart(2, '0')

/** Local start of a month "YYYY-MM" and of the next month, in UTC ms. */
export function monthRange(month: string): { from: number, to: number } {
  const [, y, m] = MONTH_RE.exec(month)!.map(Number) as [number, number, number]
  const start = (yy: number, mm: number) => localDayStart(Date.UTC(yy, mm - 1, 1, 12))
  return { from: start(y, m), to: m === 12 ? start(y + 1, 1) : start(y, m + 1) }
}

/** "YYYY-MM" of the local month that contains `ms`. */
export function monthOf(ms: number): string {
  const d = new Date(monthStartOf(ms) + 12 * 3_600_000)
  return `${d.getUTCFullYear()}-${two(d.getUTCMonth() + 1)}`
}

/** Months with data, newest first: from the start of the history to the month of now. */
export function monthsWithData(ds: TowerStore): string[] {
  const months: string[] = []
  let cursor = monthStartOf(ds.now)
  const first = monthStartOf(historyStart(ds))
  while (cursor >= first && months.length < 24) {
    months.push(monthOf(cursor))
    cursor = monthStartOf(cursor - 86_400_000)
  }
  return months
}

const noData = (reason: string) => ({ value: null, status: 'no_data' as KpiStatus, noDataReason: reason })

const NO_SOURCE = {
  platform: 'Sin fuente: la disponibilidad de la plataforma vendrá del monitoreo de la nube en producción (ARQ-11).',
  campaign: 'Sin fuente: la medida oficial es la campaña de validación con muestra etiquetada por BHP (TBD-17). No hay campañas registradas.',
  dashboards: 'Sin fuente: la disponibilidad de los dashboards y la edad del dato vendrán del monitoreo de la plataforma (VIS-07).',
  deliverables: 'Sin fuente: vendrá del registro de entregables aceptados por BHP (ACE-01).',
  milestones: 'Sin fuente: vendrá del plan de hitos de la fase (SAT, UAT, FWP, Exit Plan).',
  privacy: 'Sin fuente: vendrá de la auditoría de los controles de privacidad (PRI-05, ACE-06).',
  recovery: 'Sin fuente: vendrá de los registros de recuperación ante desastres (ARQ-20).',
} as const

const HISTOGRAM: [number, number | null][] = [[0, 30], [30, 60], [60, 90], [90, 120], [120, 180], [180, null]]
const THRESHOLD_SECONDS = 120

function percentile(values: readonly number[], p: number): number | null {
  if (!values.length) return null
  const s = [...values].sort((a, b) => a - b)
  return s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)] ?? null
}

interface MonthValues {
  kpi11: number | null
  byPoint: { pointId: string, value: number, target: number }[]
  kpi12: { value: number | null, decided: number }
  kpi15: { value: number | null, events: number, latencies: number[] }
  kpi17: { value: number | null, generated: number }
}

function valuesOf(ds: TowerStore, from: number, to: number): MonthValues {
  const findings = ds.findings.map(currentFinding).filter((f) => {
    const at = Date.parse(f.capturedAt)
    return f.publishedAt !== null && at >= from && at < to
  })
  const activated = ds.points.filter(p => ds.isActivated(p.id) && p.activatedAt && Date.parse(p.activatedAt) < to)
  const byPoint = activated
    .map(p => ({ pointId: p.id, value: availabilityOf(ds, [p], from, to), target: 95 }))
    .filter((p): p is { pointId: string, value: number, target: number } => p.value !== null)
  // KPI-12 (operational signal, IND-12): confirmed and escalated are correct alerts; dismissed are not.
  const decided = findings.filter(f => f.review.status !== 'pending')
  const correct = decided.filter(f => f.review.status === 'confirmed' || f.review.status === 'escalated')
  const critical = findings.filter(f => f.severity === 'critical' && f.latencySeconds !== null)
  const latencies = critical.map(f => f.latencySeconds as number)
  return {
    kpi11: availabilityOf(ds, activated, from, to),
    byPoint,
    kpi12: { value: pct(correct.length, decided.length), decided: decided.length },
    kpi15: { value: pct(latencies.filter(s => s <= THRESHOLD_SECONDS).length, latencies.length), events: latencies.length, latencies },
    kpi17: { value: pct(findings.filter(f => f.evidence.complete).length, findings.length), generated: findings.length },
  }
}

/** Operating points / activated points at time `at` (KPI-04): a point in an outage (not maintenance) is not operating. */
function coverageAt(ds: TowerStore, at: number): { value: number | null, down: string[] } {
  const activated = ds.points.filter(p => ds.isActivated(p.id) && p.activatedAt && Date.parse(p.activatedAt) <= at)
  const down = activated.filter(p => ds.outages.some(o => o.pointId === p.id && o.cause !== 'maintenance' && Date.parse(o.start) <= at && (o.end === null || Date.parse(o.end) > at))).map(p => p.id)
  return { value: pct(activated.length - down.length, activated.length), down }
}

export function kpis(ds: TowerStore, month: string): KpisResponse {
  const range = monthRange(month)
  const now = ds.now
  const open = range.to > now
  const to = Math.min(range.to, now)
  const months = monthsWithData(ds)
  const current = valuesOf(ds, range.from, to)
  // Trend of 6 months: the months with data, oldest first, up to this month.
  const trendMonths = months.filter(m => m <= month).slice(0, 6).reverse()
  const history = (pick: (v: MonthValues) => number | null) => trendMonths
    .map(m => (m === month ? pick(current) : pick(valuesOf(ds, monthRange(m).from, Math.min(monthRange(m).to, now)))))
    .filter((v): v is number => v !== null)

  const below = current.byPoint.filter(p => p.value < p.target)
  const latencies = current.kpi15.latencies
  const performance: PerformanceKpi[] = [
    { id: 'KPI-10', label: 'Disponibilidad de plataforma', unit: 'percent', target: 95, targetLabel: '≥ 95 %', ...noData(NO_SOURCE.platform) },
    {
      id: 'KPI-11',
      label: 'Disponibilidad de puntos (agregada)',
      unit: 'percent',
      target: 97,
      targetLabel: '≥ 97 %',
      ...(current.kpi11 === null ? noData('Sin puntos activados en el mes.') : { value: current.kpi11, status: statusAgainst(current.kpi11, 97, 95) }),
      byPoint: current.byPoint,
      history: history(v => v.kpi11),
      note: 'Calculada con los cortes del historial y los cortes que la plataforma deriva de la presencia del borde. Sin las mantenciones aprobadas.',
    },
    { id: 'KPI-11', key: 'KPI-11-points-below', label: 'Puntos bajo 95 %', value: below.length, unit: 'count', target: 0, targetLabel: '0', status: below.length ? 'critical' : 'ok', detail: below.map(p => p.pointId) },
    {
      id: 'KPI-12',
      label: 'Precisión de alertas (operativa)',
      unit: 'percent',
      target: 90,
      targetLabel: '≥ 90 % (piso)',
      ...(current.kpi12.value === null ? noData('Sin decisiones humanas en el mes.') : { value: current.kpi12.value, status: statusAgainst(current.kpi12.value, 90, 88) }),
      history: history(v => v.kpi12.value),
      note: `Señal temprana: confirmados y escalados / decididos (${current.kpi12.decided} decisiones). La medida oficial es la campaña.`,
    },
    { id: 'KPI-13', label: 'Detección de casco y chaleco', unit: 'percent', target: 85, targetLabel: '≥ 85 % ± 3 (piso)', ...noData(NO_SOURCE.campaign) },
    { id: 'KPI-14', label: 'Detección de EPP pequeño', value: null, unit: 'percent', target: null, targetLabel: 'Por definir (TBD-01)', status: 'tbd' },
    {
      id: 'KPI-15',
      label: 'Críticos publicados en ≤ 2 min',
      unit: 'percent',
      target: 95,
      targetLabel: '≥ 95 %',
      ...(current.kpi15.value === null ? noData('Sin hallazgos críticos en el mes.') : { value: current.kpi15.value, status: statusAgainst(current.kpi15.value, 95, 95) }),
      medianSeconds: median(latencies) ?? 0,
      p95Seconds: percentile(latencies, 95) ?? 0,
      events: current.kpi15.events,
      history: history(v => v.kpi15.value),
    },
    { id: 'KPI-16', label: 'Dashboards: disponibilidad y edad máxima del dato', unit: 'percent', target: 95, targetLabel: '≥ 95 % · 30 min', ...noData(NO_SOURCE.dashboards) },
    {
      id: 'KPI-17',
      label: 'Evidencia válida y trazable',
      unit: 'percent',
      target: 95,
      targetLabel: '≥ 95 %',
      ...(current.kpi17.value === null ? noData('Sin hallazgos en el mes.') : { value: current.kpi17.value, status: statusAgainst(current.kpi17.value, 95, 95) }),
      history: history(v => v.kpi17.value),
      note: `Hallazgos con evidencia completa según el borde / publicados (${current.kpi17.generated}).`,
    },
  ]

  const histogram: LatencyBucket[] = HISTOGRAM.map(([a, b]) => ({
    fromSeconds: a,
    toSeconds: b,
    label: b === null ? `> ${a}` : `${a}–${b}`,
    count: latencies.filter(s => s >= a && (b === null || s < b)).length,
    onTime: b !== null && b <= THRESHOLD_SECONDS,
  }))

  const coverage = coverageAt(ds, to)
  const committed = allReports(ds).filter(r => r.dueAt && !r.onDemand && Date.parse(r.dueAt) >= range.from && Date.parse(r.dueAt) < to)
  const onTime = committed.filter(r => r.delivery === 'on_time').length
  const kpi05 = pct(onTime, committed.length)
  const incidents = allIncidents(ds).filter(i => Date.parse(i.openedAt) >= range.from && Date.parse(i.openedAt) < to)
  const closed = incidents.filter(i => i.status === 'resolved' || Date.parse(i.sla.resolutionDueAt) < to)
  const inSla = closed.filter(i => i.resolvedAt !== null && Date.parse(i.resolvedAt) <= Date.parse(i.sla.resolutionDueAt))
  const kpi07 = pct(inSla.length, closed.length)
  const business: BusinessKpi[] = [
    { id: 'KPI-01', label: 'Entregables aceptados', unit: 'percent', targetLabel: '100 %', ...noData(NO_SOURCE.deliverables) },
    { id: 'KPI-02', label: 'Hitos de fase en fecha', unit: 'percent', targetLabel: '100 %', ...noData(NO_SOURCE.milestones) },
    { id: 'KPI-03', label: 'Controles de privacidad conformes', unit: 'percent', targetLabel: '100 %', ...noData(NO_SOURCE.privacy) },
    {
      id: 'KPI-04',
      label: 'Cobertura de puntos',
      unit: 'percent',
      targetLabel: '100 %',
      ...(coverage.value === null ? noData('Sin puntos activados.') : { value: coverage.value, status: coverage.value >= 100 ? 'ok' as const : 'critical' as const }),
      ...(coverage.down.length ? { note: `${coverage.down.join(', ')} sin enlace al ${open ? 'momento del cálculo' : 'cierre del mes'}.` } : {}),
    },
    {
      id: 'KPI-05',
      label: 'Reportes en plazo',
      unit: 'percent',
      targetLabel: '≥ 95 %',
      ...(kpi05 === null ? noData('Sin reportes comprometidos en el mes.') : { value: kpi05, status: statusAgainst(kpi05, 95, 90) }),
      note: 'Reportes que la plataforma genera según la programación de P8.',
    },
    { id: 'KPI-06', label: 'Recuperación (RTO · RPO)', unit: 'text', targetLabel: '48 h · 24 h', ...noData(NO_SOURCE.recovery) },
    {
      id: 'KPI-07',
      label: 'Incidentes en SLA',
      unit: 'percent',
      targetLabel: '≥ 95 %',
      tbdId: 'TBD-18',
      ...(kpi07 === null ? { value: null, valueText: 'sin incidentes', status: 'neutral' as const } : { value: kpi07, status: statusAgainst(kpi07, 95, 85) }),
      note: `${inSla.length} de ${closed.length} incidentes cerrados o vencidos en el SLA propuesto.`,
    },
  ]

  const base: KpisBase = {
    month,
    status: open ? 'open' : 'closed',
    closedAt: open ? null : new Date(range.to).toISOString(),
    source: 'Calculado por la plataforma con los datos del mundo simulado (historial y borde en vivo). BHP evalúa el desempeño (SoW §6.3).',
    performance,
    latency: {
      histogram,
      thresholdSeconds: THRESHOLD_SECONDS,
      medianSeconds: median(latencies) ?? 0,
      p95Seconds: percentile(latencies, 95) ?? 0,
      onTimePct: current.kpi15.value ?? 0,
      late: latencies.filter(s => s > THRESHOLD_SECONDS).length,
      total: latencies.length,
    },
    availability: { byPoint: current.byPoint, aggregated: { value: current.kpi11 ?? 0, target: 97 } },
    campaigns: [],
    campaignsNote: NO_SOURCE.campaign,
    business,
  }
  return {
    ...envelope(ds),
    ...base,
    months,
    period: { from: new Date(range.from).toISOString(), to: new Date(Math.max(range.from + 86_400_000, to)).toISOString() },
    formulas: KPI_FORMULAS,
  }
}


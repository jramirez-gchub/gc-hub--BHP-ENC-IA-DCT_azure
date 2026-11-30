// P7 · Desempeño del servicio: query schema, DTO types and KPI formulas (04_contrato_api.md §4.8).
// BHP evaluates the service. This screen shows each KPI against its target, with its source.
import { z } from 'zod'
import type { Envelope, KpiStatus, KpiTile } from './tower'

export const MONTH = /^\d{4}-(?:0[1-9]|1[0-2])$/
export const kpisQuerySchema = z.strictObject({ month: z.string().regex(MONTH).optional() })
export type KpisQuery = z.infer<typeof kpisQuerySchema>

export interface PerformanceKpi extends KpiTile {
  key?: string
  history?: number[]
  byPoint?: { pointId: string, value: number, target: number }[]
  detail?: string[]
  medianSeconds?: number
  p95Seconds?: number
  events?: number
  note?: string
  source?: string
  unit2?: string
  target2?: number
}
export interface BusinessKpi extends KpiTile { valueText?: string, note?: string }
export interface LatencyBucket { fromSeconds: number, toSeconds: number | null, label: string, count: number, onTime: boolean }
export interface Campaign { id: string, label: string, sample: number | null, labeledBy: string | null, precision: number | null, detection: number | null, status: 'planned' | 'running' | 'closed', closedAt?: string }

/** KPI of one month, computed by the server from the store (server/utils/tower-kpis.ts). */
export interface KpisBase {
  month: string
  status: 'open' | 'closed'
  closedAt: string | null
  source: string
  performance: PerformanceKpi[]
  latency: { histogram: LatencyBucket[], thresholdSeconds: number, medianSeconds: number, p95Seconds: number, onTimePct: number, late: number, total: number }
  availability: { byPoint: { pointId: string, value: number, target: number }[], aggregated: { value: number, target: number } }
  campaigns: Campaign[]
  /** Why the campaign list is empty: no source yet ("Sin datos"). */
  campaignsNote?: string
  business: BusinessKpi[]
}

export interface KpisResponse extends KpisBase, Envelope {
  /** Months with data, newest first. */
  months: string[]
  period: { from: string, to: string }
  formulas: Record<string, string>
}

/** Formula of each KPI (02_indicadores.md). Shown in the evidence panel and in the export. */
export const KPI_FORMULAS: Record<string, string> = {
  'KPI-01': 'Entregables aceptados / comprometidos × 100.',
  'KPI-02': 'Hitos cumplidos en fecha / planificados × 100 (SAT, UAT, FWP, Exit Plan).',
  'KPI-03': 'Controles conformes / requeridos × 100 (privacidad, anonimización, uso no disciplinario).',
  'KPI-04': 'Puntos operativos / comprometidos × 100.',
  'KPI-05': 'Reportes en plazo / comprometidos × 100.',
  'KPI-06': 'Tiempo real de recuperación contra RTO. Datos perdidos contra RPO.',
  'KPI-07': 'Incidentes resueltos en SLA / total × 100.',
  'KPI-10': 'Tiempo disponible / comprometido × 100, sin mantenciones planificadas.',
  'KPI-11': 'Horas operativas / comprometidas × 100, por punto y agregada. El tiempo comprometido empieza en la activación.',
  'KPI-12': 'Alertas correctas / emitidas × 100. La medida oficial es la campaña con muestra etiquetada.',
  'KPI-13': 'Incumplimientos detectados / reales × 100, en la campaña de validación.',
  'KPI-14': 'Por definir (TBD-01).',
  'KPI-15': 'Eventos críticos publicados en 0 a 2 min desde la captura / total × 100.',
  'KPI-16': 'Disponibilidad de los dashboards y edad máxima del dato.',
  'KPI-17': 'Evidencias completas y trazables / generadas × 100.',
}

/** Count of KPI by status. `tbd`, `neutral` and `no_data` do not count as met or failed. */
export function countByStatus(items: readonly { status?: KpiStatus }[]): Record<'ok' | 'warning' | 'critical' | 'tbd', number> {
  const counts = { ok: 0, warning: 0, critical: 0, tbd: 0 }
  for (const item of items) {
    if (item.status === 'ok' || item.status === 'warning' || item.status === 'critical' || item.status === 'tbd') counts[item.status]++
  }
  return counts
}

/**
 * Difference between the value and the target. Null without a numeric target.
 * `lowerIsBetter` is true for counts with target 0 (points below the target).
 */
export function kpiMargin(kpi: Pick<KpiTile, 'value' | 'target' | 'unit'>): { delta: number, lowerIsBetter: boolean } | null {
  if (kpi.value === null || kpi.target === null || kpi.target === undefined) return null
  return { delta: Math.round((kpi.value - kpi.target) * 10) / 10, lowerIsBetter: kpi.unit === 'count' }
}

/** Position 0..1 of `seconds` on a histogram axis with one equal slot per bucket. */
export function histogramPosition(buckets: readonly LatencyBucket[], seconds: number): number {
  const index = buckets.findIndex(b => seconds >= b.fromSeconds && (b.toSeconds === null || seconds < b.toSeconds))
  if (index < 0) return 1
  const b = buckets[index]!
  const inside = b.toSeconds === null ? 0.5 : (seconds - b.fromSeconds) / (b.toSeconds - b.fromSeconds)
  return (index + inside) / buckets.length
}

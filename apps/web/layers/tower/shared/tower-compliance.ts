// P6 · Analítica de cumplimiento EPP y conductas: query schema and DTO types (04_contrato_api.md §4.7).
// Every aggregate is by zone, shift, hour or condition. There is no person-level data (PR-1, PR-6).
import { z } from 'zod'
import type { Condition, Envelope, EventTypeId, KpiTile, Severity } from './tower'
import { checkCustomRange, commonFilterShape, CONDITIONS, csv, EVENT_TYPE_IDS } from './tower'

export const COMPLIANCE_PERIODS = ['today', '7d', '30d', 'custom'] as const
export type CompliancePeriod = (typeof COMPLIANCE_PERIODS)[number]

export const complianceQuerySchema = z
  .strictObject({
    ...commonFilterShape,
    period: z.enum(COMPLIANCE_PERIODS).optional(),
    typeIds: csv(z.enum(EVENT_TYPE_IDS), EVENT_TYPE_IDS.length).optional(),
    condition: z.enum(CONDITIONS).optional(),
  })
  .superRefine(checkCustomRange)
export type ComplianceQuery = z.infer<typeof complianceQuerySchema>

/** Reference line of the compliance charts. BHP defines the final target (02_indicadores.md). */
export const COMPLIANCE_REFERENCE = 95
/** Cells with fewer observations show a hatch and no percentage. */
export const MIN_OBSERVATIONS = 20
/** Upper limits of the heat map classes, in % of non-compliance. */
export const HEAT_BINS = [2, 4, 6, 9, 12] as const
/** A dismissal rate above this value marks the condition for a model or rule review. */
export const DISMISSAL_REVIEW_PCT = 15

export interface HeatHour { hour: number, observations: number, nonComplianceRate: number | null, lowSample: boolean }
export interface HeatRow { pointId: string, zoneId: string, label: string, hours: HeatHour[] }

export interface ComplianceResponse extends Envelope {
  filters: Record<string, unknown>
  period: { from: string, to: string, label: string }
  kpis: KpiTile[]
  heatmap: { metric: 'nonComplianceRate', unit: 'percent', bins: number[], minObservations: number, rows: HeatRow[] }
  daily: { date: string, dayRate: number | null, nightRate: number | null, observations: number }[]
  reference: { compliance: number, label: string }
  byType: { typeId: EventTypeId, label: string, severity: Severity, count: number }[]
  byCondition: { condition: Condition, label: string, findings: number, dismissedRate: number | null }[]
  byZone: { zoneId: string, zoneName: string, pointId: string, complianceRate: number | null, trend: (number | null)[], observations: number, nonCompliance: number, restrictedEntriesAtPoint: number }[]
  privacy: { aggregation: 'zone_shift_hour', personLevelData: false }
}

/** Heat map class 0..bins.length for a non-compliance rate. */
export function heatBin(rate: number, bins: readonly number[] = HEAT_BINS): number {
  return bins.filter(limit => rate >= limit).length
}

// P8 · Reportes: enums, labels, schemas and DTO types (04_contrato_api.md §4.9).
import { z } from 'zod'
import type { Envelope, Page } from './tower'
import { MAX_PAGE_SIZE } from './tower'

export const REPORT_TYPES = ['daily', 'weekly', 'monthly', 'hss_events', 'availability', 'timelapse'] as const
export const DELIVERIES = ['on_time', 'late', 'pending', 'tbd'] as const
export const REPORT_FORMATS = ['pdf', 'xlsx', 'mp4'] as const
/** Recipients are profiles, never person names (PR-1). Closed list, checked by the server. */
export const RECIPIENT_ROLES = ['role:hss_bhp', 'role:control_tower', 'role:epcm', 'role:project_controls', 'role:contracts'] as const

export type ReportType = (typeof REPORT_TYPES)[number]
export type Delivery = (typeof DELIVERIES)[number]
export type ReportFormat = (typeof REPORT_FORMATS)[number]
export type RecipientRole = (typeof RECIPIENT_ROLES)[number]

export const REPORT_TYPE_LABELS: Record<ReportType, string> = {
  daily: 'Diario',
  weekly: 'Semanal',
  monthly: 'Mensual',
  hss_events: 'Eventos HSS',
  availability: 'Disponibilidad',
  timelapse: 'Time-lapse',
}
export const REPORT_TYPE_HELP: Record<ReportType, string> = {
  daily: 'Alertas y eventos del día, críticos y no críticos.',
  weekly: 'Tendencias y KPI de la semana.',
  monthly: 'Tendencias y KPI del mes.',
  hss_events: 'Eventos HSS con evidencia visual anonimizada.',
  availability: 'Estado de cámaras, caídas, accesos e incidentes.',
  timelapse: 'Video por paquete de construcción.',
}
export const DELIVERY_LABELS: Record<Delivery, string> = { on_time: 'A tiempo', late: 'Atrasado', pending: 'Pendiente', tbd: 'Por definir' }
export const RECIPIENT_LABELS: Record<RecipientRole, string> = {
  'role:hss_bhp': 'HSS BHP',
  'role:control_tower': 'Torre de Control',
  'role:epcm': 'Supervisión EPCM',
  'role:project_controls': 'Project Controls',
  'role:contracts': 'Contratos',
}

export const REPORT_ID = /^RPT-[A-Z0-9-]{1,40}$/
/** "HH:MM", or a day and "HH:MM": "lunes 08:00" (weekly), "día 3 09:00" (monthly). */
export const SCHEDULE_TIME = /^(?:(?:lunes|martes|miércoles|jueves|viernes|sábado|domingo|día (?:[1-9]|[12]\d|3[01])) )?(?:[01]\d|2[0-3]):[0-5]\d$/

export const reportsQuerySchema = z.strictObject({
  type: z.enum(REPORT_TYPES).optional(),
  delivery: z.enum(DELIVERIES).optional(),
  page: z.coerce.number().int().min(1).max(1000).default(1),
  pageSize: z.coerce.number().int().min(1).max(MAX_PAGE_SIZE).default(50),
})
export type ReportsQuery = z.infer<typeof reportsQuerySchema>
export const reportIdParamsSchema = z.strictObject({ id: z.string().regex(REPORT_ID) })
export const reportDownloadQuerySchema = z.strictObject({ format: z.enum(REPORT_FORMATS) })

const HOUR_MINUTE = '(?:[01]\\d|2[0-3]):[0-5]\\d'
/**
 * Time of the schedule by report type: "HH:MM" (daily), "<día de la semana> HH:MM" (weekly), "día N HH:MM" (monthly).
 * A type without its own schedule (HSS events, availability, time-lapse) takes "HH:MM"; the handler refuses it later.
 */
export const SCHEDULE_TIME_BY_TYPE: Record<ReportType, RegExp> = {
  daily: new RegExp(`^${HOUR_MINUTE}$`),
  weekly: new RegExp(`^(?:lunes|martes|miércoles|jueves|viernes|sábado|domingo) ${HOUR_MINUTE}$`),
  monthly: new RegExp(`^día (?:[1-9]|[12]\\d|3[01]) ${HOUR_MINUTE}$`),
  hss_events: new RegExp(`^${HOUR_MINUTE}$`),
  availability: new RegExp(`^${HOUR_MINUTE}$`),
  timelapse: new RegExp(`^${HOUR_MINUTE}$`),
}

export const scheduleUpdateSchema = z.strictObject({
  type: z.enum(REPORT_TYPES),
  time: z.string().trim().max(20).regex(SCHEDULE_TIME),
  language: z.enum(['es', 'en']),
  recipients: z.array(z.enum(RECIPIENT_ROLES)).min(1).max(RECIPIENT_ROLES.length).refine(list => new Set(list).size === list.length, 'Duplicate recipient'),
  publishToSharePoint: z.boolean(),
  active: z.boolean(),
}).refine(s => SCHEDULE_TIME_BY_TYPE[s.type].test(s.time), { path: ['time'], message: 'Time format does not match the report type' })
export type ScheduleUpdate = z.infer<typeof scheduleUpdateSchema>
export const reportGenerateSchema = z.strictObject({ type: z.enum(REPORT_TYPES) })

export interface Report {
  id: string
  type: ReportType
  label: string
  periodFrom: string | null
  periodTo: string | null
  generatedAt: string | null
  dueAt: string | null
  delivery: Delivery
  languages: ('es' | 'en')[]
  formats: ReportFormat[]
  summary?: { critical: number, nonCritical: number, complianceRate: number }
  sharepoint?: boolean
  tbdId?: string
  /** Generated with "Generar ahora". It has no deadline and does not count in KPI-05. */
  onDemand?: boolean
  requestedAt?: string
}
export interface ReportsResponse extends Page<Report> {
  kpi: { id: 'KPI-05', value: number | null, target: number, onTime: number, committed: number }
  countsByType: Record<ReportType, number>
  /** False if the user scope does not have every point: the reports are global documents. */
  fullAccess: boolean
}
/** `generatedAt` is the time of the report, not of the response. It is null while the report is pending. */
export interface ReportDetail extends Report {
  dataAsOf: string
  simulated: boolean
  sections: { id: string, title: string, text: string }[]
  downloads: { format: ReportFormat, url: string }[]
}
export interface ReportSchedule {
  type: ReportType
  time: string | null
  timeZone: string
  language: 'es' | 'en'
  recipients: string[]
  publishToSharePoint: boolean
  active: boolean
  tbdId?: string
}
export interface SchedulesResponse extends Envelope { items: ReportSchedule[] }

/** Default schedules (P8-4). Users change them in P8; the change is user state. */
export const DEFAULT_REPORT_SCHEDULES: readonly ReportSchedule[] = [
  { type: 'daily', time: '06:00', timeZone: 'America/Santiago', language: 'es', recipients: ['role:hss_bhp', 'role:control_tower', 'role:epcm'], publishToSharePoint: true, active: true },
  { type: 'weekly', time: 'lunes 08:00', timeZone: 'America/Santiago', language: 'es', recipients: ['role:hss_bhp', 'role:project_controls'], publishToSharePoint: true, active: true },
  { type: 'monthly', time: 'día 3 09:00', timeZone: 'America/Santiago', language: 'es', recipients: ['role:hss_bhp', 'role:project_controls', 'role:contracts'], publishToSharePoint: true, active: true },
  { type: 'timelapse', time: null, timeZone: 'America/Santiago', language: 'es', recipients: [], publishToSharePoint: false, active: false, tbdId: 'TBD-14' },
]

/** Minutes of delay of a late report. Null if the report was on time or has no deadline. */
export function delayMinutes(report: Pick<Report, 'generatedAt' | 'dueAt'>, nowMs: number): number | null {
  if (!report.dueAt) return null
  const due = Date.parse(report.dueAt)
  const end = report.generatedAt ? Date.parse(report.generatedAt) : nowMs
  return end > due ? Math.round((end - due) / 60_000) : null
}

/** Splits a schedule time into its day part ("lunes", "día 3" or "") and "HH:MM". */
export function splitScheduleTime(time: string | null): { day: string, hour: string } {
  const match = /^(.*?)\s*(\d{2}:\d{2})$/.exec(time ?? '')
  return match ? { day: match[1] ?? '', hour: match[2] ?? '' } : { day: '', hour: '' }
}

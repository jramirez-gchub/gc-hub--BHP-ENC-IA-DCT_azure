/**
 * Statistical model of the history (ported from the example-data script of the control tower, removed in Fase 10.6). Every rate and factor of the
 * month lives here or in the point profile of `faena/faena.json`. Documented in `docs/simulador/08_faena_e_historial.md`.
 */
import type { Condition, EventTypeId, Severity } from '@gchub/edge-contract'

/** Mean observations per hour of a PPE zone with traffic 1 and full activity (people seen in the zone). */
export const BASE_OBSERVATIONS_PER_HOUR = 18
/** Share of PPE non-compliance that is a missing helmet (the rest is a missing vest). */
export const HELMET_SHARE = 0.55
/** Extra non-compliance in the shift change hours (07, 08, 19 and 20 h local time). */
export const SHIFT_CHANGE_EXTRA = 0.055
export const SHIFT_CHANGE_HOURS: readonly number[] = [7, 8, 19, 20]
export const NIGHT_EXTRA = 0.03
export const DUST_EXTRA = 0.01
export const NON_COMPLIANCE_NOISE = 0.008
export const NON_COMPLIANCE_RANGE = { min: 0.005, max: 0.4 } as const
/** Day shift: 08 to 20 h local time. */
export const DAY_SHIFT = { start: 8, end: 20 } as const

/** Activity factor by local hour (people and machines at work). */
export function activityAt(hour: number): number {
  if (hour >= DAY_SHIFT.start && hour < DAY_SHIFT.end) return hour === 13 ? 0.6 : 1
  return hour >= 20 && hour < 23 ? 0.55 : 0.3
}
/** Sunday has less activity. */
export const SUNDAY_FACTOR = 0.7

/** Hourly rate of the event types that do not come from the PPE observations, per zone, at activity 1. */
export const HOURLY_RATE: Readonly<Record<Exclude<EventTypeId, 'no_helmet' | 'no_vest'>, number>> = {
  phone_use: 0.1,
  restricted_zone_entry: 0.07,
  person_vehicle_proximity: 0.035,
  phone_in_prohibited_zone: 0.012,
}
/** Restricted entry rate in an exclusion zone (people avoid the equipment radius more). */
export const EXCLUSION_ENTRY_RATE = 0.05

export const SEVERITY: Readonly<Record<EventTypeId, Severity>> = {
  no_helmet: 'critical',
  no_vest: 'critical',
  restricted_zone_entry: 'critical',
  person_vehicle_proximity: 'critical',
  phone_in_prohibited_zone: 'critical',
  phone_use: 'non_critical',
}
/** Minimum confidence of the rule of each type (the event-rules catalog of the app). */
export const MIN_CONFIDENCE: Readonly<Record<EventTypeId, number>> = {
  no_helmet: 0.8,
  no_vest: 0.8,
  restricted_zone_entry: 0.7,
  person_vehicle_proximity: 0.7,
  phone_in_prohibited_zone: 0.75,
  phone_use: 0.75,
}
/** Share of true positives by image condition. A false positive is dismissed by the reviewer. */
export const TRUE_POSITIVE_RATE: Readonly<Record<Condition, number>> = { normal: 0.95, backlight: 0.9, dust: 0.83, night: 0.87 }
/** Types that a reviewer may escalate to the site supervisor. */
export const ESCALABLE: readonly EventTypeId[] = ['restricted_zone_entry', 'person_vehicle_proximity', 'phone_in_prohibited_zone']
export const ESCALATION_SHARE = 0.35
export const PRESERVE_SHARE = 0.3

/** Hours of the night condition (local time). */
export const isNight = (hour: number): boolean => hour >= 20 || hour < 7
export const BACKLIGHT_FROM_HOUR = 18
export const BACKLIGHT_CHANCE = 0.55
/** Chance of a dusty hour: afternoon wind (13 to 18 h) and the rest of the day, times the dust factor of the point. */
export const DUST_CHANCE = { afternoon: 0.35, other: 0.08, max: 0.8 } as const

/** Latency from detection to publication: log-normal, median 41 s, minimum 9 s. On time: 120 s or less. */
export const LATENCY = { medianSec: 41, sigma: 0.55, minSec: 9 } as const
export const ON_TIME_SEC = 120
/** Review delay after publication: log-normal, median 9 min. */
export const REVIEW_DELAY = { medianMin: 9, sigma: 0.8 } as const
/** Findings published less than 25 to 70 min before "now" stay pending. */
export const PENDING_WINDOW_MIN = { min: 25, max: 70 } as const
/** Duration of the situation of a finding (from capture to close): log-normal, median 15 s. */
export const SITUATION = { medianSec: 15, sigma: 0.7, maxSec: 600 } as const
export const GROUP_OF_TWO = 0.06
export const GROUP_OF_THREE = 0.01
export const EVIDENCE_INCOMPLETE = { queued: 0.35, other: 0.008 } as const
export const FRAME = { width: 1280, height: 720 } as const

/** Telemetry: 24 h at 5 min, battery bank of 5280 Wh, mean load 149 W, nominal solar peak 1150 W. */
export const TELEMETRY = { hours: 24, stepMin: 5, batteryWh: 5280, loadW: 149, solarPeakW: 1150, minBatteryPct: 3, fps: 15 } as const
/** Health and camera incidents cover the last 7 days. */
export const HEALTH_DAYS = 7
/** Outages are placed after the activation and before the last 26 h (the last day keeps the scripted picture). */
export const OUTAGE_DURATION_MIN = { link: [20, 50], energy: [120, 300], edge: [25, 50], maintenance: [90, 90] } as const
export const OUTAGE_NOTES = {
  link: ['Corte del enlace satelital.', 'Corte del enlace satelital por polvo en antena.', 'Corte del enlace satelital. Failover a 5G sin cobertura.'],
  energy: ['Batería bajo el umbral de corte. Paneles con polvo.', 'Falla del controlador MPPT. Reemplazo en sitio.'],
  edge: ['Reinicio del cómputo de borde por actualización.', 'Reinicio del cómputo de borde por temperatura alta.'],
  maintenance: ['Mantención preventiva: inspección y calibración de cámaras.'],
} as const

/** Incident text by outage cause. */
export const INCIDENT_TEXT = {
  link: { title: 'Corte del enlace satelital', rootCause: 'Interrupción del proveedor satelital.', correctiveAction: 'Sin acción. Monitoreo del proveedor.' },
  energy: { title: 'Corte de energía del punto', rootCause: 'Batería bajo el umbral de corte.', correctiveAction: 'Limpieza de paneles y revisión del controlador.' },
  edge: { title: 'Reinicio del cómputo de borde', rootCause: 'Reinicio del cómputo de borde fuera de ventana.', correctiveAction: 'Actualizaciones solo en ventana de mantención.' },
  camera: { title: 'Pérdida de video de cámara', rootCause: 'Conector de la cámara suelto.', correctiveAction: 'Reapriete del conector y prueba de video.' },
} as const
/** SLA of the incidents: a proposal (TBD-18). */
export const INCIDENT_SLA = { responseMinutes: 60, resolutionMinutes: 480, proposal: true, tbdId: 'TBD-18' } as const

/** Upcoming maintenance windows, one per operating point in order (days after "now", local start hour, hours). */
export const UPCOMING_MAINTENANCE = [
  { kind: 'model_update', title: 'Actualización del modelo a epp-v1.4', inDays: 7, hour: 3, hours: 1, impact: 'Analítica detenida 1 h.' },
  { kind: 'preventive', title: 'Limpieza de lentes, antena y paneles', inDays: 5, hour: 9, hours: 2, impact: 'Cámaras PAN-1, PAN-2 y PTZ-1 a PTZ-3 sin analítica durante 2 h.' },
  { kind: 'preventive', title: 'Limpieza de paneles solares', inDays: 1, hour: 8, hours: 1, impact: 'Sin impacto en la captura.' },
  { kind: 'preventive', title: 'Revisión de la antena satelital', inDays: 3, hour: 10, hours: 1, impact: 'Enlace intermitente durante 1 h.' },
] as const

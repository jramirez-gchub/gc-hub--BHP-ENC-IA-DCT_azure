// Display helpers. The API sends UTC; the UI shows America/Santiago (FD-5) and Spanish number format.
import type { KpiStatus, KpiTile } from '../../shared/tower'
import { TIME_ZONE } from '../../shared/tower'

const time = new Intl.DateTimeFormat('es-CL', { timeZone: TIME_ZONE, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
const timeSeconds = new Intl.DateTimeFormat('es-CL', { timeZone: TIME_ZONE, hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })
const dateTime = new Intl.DateTimeFormat('es-CL', { timeZone: TIME_ZONE, day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
const number1 = new Intl.NumberFormat('es-CL', { maximumFractionDigits: 1, minimumFractionDigits: 1 })
const integer = new Intl.NumberFormat('es-CL', { maximumFractionDigits: 0 })

export const fmtTime = (iso: string | null | undefined) => (iso ? time.format(new Date(iso)) : '—')
export const fmtTimeSeconds = (iso: string | null | undefined) => (iso ? timeSeconds.format(new Date(iso)) : '—')
export const fmtDateTime = (iso: string | null | undefined) => (iso ? dateTime.format(new Date(iso)) : '—')
export const fmtPct = (value: number | null | undefined) => (value === null || value === undefined ? '—' : `${number1.format(value)} %`)
export const fmtInt = (value: number | null | undefined) => (value === null || value === undefined ? '—' : integer.format(value))

export function fmtLatency(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined) return '—'
  if (seconds < 120) return `${seconds} s`
  const minutes = Math.floor(seconds / 60)
  return `${minutes} min ${seconds % 60} s`
}

export function fmtKpiValue(tile: Pick<KpiTile, 'value' | 'unit'>): string {
  if (tile.value === null) return '—'
  switch (tile.unit) {
    case 'percent':
      return number1.format(tile.value)
    case 'seconds':
      return `${integer.format(tile.value)} s`
    case 'minutes':
      return `${integer.format(tile.value)} min`
    default:
      return integer.format(tile.value)
  }
}

/** Tailwind classes per state. They use the theme tokens of main.css, never fixed colors. */
export const STATUS_TEXT: Record<KpiStatus, string> = {
  ok: 'text-status-ok',
  warning: 'text-status-warning',
  critical: 'text-status-critical',
  tbd: 'text-status-warning',
  neutral: 'text-muted-foreground',
  no_data: 'text-muted-foreground',
}

export const STATUS_BORDER: Record<KpiStatus, string> = {
  ok: 'border-l-status-ok',
  warning: 'border-l-status-warning',
  critical: 'border-l-status-critical',
  tbd: 'border-l-status-warning',
  neutral: 'border-l-transparent',
  no_data: 'border-l-transparent',
}

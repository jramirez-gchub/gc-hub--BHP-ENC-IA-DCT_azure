/** xs:duration and xs:dateTime values of the ONVIF messages. */

const DURATION = /^P(?:(\d{1,4})D)?(?:T(?:(\d{1,5})H)?(?:(\d{1,6})M)?(?:(\d{1,7}(?:\.\d{1,6})?)S)?)?$/

/** Parses the subset `PnDTnHnMn.nS` (no years or months) to milliseconds. `null` when invalid. */
export function parseDuration(text: string): number | null {
  const m = DURATION.exec(text.trim())
  if (m === null || text.trim() === 'P' || text.trim().endsWith('T')) return null
  const [, d, h, min, s] = m
  if (d === undefined && h === undefined && min === undefined && s === undefined) return null
  const ms = (Number(d ?? 0) * 86_400 + Number(h ?? 0) * 3600 + Number(min ?? 0) * 60 + Number(s ?? 0)) * 1000
  return Number.isFinite(ms) ? Math.round(ms) : null
}

export function formatDuration(ms: number): string {
  const seconds = Math.max(0, Math.round(ms) / 1000)
  return `PT${Number(seconds.toFixed(3))}S`
}

const DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/

/** Parses an absolute xs:dateTime with a time zone. `null` when invalid. */
export function parseDateTime(text: string): number | null {
  const value = text.trim()
  if (!DATE_TIME.test(value)) return null
  const ms = Date.parse(value)
  return Number.isNaN(ms) ? null : ms
}

/**
 * A termination time is either a duration from now or an absolute time (WS-BaseNotification).
 * Returns the absolute time in ms, or `null` when the text is neither.
 */
export function parseTerminationTime(text: string, nowMs: number): number | null {
  const duration = parseDuration(text)
  if (duration !== null) return nowMs + duration
  return parseDateTime(text)
}

/** UTC time without milliseconds noise: `2026-11-12T10:00:00.000Z`. */
export function isoUtc(ms: number): string {
  return new Date(ms).toISOString()
}

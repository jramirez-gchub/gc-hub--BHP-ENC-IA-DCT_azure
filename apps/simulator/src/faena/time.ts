/**
 * Local time of the site (America/Santiago) for the faena manifest and the history generator.
 * Chile changes its UTC offset twice a year (DST). Every local hour, weekday and date here comes from
 * `Intl.DateTimeFormat`, never from a fixed offset. Pure functions: the instant is always a parameter.
 */

export const SITE_TIME_ZONE = 'America/Santiago'

export const MINUTE_MS = 60_000
export const HOUR_MS = 3_600_000
export const DAY_MS = 86_400_000

export interface LocalParts {
  year: number
  month: number
  day: number
  hour: number
  minute: number
  /** 0 = Sunday. */
  weekday: number
  /** Minutes east of UTC at this instant (for example -180 for UTC-03:00). */
  offsetMin: number
}

const WEEKDAYS: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 }

interface ZoneCache {
  format: Intl.DateTimeFormat
  /** Offset by UTC hour index. The offsets of this zone change only on whole UTC hours. */
  offsets: Map<number, number>
}

const caches = new Map<string, ZoneCache>()

function cacheFor(timeZone: string): ZoneCache {
  let cache = caches.get(timeZone)
  if (cache === undefined) {
    cache = {
      format: new Intl.DateTimeFormat('en-US', {
        timeZone,
        hourCycle: 'h23',
        year: 'numeric',
        month: 'numeric',
        day: 'numeric',
        hour: 'numeric',
        minute: 'numeric',
        weekday: 'short',
      }),
      offsets: new Map(),
    }
    caches.set(timeZone, cache)
  }
  return cache
}

/** Local calendar parts of an instant in the time zone. */
export function localParts(ms: number, timeZone: string = SITE_TIME_ZONE): LocalParts {
  const cache = cacheFor(timeZone)
  const values: Record<string, string> = {}
  for (const part of cache.format.formatToParts(new Date(ms))) values[part.type] = part.value
  const year = Number(values.year)
  const month = Number(values.month)
  const day = Number(values.day)
  const hour = Number(values.hour)
  const minute = Number(values.minute)
  const wholeMinute = Math.floor(ms / MINUTE_MS) * MINUTE_MS
  const offsetMin = Math.round((Date.UTC(year, month - 1, day, hour, minute) - wholeMinute) / MINUTE_MS)
  cache.offsets.set(Math.floor(ms / HOUR_MS), offsetMin)
  return { year, month, day, hour, minute, weekday: WEEKDAYS[values.weekday ?? 'Sun'] ?? 0, offsetMin }
}

/** UTC offset in minutes at an instant. Cached per UTC hour. */
export function offsetAt(ms: number, timeZone: string = SITE_TIME_ZONE): number {
  const cached = cacheFor(timeZone).offsets.get(Math.floor(ms / HOUR_MS))
  return cached ?? localParts(ms, timeZone).offsetMin
}

/** Local hour (0 to 23) with a fraction of minutes. */
export function localHour(ms: number, timeZone: string = SITE_TIME_ZONE): number {
  const local = ms + offsetAt(ms, timeZone) * MINUTE_MS
  return ((local % DAY_MS) + DAY_MS) % DAY_MS / HOUR_MS
}

/**
 * Instant of a local wall time. A wall time inside the DST gap (it does not exist) moves forward by the gap.
 * A repeated wall time (DST end) gives the first instant.
 */
export function zonedTime(year: number, month: number, day: number, hour: number, minute = 0, timeZone: string = SITE_TIME_ZONE): number {
  const guess = Date.UTC(year, month - 1, day, hour, minute)
  const first = guess - offsetAt(guess, timeZone) * MINUTE_MS
  const second = guess - offsetAt(first, timeZone) * MINUTE_MS
  return offsetAt(second, timeZone) === offsetAt(first, timeZone) ? Math.min(first, second) : Math.max(first, second)
}

/** Local date of the instant shifted by whole calendar days (not by 24 h), at a local wall time. */
export function localDayAt(ms: number, daysOffset: number, hour: number, minute = 0, timeZone: string = SITE_TIME_ZONE): number {
  const p = localParts(ms, timeZone)
  const date = new Date(Date.UTC(p.year, p.month - 1, p.day + daysOffset))
  return zonedTime(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate(), hour, minute, timeZone)
}

/** ISO 8601 in UTC with whole seconds, for example `2026-11-10T18:00:00Z`. */
export function isoUtc(ms: number): string {
  return new Date(Math.floor(ms / 1000) * 1000).toISOString().replace('.000Z', 'Z')
}

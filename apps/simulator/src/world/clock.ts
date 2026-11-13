/** Simulated wall time. Derived from the scenario start time and the world time, never from the host clock. */

export interface SimClock {
  /** Epoch milliseconds of world time 0. */
  readonly epochMs: number
  /** Offset of the scenario start time, in minutes east of UTC. */
  readonly offsetMin: number
}

export function parseStartTime(iso: string): SimClock {
  const epochMs = Date.parse(iso)
  if (!Number.isFinite(epochMs)) throw new Error('invalid start time')
  const m = /([+-])(\d{2}):(\d{2})$/.exec(iso)
  const offsetMin = m ? (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3])) : 0
  return { epochMs, offsetMin }
}

const pad = (n: number, w = 2): string => String(n).padStart(w, '0')

function localParts(clock: SimClock, timeSec: number): Date {
  return new Date(clock.epochMs + Math.floor(timeSec) * 1000 + clock.offsetMin * 60000)
}

/** ISO 8601 with the scenario offset, whole seconds. Example: `2026-11-12T08:00:09-03:00`. */
export function formatSimTime(clock: SimClock, timeSec: number): string {
  const d = localParts(clock, timeSec)
  const off = Math.abs(clock.offsetMin)
  const sign = clock.offsetMin < 0 ? '-' : '+'
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}${sign}${pad(Math.floor(off / 60))}:${pad(off % 60)}`
}

/** Short form for the OSD. Example: `2026-11-12 08:00:09`. */
export function formatOsdTime(clock: SimClock, timeSec: number): string {
  const d = localParts(clock, timeSec)
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`
}

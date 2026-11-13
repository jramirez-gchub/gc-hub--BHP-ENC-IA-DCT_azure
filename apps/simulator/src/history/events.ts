/**
 * Site events of a point over the window: outages (link, energy, edge, maintenance), maintenance windows and
 * camera incidents. They drive the data gaps, the queued findings, the telemetry gaps, the health and the incidents.
 */
import { DAY_MS, HOUR_MS, localDayAt, MINUTE_MS } from '../faena/time.ts'
import type { SeedMaintenance } from './types.ts'
import type { CameraIncident, HistoryWindow, OutageCause, OutageEvent, PointContext } from './types.ts'
import { HEALTH_DAYS, OUTAGE_DURATION_MIN, OUTAGE_NOTES, UPCOMING_MAINTENANCE } from './model.ts'
import { between, pick, stream } from './random.ts'
import type { Rng } from '../world/rng.ts'
import { isoUtc } from '../faena/time.ts'

export interface PointEvents {
  readonly outages: readonly OutageEvent[]
  readonly maintenance: readonly Omit<SeedMaintenance, 'id'>[]
  readonly cameraIncidents: readonly CameraIncident[]
}

const floorMinute = (ms: number): number => Math.floor(ms / MINUTE_MS) * MINUTE_MS
/** Placed outages keep this gap between them. */
const OUTAGE_MARGIN_MS = 2 * HOUR_MS
/** The last 26 h keep only the scripted picture of "now" (ongoing outage, low battery). */
const QUIET_TAIL_MS = 26 * HOUR_MS

const overlaps = (a0: number, a1: number, b0: number, b1: number): boolean => a0 < b1 && b0 < a1

/** End of an outage for interval checks: an ongoing outage lasts until "now". */
export const outageEnd = (outage: { end: number | null }, now: number): number => outage.end ?? now

function duration(rng: Rng, cause: OutageCause): number {
  const [lo, hi] = OUTAGE_DURATION_MIN[cause]
  return Math.round(between(rng, lo, hi)) * MINUTE_MS
}

export function pointEvents(ctx: PointContext, w: HistoryWindow): PointEvents {
  const pointId = ctx.config.pointId
  const outages: OutageEvent[] = []
  const maintenance: Omit<SeedMaintenance, 'id'>[] = []
  const busy: [number, number][] = []
  const lo = ctx.activeStart + 2 * HOUR_MS
  const hi = w.now - QUIET_TAIL_MS

  const ongoing = ctx.profile.ongoingOutage
  if (ongoing !== null) {
    const start = floorMinute(w.now - ongoing.minutesAgo * MINUTE_MS)
    outages.push({ pointId, start, end: null, cause: ongoing.cause, note: ongoing.note })
    busy.push([start, w.now])
  }

  // Maintenance: one past preventive window (an outage excluded from availability) and one upcoming window.
  const mrng = stream(w.seed, pointId, 'maintenance')
  if (hi - lo > 3 * DAY_MS) {
    const day = between(mrng, lo + DAY_MS, hi - DAY_MS)
    const start = localDayAt(day, 0, 9)
    const end = start + OUTAGE_DURATION_MIN.maintenance[0] * MINUTE_MS
    if (start >= lo && end <= hi) {
      outages.push({ pointId, start, end, cause: 'maintenance', note: OUTAGE_NOTES.maintenance[0] })
      busy.push([start, end])
      maintenance.push({
        pointId, kind: 'preventive', title: 'Inspección y calibración de cámaras', start: isoUtc(start), end: isoUtc(end),
        impact: 'Sin analítica 1,5 h.', status: 'done', excludedFromAvailability: true,
      })
    }
  }
  const upcoming = UPCOMING_MAINTENANCE[ctx.index % UPCOMING_MAINTENANCE.length]
  if (upcoming !== undefined) {
    const start = localDayAt(w.now, upcoming.inDays, upcoming.hour)
    maintenance.push({
      pointId, kind: upcoming.kind, title: upcoming.title, start: isoUtc(start), end: isoUtc(start + upcoming.hours * HOUR_MS),
      impact: upcoming.impact, status: 'scheduled', excludedFromAvailability: true,
    })
  }

  const rng = stream(w.seed, pointId, 'outages')
  const plan: OutageCause[] = [
    ...Array<OutageCause>(ctx.profile.outages.energy).fill('energy'),
    ...Array<OutageCause>(ctx.profile.outages.link).fill('link'),
    ...Array<OutageCause>(ctx.profile.outages.edge).fill('edge'),
  ]
  for (const cause of plan) {
    for (let attempt = 0; attempt < 40; attempt++) {
      const length = duration(rng, cause)
      const at = between(rng, lo, hi - length)
      // An energy cut happens at night, when the battery is at its lowest (01 to 04 h local time).
      const start = cause === 'energy' ? localDayAt(at, 0, 1 + Math.floor(rng() * 4), Math.floor(rng() * 60)) : floorMinute(at)
      const end = start + length
      if (start < lo || end > hi) continue
      if (busy.some(([b0, b1]) => overlaps(start - OUTAGE_MARGIN_MS, end + OUTAGE_MARGIN_MS, b0, b1))) continue
      outages.push({ pointId, start, end, cause, note: pick(rng, OUTAGE_NOTES[cause]) })
      busy.push([start, end])
      break
    }
  }
  outages.sort((a, b) => a.start - b.start)

  // Camera incidents of the last 7 days.
  const crng = stream(w.seed, pointId, 'camera-incidents')
  const cameraIncidents: CameraIncident[] = []
  const since = Math.max(w.now - HEALTH_DAYS * DAY_MS, ctx.activeStart + HOUR_MS)
  const until = w.now - 6 * HOUR_MS
  for (const incident of ctx.profile.cameraIncidents) {
    const cameraId = `${pointId}-${incident.camera}`
    if (until - since < 2 * HOUR_MS) continue
    let start: number
    let end: number
    if (incident.reason === 'image_too_dark') {
      // A night with a dark image: from about 21 h to about 06 h of the next morning.
      const daysBack = 1 + Math.floor(crng() * (HEALTH_DAYS - 1))
      start = localDayAt(w.now, -daysBack, 21 + Math.floor(crng() * 2), Math.floor(crng() * 60))
      end = localDayAt(w.now, -daysBack + 1, 6, Math.floor(crng() * 60))
    } else {
      const length = Math.round(between(crng, incident.reason === 'video_loss' ? 8 : 30, incident.reason === 'video_loss' ? 40 : 120)) * MINUTE_MS
      start = floorMinute(between(crng, since, until - length))
      end = start + length
    }
    if (start < since || end > until) continue
    cameraIncidents.push({ pointId, cameraId, reason: incident.reason, status: incident.reason === 'video_loss' ? 'down' : 'degraded', start, end })
  }
  return { outages, maintenance, cameraIncidents }
}

/** Outages that stop the edge from observing: energy, edge and maintenance. A link outage only delays the data. */
export function blocksObservation(outage: OutageEvent): boolean {
  return outage.cause !== 'link'
}

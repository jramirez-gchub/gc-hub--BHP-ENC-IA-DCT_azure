// Pure functions for the control tower dashboards: time zone, periods, filters and aggregates.
// No I/O here, so Vitest can test every rule. The views of server/utils use them on the records of the store.
import type {
  Condition,
  EventTypeId,
  FindingListItem,
  FindingReview,
  FindingSort,
  FindingsQuery,
  HourlyBar,
  KpiStatus,
  Period,
  ReviewStatus,
  Severity,
  Shift,
  SummaryQuery,
  ZoneKind,
} from './tower'
import { PERIOD_LABELS, PUBLISH_DEADLINE_SECONDS, STALE_AFTER_MINUTES, TIME_ZONE } from './tower'

export const MINUTE = 60_000
export const HOUR = 3_600_000
export const DAY = 86_400_000

// ---------------------------------------------------------------- records of the store (server/store/store.ts)
export interface DatasetFinding {
  id: string
  code: string
  typeId: EventTypeId
  severity: Severity
  pointId: string
  zoneId: string
  cameraId: string
  capturedAt: string
  detectedAt: string
  publishedAt: string | null
  latencySeconds: number | null
  publishedOnTime: boolean | null
  queuedLocally: boolean
  shift: Shift
  condition: Condition
  confidence: number
  modelVersion: string
  rulesVersion: string
  location: { x: number, y: number, lat: number, lon: number }
  groupSize: number
  evidence: {
    anonymized: true
    anonymizedAt: 'edge'
    imageUrl: string
    clipUrl: string | null
    clipSeconds: number
    complete: boolean
    /** Boxes as fractions of the frame (0 to 1). Normalized once, on the server. */
    boxes: { label: string, kind: 'person' | 'vehicle', bbox: [number, number, number, number] }[]
  }
  review: FindingReview
  preserved: boolean
}

export interface DatasetBucket {
  pointId: string
  zoneId: string
  hourStart: string
  shift: Shift
  condition: Condition
  observations: number
  compliant: number
  noHelmet: number
  noVest: number
  dataGap: boolean
}

export interface DatasetZone {
  id: string
  pointId: string
  name: string
  kind: ZoneKind
  kindLabel: string
  polygon: [number, number][]
  cameraIds: string[]
  activeEventTypeIds: EventTypeId[]
  schedule: string
  publishedVersion: number
}

export interface DatasetPoint {
  id: string
  name: string | null
  front: string | null
  activation: 'active' | 'go_no_go_pending' | 'available'
  /** Activation of the contract `inventory`. */
  inventoryActivation: 'operating' | 'not_activated' | 'maintenance' | 'relocating'
  activatedAt: string | null
  location: { lat: number, lon: number } | null
  mapPosition: { x: number, y: number }
  modelVersion?: string
  rulesVersion?: string
  note?: string
}

export interface DatasetOutage { pointId: string, start: string, end: string | null, cause: string, note: string }

export interface DatasetEventType { id: EventTypeId, label: string, severity: Severity, rule: string, minConfidence: number, active: boolean, requirementIds: string[], params?: Record<string, number> }

// ---------------------------------------------------------------- time zone (America/Santiago)
const partsFormat = new Intl.DateTimeFormat('en-US', {
  timeZone: TIME_ZONE,
  hourCycle: 'h23',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
})

/** Wall-clock parts in America/Santiago. */
export function localParts(ms: number) {
  const parts = Object.fromEntries(partsFormat.formatToParts(new Date(ms)).map(p => [p.type, p.value]))
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    hour: Number(parts.hour),
    minute: Number(parts.minute),
    second: Number(parts.second),
  }
}

/** UTC offset of America/Santiago at `ms`, in ms (e.g. -3 h in summer). */
export function zoneOffset(ms: number): number {
  const p = localParts(ms)
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(ms / 1000) * 1000
}

/** UTC ms of local midnight of the day that contains `ms`. */
export function localDayStart(ms: number): number {
  const p = localParts(ms)
  const guess = Date.UTC(p.year, p.month - 1, p.day) - zoneOffset(ms)
  return guess - (zoneOffset(guess) - zoneOffset(ms))
}

/** UTC ms for a local wall-clock hour on the day of `dayMs`. */
export function localHourOn(dayMs: number, hour: number): number {
  const start = localDayStart(dayMs)
  const candidate = start + hour * HOUR
  return candidate - (zoneOffset(candidate) - zoneOffset(start))
}

export function localHour(ms: number): number {
  return localParts(ms).hour
}

/** Day shift 08:00-20:00, night shift 20:00-08:00. Assigned by capture time. */
export function shiftOf(ms: number): Shift {
  const h = localHour(ms)
  return h >= 8 && h < 20 ? 'day' : 'night'
}

/** Start of the shift that contains `ms`. */
export function shiftStart(ms: number): number {
  const h = localHour(ms)
  if (h >= 8 && h < 20) return localHourOn(ms, 8)
  if (h >= 20) return localHourOn(ms, 20)
  return localHourOn(ms - 12 * HOUR, 20)
}

const hhmm = new Intl.DateTimeFormat('es-CL', { timeZone: TIME_ZONE, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
const dayLabel = new Intl.DateTimeFormat('es-CL', { timeZone: TIME_ZONE, weekday: 'short', day: 'numeric', month: 'short' })

export function formatHourMinute(ms: number | string): string {
  return hhmm.format(new Date(ms))
}

// ---------------------------------------------------------------- periods
export interface Window { from: number, to: number, label: string, period: Period }

/** Resolves the period filter against "now". Default period depends on the screen. */
export function resolveWindow(query: Pick<SummaryQuery, 'period' | 'from' | 'to'>, nowMs: number, fallback: Period): Window {
  const period = query.period ?? fallback
  switch (period) {
    case 'current_shift': {
      const from = shiftStart(nowMs)
      const shift = shiftOf(nowMs)
      const range = shift === 'day' ? '08:00–20:00' : '20:00–08:00'
      return { from, to: nowMs, period, label: `Turno ${shift === 'day' ? 'día' : 'noche'} · ${range} · ${dayLabel.format(new Date(from))}` }
    }
    case 'today':
      return { from: localDayStart(nowMs), to: nowMs, period, label: `Hoy · ${dayLabel.format(new Date(nowMs))}` }
    case '7d':
      return { from: nowMs - 7 * DAY, to: nowMs, period, label: PERIOD_LABELS['7d'] }
    case '30d':
      return { from: nowMs - 30 * DAY, to: nowMs, period, label: PERIOD_LABELS['30d'] }
    case 'custom': {
      // The schema guarantees from/to with period=custom.
      const from = Date.parse(query.from ?? '')
      const to = Math.min(Date.parse(query.to ?? ''), nowMs)
      return { from, to, period, label: `${dayLabel.format(new Date(from))} ${formatHourMinute(from)} – ${dayLabel.format(new Date(to))} ${formatHourMinute(to)}` }
    }
  }
}

/** The `n` windows of the same length before `w`, oldest first, followed by `w`. */
export function precedingWindows(w: Window, n: number): [number, number][] {
  const len = w.to - w.from
  const res: [number, number][] = []
  for (let i = n; i >= 1; i--) res.push([w.from - i * len, w.to - i * len])
  res.push([w.from, w.to])
  return res
}

// ---------------------------------------------------------------- scope and filters
export type PointScope = 'all' | readonly string[]

export function inScope(scope: PointScope, pointId: string): boolean {
  return scope === 'all' || scope.includes(pointId)
}

const at = (iso: string) => Date.parse(iso)
const within = (ms: number, a: number, b: number) => ms >= a && ms < b

interface CommonFilters { shift: 'all' | Shift, pointIds?: string[], zoneIds?: string[] }

/** Published findings in the window, inside the user scope and the common filters. */
export function filterFindings<T extends DatasetFinding>(findings: readonly T[], w: Pick<Window, 'from' | 'to'>, filters: CommonFilters, scope: PointScope): T[] {
  return findings.filter(f =>
    f.publishedAt !== null
    && within(at(f.capturedAt), w.from, w.to + 1)
    && inScope(scope, f.pointId)
    && (filters.shift === 'all' || f.shift === filters.shift)
    && (!filters.pointIds?.length || filters.pointIds.includes(f.pointId))
    && (!filters.zoneIds?.length || filters.zoneIds.includes(f.zoneId)),
  )
}

const REVIEW_ORDER: Record<ReviewStatus, number> = { pending: 0, escalated: 1, confirmed: 2, dismissed: 3 }

export function sortFindings<T extends DatasetFinding>(items: T[], sort: FindingSort): T[] {
  const byTime = (a: DatasetFinding, b: DatasetFinding) => b.capturedAt.localeCompare(a.capturedAt)
  if (sort === 'captured_desc') return items.sort(byTime)
  if (sort === 'latency_desc') return items.sort((a, b) => (b.latencySeconds ?? -1) - (a.latencySeconds ?? -1) || byTime(a, b))
  return items.sort((a, b) => REVIEW_ORDER[a.review.status] - REVIEW_ORDER[b.review.status] || byTime(a, b))
}

/** Type, severity, review, camera and code filters of P2 (applied after the common filters). */
export function applyFindingFilters<T extends DatasetFinding>(items: T[], q: Pick<FindingsQuery, 'typeIds' | 'severity' | 'review' | 'cameraIds' | 'q' | 'hour' | 'condition' | 'latencyFrom' | 'latencyTo'>): T[] {
  const code = q.q?.toUpperCase()
  return items.filter(f =>
    (!q.typeIds?.length || q.typeIds.includes(f.typeId))
    && (!q.severity || f.severity === q.severity)
    && (!q.review?.length || q.review.includes(f.review.status))
    && (!q.cameraIds?.length || q.cameraIds.includes(f.cameraId))
    && (q.hour === undefined || localHour(Date.parse(f.capturedAt)) === q.hour)
    && (!q.condition || f.condition === q.condition)
    && (q.latencyFrom === undefined || (f.latencySeconds !== null && f.latencySeconds >= q.latencyFrom))
    && (q.latencyTo === undefined || (f.latencySeconds !== null && f.latencySeconds < q.latencyTo))
    && (!code || f.code.includes(code)),
  )
}

// ---------------------------------------------------------------- aggregates
export const round1 = (n: number) => Math.round(n * 10) / 10
export const pct = (a: number, b: number): number | null => (b ? round1((a / b) * 100) : null)

export function median(values: readonly number[]): number | null {
  if (!values.length) return null
  const s = [...values].sort((a, b) => a - b)
  return s[Math.floor(s.length / 2)] ?? null
}

/** Share of critical findings published in <= 120 s (KPI-15). Null without critical findings. */
export function onTimeRate(findings: readonly DatasetFinding[]): number | null {
  const critical = findings.filter(f => f.severity === 'critical' && f.latencySeconds !== null)
  return pct(critical.filter(f => (f.latencySeconds ?? Infinity) <= PUBLISH_DEADLINE_SECONDS).length, critical.length)
}

/**
 * EPP compliance (IND-03) = compliant / observations x 100, only in zones where the helmet rule
 * is active. An observation is an anonymous track in a zone and an hour. Never per person.
 */
export function complianceRate(buckets: readonly DatasetBucket[], eppZoneIds: ReadonlySet<string>): { rate: number | null, observations: number } {
  let observations = 0
  let compliant = 0
  for (const b of buckets) {
    if (!eppZoneIds.has(b.zoneId)) continue
    observations += b.observations
    compliant += b.compliant
  }
  return { rate: pct(compliant, observations), observations }
}

export function bucketsIn(buckets: readonly DatasetBucket[], from: number, to: number, filters: CommonFilters, scope: PointScope): DatasetBucket[] {
  return buckets.filter(b =>
    within(at(b.hourStart), from, to)
    && inScope(scope, b.pointId)
    && (filters.shift === 'all' || b.shift === filters.shift)
    && (!filters.pointIds?.length || filters.pointIds.includes(b.pointId))
    && (!filters.zoneIds?.length || filters.zoneIds.includes(b.zoneId)),
  )
}

/**
 * Availability (KPI-11) = 1 - down minutes / committed minutes. Committed time starts at activation.
 * Approved maintenance windows (`excluded`) leave the committed time, and outages of cause `maintenance` are not
 * down time (02_indicadores.md, rule 4).
 */
export function availability(
  points: readonly Pick<DatasetPoint, 'id' | 'activatedAt'>[],
  outages: readonly DatasetOutage[],
  from: number,
  to: number,
  excluded: readonly { pointId: string, start: string, end: string }[] = [],
): number | null {
  let committed = 0
  let down = 0
  for (const p of points) {
    if (!p.activatedAt) continue
    const start = Math.max(from, at(p.activatedAt))
    if (start >= to) continue
    const windows = excluded
      .filter(m => m.pointId === p.id)
      .map(m => [Math.max(at(m.start), start), Math.min(at(m.end), to)] as const)
      .filter(([a, b]) => b > a)
    const overlap = (a: number, b: number) => windows.reduce((sum, [wa, wb]) => sum + Math.max(0, Math.min(b, wb) - Math.max(a, wa)), 0)
    committed += to - start - overlap(start, to)
    for (const o of outages) {
      if (o.pointId !== p.id || o.cause === 'maintenance') continue
      const a = Math.max(at(o.start), start)
      const b = Math.min(o.end ? at(o.end) : to, to)
      if (b > a) down += b - a - overlap(a, b)
    }
  }
  return committed > 0 ? round1(Math.max(0, 1 - down / committed) * 100) : null
}

/** Bars by hour. Windows up to 24 h use real hours; longer windows add up by hour of the day. */
export function hourlyBars(findings: readonly DatasetFinding[], w: Window, nowMs: number): { mode: 'hours' | 'hour_of_day', bars: HourlyBar[] } {
  if (w.to - w.from <= 24 * HOUR) {
    const first = w.period === 'current_shift' ? w.from : Math.floor(w.from / HOUR) * HOUR
    const span = w.period === 'current_shift' ? 12 : Math.ceil((w.to - first) / HOUR)
    const bars: HourlyBar[] = []
    for (let i = 0; i < span; i++) {
      const t = first + i * HOUR
      const fs = findings.filter(f => within(at(f.capturedAt), t, t + HOUR))
      const critical = fs.filter(f => f.severity === 'critical').length
      bars.push({
        hourStart: new Date(t).toISOString(),
        label: String(localHour(t)).padStart(2, '0'),
        critical,
        nonCritical: fs.length - critical,
        inProgress: within(nowMs, t, t + HOUR),
        future: t > nowMs,
      })
    }
    return { mode: 'hours', bars }
  }
  const bars: HourlyBar[] = Array.from({ length: 24 }, (_, h) => ({ hourStart: '', label: String(h).padStart(2, '0'), critical: 0, nonCritical: 0, inProgress: false, future: false }))
  for (const f of findings) {
    const bar = bars[localHour(at(f.capturedAt))]
    if (!bar) continue
    if (f.severity === 'critical') bar.critical++
    else bar.nonCritical++
  }
  return { mode: 'hour_of_day', bars }
}

// ---------------------------------------------------------------- status and freshness
export function statusAgainst(value: number | null, target: number, warnBelow = target): KpiStatus {
  if (value === null) return 'neutral'
  if (value >= target) return 'ok'
  return value >= warnBelow ? 'warning' : 'critical'
}

/**
 * Data age in minutes. Uses the server clock of the response (`generatedAt`) and the time spent
 * in the browser since then, so a skew between the clocks of the server and the browser does not count.
 */
export function dataAgeMinutes(env: { generatedAt: string, dataAsOf: string }, receivedAtMs: number, clientNowMs: number): number {
  const serverAge = at(env.generatedAt) - at(env.dataAsOf)
  return Math.max(0, (serverAge + (clientNowMs - receivedAtMs)) / MINUTE)
}

export function isStale(ageMinutes: number, staleAfter = STALE_AFTER_MINUTES): boolean {
  return ageMinutes > staleAfter
}

export function toListItem(f: DatasetFinding & { review: FindingReview }, typeLabel: string, zoneName: string): FindingListItem {
  return {
    id: f.id,
    code: f.code,
    typeId: f.typeId,
    typeLabel,
    severity: f.severity,
    pointId: f.pointId,
    zoneId: f.zoneId,
    zoneName,
    cameraId: f.cameraId,
    capturedAt: f.capturedAt,
    publishedAt: f.publishedAt,
    latencySeconds: f.latencySeconds,
    publishedOnTime: f.publishedOnTime,
    shift: f.shift,
    condition: f.condition,
    confidence: f.confidence,
    groupSize: f.groupSize,
    reviewStatus: f.review.status,
    thumbnailUrl: `/api/tower/findings/${f.id}/evidence/thumbnail`,
  }
}

/** Field names that must never appear in a control tower response (PR-1, PR-6). */
export const FORBIDDEN_PERSON_FIELDS = ['personId', 'faceId', 'workerId', 'workerName', 'employeeId', 'rut', 'trackId'] as const

/** Returns the forbidden keys found anywhere in a JSON value. */
export function findPersonFields(value: unknown, found = new Set<string>()): Set<string> {
  if (Array.isArray(value)) {
    for (const item of value) findPersonFields(item, found)
  }
  else if (value && typeof value === 'object') {
    for (const [key, inner] of Object.entries(value)) {
      if ((FORBIDDEN_PERSON_FIELDS as readonly string[]).includes(key)) found.add(key)
      findPersonFields(inner, found)
    }
  }
  return found
}

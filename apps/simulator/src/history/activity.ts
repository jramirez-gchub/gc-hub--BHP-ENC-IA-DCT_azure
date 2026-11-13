/**
 * Hourly activity of a point: image condition, anonymous PPE observations per zone and hour, findings with their
 * cloud-side history (latency, queue, close) and the human review. Statistical: no world is stepped.
 * PRIVACY: an observation is a count; a finding has a group size, never a person or a track id.
 */
import { seed as seedContract } from '@gchub/edge-contract'
import type { Condition, EventTypeId } from '@gchub/edge-contract'
import { HOUR_MS, isoUtc, localHour, localParts, MINUTE_MS } from '../faena/time.ts'
import { pointInPolygon } from '../world/zones.ts'
import type { Rng } from '../world/rng.ts'
import { simCameraId } from '../faena/load.ts'
import {
  activityAt, BACKLIGHT_CHANCE, BACKLIGHT_FROM_HOUR, BASE_OBSERVATIONS_PER_HOUR, DAY_SHIFT, DUST_CHANCE, DUST_EXTRA,
  ESCALABLE, ESCALATION_SHARE, EVIDENCE_INCOMPLETE, EXCLUSION_ENTRY_RATE, FRAME, GROUP_OF_THREE, GROUP_OF_TWO,
  HELMET_SHARE, HOURLY_RATE, isNight, LATENCY, MIN_CONFIDENCE, NIGHT_EXTRA, NON_COMPLIANCE_NOISE, NON_COMPLIANCE_RANGE,
  PENDING_WINDOW_MIN, PRESERVE_SHARE, REVIEW_DELAY, SEVERITY, SHIFT_CHANGE_EXTRA, SHIFT_CHANGE_HOURS, SITUATION,
  SUNDAY_FACTOR, TRUE_POSITIVE_RATE,
} from './model.ts'
import { between, chance, deterministicUuid, gauss, lognormal, pick, poisson, stream } from './random.ts'
import { blocksObservation, outageEnd } from './events.ts'
import type { PointEvents } from './events.ts'
import { DEV_USERS, reviewersOf, userRef } from './users.ts'
import type { FindingRecipe, HistoryWindow, OutageEvent, PointContext, SeedFinding, SeedObservations, ZoneInfo } from './types.ts'

const SECOND = 1000
const floorSec = (ms: number): number => Math.floor(ms / SECOND) * SECOND
const ceilSec = (ms: number): number => Math.ceil(ms / SECOND) * SECOND
const r1 = (v: number): number => Math.round(v * 10) / 10
const r2 = (v: number): number => Math.round(v * 100) / 100

/** A finding before its id and review. */
interface Draft {
  zone: ZoneInfo
  eventTypeId: EventTypeId
  cameraId: string
  captured: number
  detected: number
  published: number | null
  queued: boolean
  closed: number | null
  condition: Condition
  confidence: number
  truePositive: boolean
  location: { x: number, y: number }
  groupSize: number
  evidenceComplete: boolean
}

export interface PointActivity {
  readonly observations: SeedObservations[]
  readonly findings: SeedFinding[]
  readonly recipes: FindingRecipe[]
}

interface Interval { start: number, end: number }

interface HourInfo { condition: Condition, hour: number, weekday: number }

/** Local hour, weekday and condition of each hour of the point (the condition is the same for all its zones). */
function hourlyConditions(ctx: PointContext, w: HistoryWindow, firstHour: number): Map<number, HourInfo> {
  const rng = stream(w.seed, ctx.config.pointId, 'conditions')
  const out = new Map<number, HourInfo>()
  for (let t = firstHour; t < w.now; t += HOUR_MS) {
    const { hour, weekday } = localParts(t)
    // Two draws per hour, always: a branch does not shift the next hour.
    const backlight = rng(), dust = rng()
    let condition: Condition = 'normal'
    if (isNight(hour)) condition = 'night'
    else if (hour >= BACKLIGHT_FROM_HOUR && backlight < BACKLIGHT_CHANCE) condition = 'backlight'
    else if (dust < Math.min(DUST_CHANCE.max, (hour >= 13 && hour < 18 ? DUST_CHANCE.afternoon : DUST_CHANCE.other) * ctx.profile.dust)) condition = 'dust'
    out.set(t, { condition, hour, weekday })
  }
  return out
}

/** Parts of [start, end) outside the blocking intervals. */
function upIntervals(start: number, end: number, blocking: readonly Interval[]): Interval[] {
  let parts: Interval[] = [{ start, end }]
  for (const b of blocking) {
    const next: Interval[] = []
    for (const p of parts) {
      if (b.end <= p.start || b.start >= p.end) {
        next.push(p)
        continue
      }
      if (b.start > p.start) next.push({ start: p.start, end: b.start })
      if (b.end < p.end) next.push({ start: b.end, end: p.end })
    }
    parts = next
  }
  return parts
}

function sampleIn(parts: readonly Interval[], u: number): number {
  const total = parts.reduce((sum, p) => sum + p.end - p.start, 0)
  let left = u * total
  for (const p of parts) {
    const length = p.end - p.start
    if (left < length) return p.start + left
    left -= length
  }
  return parts.at(-1)?.end ?? 0
}

/** A point inside the polygon, rounded to 0.1 m. Falls back to the centroid (the zones are convex). */
function pointInside(rng: Rng, polygon: readonly (readonly [number, number])[]): { x: number, y: number } {
  const xs = polygon.map(p => p[0]), ys = polygon.map(p => p[1])
  const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys)
  const ring = polygon.map(([x, y]): [number, number] => [x, y])
  for (let i = 0; i < 40; i++) {
    const x = r1(between(rng, minX, maxX)), y = r1(between(rng, minY, maxY))
    if (pointInPolygon(ring, x, y)) return { x, y }
  }
  return { x: r1(xs.reduce((a, b) => a + b, 0) / xs.length), y: r1(ys.reduce((a, b) => a + b, 0) / ys.length) }
}

function nonComplianceRate(ctx: PointContext, zone: ZoneInfo, hour: number, condition: Condition, t: number, stepAt: number | null, rng: Rng): number {
  const day = hour >= DAY_SHIFT.start && hour < DAY_SHIFT.end
  let rate = zone.profile.nonCompliance
    + (SHIFT_CHANGE_HOURS.includes(hour) ? SHIFT_CHANGE_EXTRA : 0)
    + (day ? 0 : NIGHT_EXTRA)
    + (condition === 'dust' ? DUST_EXTRA : 0)
    + gauss(rng) * NON_COMPLIANCE_NOISE
  if (stepAt !== null && t >= stepAt && ctx.profile.complianceStep !== null) rate += ctx.profile.complianceStep.delta
  return Math.max(NON_COMPLIANCE_RANGE.min, Math.min(NON_COMPLIANCE_RANGE.max, rate))
}

export function pointActivity(ctx: PointContext, w: HistoryWindow, events: PointEvents): PointActivity {
  const pointId = ctx.config.pointId
  const blocking: Interval[] = events.outages.filter(blocksObservation).map(o => ({ start: o.start, end: outageEnd(o, w.now) }))
  const links = events.outages.filter(o => o.cause === 'link')
  const ongoingLink = links.find(o => o.end === null) ?? null
  const camerasDown = events.cameraIncidents.filter(c => c.status === 'down')
  const firstHour = Math.floor(ctx.activeStart / HOUR_MS) * HOUR_MS
  const conditions = hourlyConditions(ctx, w, firstHour)
  const step = ctx.profile.complianceStep
  const stepAt = step === null ? null : w.now - step.daysAgo * 86_400_000
  const observations: SeedObservations[] = []
  const drafts: Draft[] = []

  const linkAt = (t: number): OutageEvent | undefined => links.find(o => t >= o.start && t < outageEnd(o, w.now))
  const cameraUp = (cameraId: string, t: number): boolean => !camerasDown.some(c => c.cameraId === cameraId && t >= c.start && t < c.end)

  function draft(zone: ZoneInfo, eventTypeId: EventTypeId, at: number, condition: Condition, rng: Rng): Draft | null {
    const captured = floorSec(at)
    const cameras = zone.cameraIds.filter(id => cameraUp(id, captured))
    const cameraPick = rng()
    const truePositive = chance(rng, TRUE_POSITIVE_RATE[condition])
    const floor = MIN_CONFIDENCE[eventTypeId]
    const confidence = r2(truePositive ? between(rng, floor + 0.02, 0.98) : between(rng, floor, floor + 0.12))
    const location = pointInside(rng, zone.polygon)
    const g = rng()
    const groupSize = g < GROUP_OF_THREE ? 3 : g < GROUP_OF_THREE + GROUP_OF_TWO ? 2 : 1
    const detected = captured + Math.round(between(rng, 0.4, 1.8)) * SECOND
    const latency = Math.max(LATENCY.minSec, lognormal(rng, LATENCY.medianSec, LATENCY.sigma)) * SECOND
    const situation = Math.min(SITUATION.maxSec, lognormal(rng, SITUATION.medianSec, SITUATION.sigma)) * SECOND
    const afterLink = between(rng, 5, 60) * SECOND
    const incomplete = rng()
    if (cameras.length === 0) return null
    const link = linkAt(captured)
    const queued = link !== undefined
    let published: number | null
    if (link === undefined) published = ceilSec(detected + latency)
    else published = link.end === null ? null : ceilSec(Math.max(link.end, detected) + afterLink)
    // The cloud does not have a finding it would receive after "now"; only the queue of an ongoing outage shows.
    if (published !== null && published > w.now) return null
    const close = ceilSec(captured + situation)
    return {
      zone, eventTypeId, cameraId: cameras[Math.min(cameras.length - 1, Math.floor(cameraPick * cameras.length))] ?? cameras[0] ?? '',
      captured, detected, published, queued, closed: close <= w.now ? close : null, condition, confidence, truePositive,
      location, groupSize, evidenceComplete: incomplete >= (queued ? EVIDENCE_INCOMPLETE.queued : EVIDENCE_INCOMPLETE.other),
    }
  }

  for (const zone of ctx.zones) {
    const rng = stream(w.seed, pointId, 'zone', zone.zoneId)
    const otherTypes = zone.eventTypes.filter((t): t is Exclude<EventTypeId, 'no_helmet' | 'no_vest'> => t !== 'no_helmet' && t !== 'no_vest')
    for (let hourStart = firstHour; hourStart < w.now; hourStart += HOUR_MS) {
      const periodStart = Math.max(hourStart, ctx.activeStart)
      const periodEnd = Math.min(hourStart + HOUR_MS, w.now)
      if (periodEnd - periodStart < MINUTE_MS) continue
      const local = conditions.get(hourStart) ?? { condition: 'normal' as const, hour: localParts(hourStart).hour, weekday: localParts(hourStart).weekday }
      const condition = local.condition
      const activity = activityAt(local.hour) * (local.weekday === 0 ? SUNDAY_FACTOR : 1)
      const frac = (periodEnd - periodStart) / HOUR_MS
      const up = upIntervals(periodStart, periodEnd, blocking)
      const upMs = up.reduce((sum, p) => sum + p.end - p.start, 0)
      const upFrac = upMs / (periodEnd - periodStart)

      if (zone.ppe) {
        const count = poisson(rng, BASE_OBSERVATIONS_PER_HOUR * ctx.profile.traffic * zone.profile.traffic * activity * frac * upFrac)
        const rate = nonComplianceRate(ctx, zone, local.hour, condition, hourStart, stepAt, rng)
        let noHelmet = 0, noVest = 0
        for (let i = 0; i < count; i++) {
          if (rng() < rate) {
            if (rng() < HELMET_SHARE) noHelmet++
            else noVest++
          }
        }
        const cameraGap = zone.cameraIds.some(id => camerasDown.some(c => c.cameraId === id && c.start < periodEnd && c.end > periodStart))
        // An observation period reaches the cloud when it closes; a period inside an ongoing link outage has not.
        const received = ongoingLink === null || periodEnd <= ongoingLink.start
        if (received) {
          observations.push({
            pointId, zoneId: zone.zoneId, periodStart: isoUtc(periodStart), periodEnd: isoUtc(periodEnd), condition,
            observations: count, compliant: count - noHelmet - noVest, noHelmet, noVest, dataGap: upMs < periodEnd - periodStart || cameraGap,
          })
        }
        // Every non-compliant observation is a finding, captured while the edge was up.
        for (const [type, n] of [['no_helmet', noHelmet], ['no_vest', noVest]] as const) {
          for (let i = 0; i < n; i++) {
            const d = draft(zone, type, sampleIn(up, rng()), condition, rng)
            if (d !== null) drafts.push(d)
          }
        }
      }
      for (const type of otherTypes) {
        const base = type === 'restricted_zone_entry' && zone.kind === 'exclusion' ? EXCLUSION_ENTRY_RATE : HOURLY_RATE[type]
        const n = poisson(rng, base * zone.profile.eventRate * activity * frac * upFrac)
        for (let i = 0; i < n; i++) {
          const d = draft(zone, type, sampleIn(up, rng()), condition, rng)
          if (d !== null) drafts.push(d)
        }
      }
    }
  }

  if (ongoingLink !== null) keepQueue(ctx, w, ongoingLink, drafts, conditions, draft)

  drafts.sort((a, b) => a.captured - b.captured || a.zone.zoneId.localeCompare(b.zone.zoneId) || a.eventTypeId.localeCompare(b.eventTypeId))
  return finish(ctx, w, drafts, observations)
}

/** An ongoing link outage keeps 2 to 3 findings in the local queue (`publishedAt: null`). */
function keepQueue(
  ctx: PointContext, w: HistoryWindow, outage: OutageEvent, drafts: Draft[], conditions: ReadonlyMap<number, HourInfo>,
  draft: (zone: ZoneInfo, type: EventTypeId, at: number, condition: Condition, rng: Rng) => Draft | null,
): void {
  const inQueue = drafts.filter(d => d.published === null)
  for (const extra of inQueue.slice(3)) drafts.splice(drafts.indexOf(extra), 1)
  const zone = ctx.zones.find(z => z.ppe)
  if (zone === undefined) return
  const rng = stream(w.seed, ctx.config.pointId, 'queue')
  const types: EventTypeId[] = ['no_helmet', 'no_vest', 'no_helmet']
  let count = Math.min(3, inQueue.length)
  for (const minutes of [3, 7, 12]) {
    if (count >= 2) break
    const at = outage.start + minutes * MINUTE_MS
    if (at >= w.now - 30 * SECOND) break
    const d = draft(zone, types[count] ?? 'no_helmet', at, conditions.get(Math.floor(at / HOUR_MS) * HOUR_MS)?.condition ?? 'normal', rng)
    if (d !== null) {
      drafts.push(d)
      count++
    }
  }
}

function finish(ctx: PointContext, w: HistoryWindow, drafts: readonly Draft[], observations: SeedObservations[]): PointActivity {
  const pointId = ctx.config.pointId
  const rng = stream(w.seed, pointId, 'reviews')
  const reviewers = reviewersOf(pointId)
  const findings: SeedFinding[] = []
  const recipes: FindingRecipe[] = []
  drafts.forEach((d, index) => {
    const { uuid, seed } = deterministicUuid(w.seed, pointId, 'finding', index)
    const old = d.captured < w.previous.switchAt
    let review: SeedFinding['review'] = { status: 'pending', decidedAt: null, decidedBy: null, reason: null, note: null, escalatedTo: null }
    let preserved: SeedFinding['preserved'] = null
    // Draw every value of the review, so a branch does not shift the next finding.
    const delay = lognormal(rng, REVIEW_DELAY.medianMin, REVIEW_DELAY.sigma) * MINUTE_MS
    const pendingFor = between(rng, PENDING_WINDOW_MIN.min, PENDING_WINDOW_MIN.max) * MINUTE_MS
    const reviewed = rng()
    const who = pick(rng, reviewers)
    const dismissU = rng(), reasonPick = pick(rng, seedContract.DISMISS_REASONS)
    const escalateU = rng(), target = pick(rng, seedContract.ESCALATION_TARGETS)
    const noteU = rng(), preserveU = rng(), preserveReason = pick(rng, seedContract.PRESERVE_REASONS.slice(0, 2))
    const preserveDelay = between(rng, 2, 30) * MINUTE_MS
    if (d.published !== null) {
      const age = w.now - d.published
      const critical = SEVERITY[d.eventTypeId] === 'critical'
      const reviewedShare = critical ? (age > 4 * HOUR_MS ? 1 : 0.97) : 0.8
      if (age >= pendingFor && d.published + delay <= w.now && reviewed < reviewedShare) {
        const at = ceilSec(Math.min(d.published + delay, w.now - MINUTE_MS))
        const base = { decidedAt: isoUtc(at), decidedBy: userRef(who), reason: null, note: null, escalatedTo: null }
        if (!d.truePositive) {
          review = { ...base, status: 'dismissed', reason: dismissU < 0.8 ? 'false_positive' : reasonPick }
        } else if (critical && ESCALABLE.includes(d.eventTypeId) && escalateU < ESCALATION_SHARE) {
          review = { ...base, status: 'escalated', escalatedTo: target, note: 'Se informa al supervisor del frente para charla preventiva.' }
          if (preserveU < PRESERVE_SHARE) {
            preserved = { reason: preserveReason, at: isoUtc(Math.min(w.now, at + floorSec(preserveDelay))), by: userRef(DEV_USERS.admin) }
          }
        } else {
          review = { ...base, status: 'confirmed', note: noteU < 0.08 ? 'Hallazgo correcto. Sin acción adicional.' : null }
        }
      }
    }
    findings.push({
      findingId: uuid,
      eventTypeId: d.eventTypeId,
      severity: SEVERITY[d.eventTypeId],
      pointId,
      cameraId: d.cameraId,
      zoneId: d.zone.zoneId,
      capturedAt: isoUtc(d.captured),
      confidence: d.confidence,
      condition: d.condition,
      frame: { width: FRAME.width, height: FRAME.height },
      // Honest placeholder: the real boxes come with the evidence episode, drawn on demand (Fase 10.3).
      boxes: [],
      anonymized: true,
      anonymizedAt: 'edge',
      evidence: { thumbnail: null, clip: null },
      status: d.closed === null ? 'open' : 'closed',
      closedAt: d.closed === null ? null : isoUtc(d.closed),
      location: d.location,
      groupSize: d.groupSize,
      modelVersion: old ? w.previous.model : ctx.config.versions.model,
      rulesVersion: old ? w.previous.rules : ctx.config.versions.rules,
      detectedAt: isoUtc(d.detected),
      publishedAt: d.published === null ? null : isoUtc(d.published),
      queuedLocally: d.queued,
      evidenceComplete: d.evidenceComplete,
      review,
      preserved,
    })
    recipes.push({
      findingId: uuid,
      pointId,
      scenario: ctx.config.scenario ?? '',
      cameraId: d.cameraId,
      simCameraId: simCameraId(pointId, d.cameraId.slice(5)),
      zoneId: d.zone.zoneId,
      eventTypeId: d.eventTypeId,
      condition: d.condition,
      capturedAt: isoUtc(d.captured),
      localHour: r2(localHour(d.captured)),
      location: d.location,
      groupSize: d.groupSize,
      seed,
    })
  })
  return { observations, findings, recipes }
}

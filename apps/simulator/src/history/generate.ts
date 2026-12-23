/**
 * History generator (Fase 10.3): one month of history for the development database (ADR 0025), generated from the
 * site manifest with a fixed seed. Statistical (no world stepping), deterministic and fast. "Now" is a parameter: only the CLI reads
 * the host clock. Same inputs give the same history, byte for byte.
 */
import type { EventTypeId } from '@gchub/edge-contract'
import { activationTime } from '../faena/load.ts'
import type { Faena } from '../faena/load.ts'
import { buildInventory } from '../faena/inventory.ts'
import { DAY_MS, isoUtc } from '../faena/time.ts'
import { pointActivity } from './activity.ts'
import { pointEvents } from './events.ts'
import type { PointEvents } from './events.ts'
import { pointHealth, pointTelemetry, siteAudit, siteIncidents } from './operations.ts'
import { seedScopes } from './users.ts'
import type {
  FindingRecipe, History, HistoryWindow, PointContext, SeedFinding, SeedHealth, SeedMaintenance, SeedObservations, SeedOutage,
  SeedTelemetry, ZoneInfo,
} from './types.ts'

export const DEFAULT_HISTORY_DAYS = 30
export const MAX_HISTORY_DAYS = 60

export interface GenerateHistoryOptions {
  readonly faena: Faena
  readonly now: Date
  readonly days?: number
  readonly seed?: number
}

const PPE_TYPES: readonly EventTypeId[] = ['no_helmet', 'no_vest']
const byTime = <T>(key: (item: T) => string) => (a: T, b: T): number => key(a).localeCompare(key(b))

function contexts(faena: Faena, w: HistoryWindow, now: Date): PointContext[] {
  const out: PointContext[] = []
  for (const point of faena.points) {
    const { config, scenario } = point
    const profile = config.profile
    const activatedAt = activationTime(config, w.now)
    if (scenario === null || profile === null || activatedAt === null) continue
    const inventory = buildInventory(config, scenario, now)
    const zones: ZoneInfo[] = []
    for (const zone of inventory.zones) {
      const zoneProfile = profile.zones[zone.zoneId]
      if (zoneProfile === undefined) continue
      zones.push({
        zoneId: zone.zoneId,
        kind: zone.kind,
        name: zone.name,
        polygon: zone.polygon,
        cameraIds: zone.cameraIds,
        eventTypes: zone.activeEventTypeIds,
        ppe: zone.activeEventTypeIds.some(t => PPE_TYPES.includes(t)),
        profile: zoneProfile,
      })
    }
    out.push({ config, profile, scenario, inventory, index: out.length, activatedAt, activeStart: Math.max(w.start, activatedAt), zones })
  }
  return out
}

/** Generates the history of the `days` days that end at `now`. Throws on invalid options. */
export function generateHistory(options: GenerateHistoryOptions): History {
  const days = options.days ?? DEFAULT_HISTORY_DAYS
  const seed = options.seed ?? 1
  const nowMs = Math.floor(options.now.getTime() / 1000) * 1000
  if (!Number.isFinite(nowMs)) throw new RangeError('now is not a valid date')
  if (!Number.isInteger(days) || days < 1 || days > MAX_HISTORY_DAYS) throw new RangeError(`days must be an integer from 1 to ${MAX_HISTORY_DAYS}`)
  if (!Number.isSafeInteger(seed) || seed < 0) throw new RangeError('seed must be a non-negative integer')
  const now = new Date(nowMs)
  const previous = options.faena.manifest.previousVersions
  const window: HistoryWindow = {
    now: nowMs,
    start: nowMs - days * DAY_MS,
    days,
    seed,
    previous: { model: previous.model, rules: previous.rules, switchAt: nowMs - previous.switchDaysAgo * DAY_MS },
  }
  const inventory = options.faena.points.map(point => buildInventory(point.config, point.scenario, now))
  const points = contexts(options.faena, window, now)
  const events = new Map<string, PointEvents>()
  const findings: SeedFinding[] = []
  const recipes: FindingRecipe[] = []
  const observations: SeedObservations[] = []
  const outages: SeedOutage[] = []
  const telemetry: SeedTelemetry[] = []
  const health: SeedHealth[] = []
  const maintenance: Omit<SeedMaintenance, 'id'>[] = []
  for (const ctx of points) {
    const e = pointEvents(ctx, window)
    events.set(ctx.config.pointId, e)
    const activity = pointActivity(ctx, window, e)
    findings.push(...activity.findings)
    recipes.push(...activity.recipes)
    observations.push(...activity.observations)
    outages.push(...e.outages.map(o => ({ pointId: o.pointId, start: isoUtc(o.start), end: o.end === null ? null : isoUtc(o.end), cause: o.cause, note: o.note })))
    maintenance.push(...e.maintenance)
    telemetry.push(...pointTelemetry(ctx, window, e, activity.findings))
    health.push(...pointHealth(ctx, window, e))
  }
  const { incidents, userIncident } = siteIncidents(points, window, events)
  // Stable global order: by time, then by point (the sort is stable, so ties keep the point order).
  const order = findings.map((f, i) => ({ f, r: recipes[i] as FindingRecipe }))
  order.sort((a, b) => a.f.capturedAt.localeCompare(b.f.capturedAt) || a.f.pointId.localeCompare(b.f.pointId))
  const sortedFindings = order.map(o => o.f)
  const audit = siteAudit(points, window, sortedFindings, userIncident)
  maintenance.sort(byTime(m => m.start))
  return {
    window,
    points: options.faena.points.map(p => p.config.pointId),
    inventory,
    findings: sortedFindings,
    recipes: order.map(o => o.r),
    observations: observations.sort((a, b) => a.periodStart.localeCompare(b.periodStart) || a.zoneId.localeCompare(b.zoneId)),
    outages: outages.sort((a, b) => a.start.localeCompare(b.start) || a.pointId.localeCompare(b.pointId)),
    telemetry: telemetry.sort((a, b) => a.observedAt.localeCompare(b.observedAt) || a.pointId.localeCompare(b.pointId)),
    health: health.sort((a, b) => a.observedAt.localeCompare(b.observedAt) || a.pointId.localeCompare(b.pointId)),
    incidents,
    maintenance: maintenance.map((m, i) => ({ id: `MNT-${String(i + 1).padStart(4, '0')}`, ...m })),
    audit,
    scopes: seedScopes(),
  }
}


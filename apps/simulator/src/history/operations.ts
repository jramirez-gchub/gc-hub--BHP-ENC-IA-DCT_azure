/**
 * Operation records of the history: telemetry of the last 24 h, health transitions of the last 7 days, incidents and
 * the audit log. All of them follow the site events (outages, camera incidents) and the findings of the point.
 */
import { DAY_MS, HOUR_MS, isoUtc, localDayAt, localHour, MINUTE_MS } from '../faena/time.ts'
import { blocksObservation, outageEnd } from './events.ts'
import type { PointEvents } from './events.ts'
import { HEALTH_DAYS, INCIDENT_SLA, INCIDENT_TEXT, TELEMETRY } from './model.ts'
import { solarPowerW } from './rates.ts'
import { between, chance, deterministicUuid, gauss, pick, stream } from './random.ts'
import { ALL_DEV_USERS, DEV_USERS, inScope, userRef } from './users.ts'
import type { DevUser } from './users.ts'
import type {
  CameraIncident, HistoryWindow, OutageEvent, PointContext, SeedAudit, SeedFinding, SeedHealth, SeedIncident, SeedTelemetry,
} from './types.ts'

const r1 = (v: number): number => Math.round(v * 10) / 10
const floorMinute = (ms: number): number => Math.floor(ms / MINUTE_MS) * MINUTE_MS
const inside = (t: number, start: number, end: number): boolean => t >= start && t < end

// ---------------------------------------------------------------- telemetry
/** 24 h at 5 min. No sample while the edge is off (energy, edge, maintenance) or after an ongoing link cut. */
export function pointTelemetry(ctx: PointContext, w: HistoryWindow, events: PointEvents, findings: readonly SeedFinding[]): SeedTelemetry[] {
  const p = ctx.profile
  const rng = stream(w.seed, ctx.config.pointId, 'telemetry')
  const step = TELEMETRY.stepMin * MINUTE_MS
  const samples = (TELEMETRY.hours * 60) / TELEMETRY.stepMin
  const last = Math.floor(w.now / step) * step
  const first = last - (samples - 1) * step
  const off = events.outages.filter(blocksObservation)
  const energy = events.outages.filter(o => o.cause === 'energy')
  const links = events.outages.filter(o => o.cause === 'link')
  const restarts = events.outages.filter(o => o.cause === 'energy' || o.cause === 'edge').filter(o => o.end !== null)
  const queuedAt = findings.filter(f => f.queuedLocally).map(f => Date.parse(f.capturedAt))
  const out: SeedTelemetry[] = []
  let soc = p.batteryStartPct
  for (let k = 0; k < samples; k++) {
    const t = first + k * step
    const hour = localHour(t)
    const haze = between(rng, 0.92, 1)
    const solar = solarPowerW(hour, p.solarFactor) * haze
    const energyDown = energy.some(o => inside(t, o.start, outageEnd(o, w.now)))
    const load = energyDown || t < ctx.activatedAt ? 0 : TELEMETRY.loadW + gauss(rng) * 6
    const latencyNoise = gauss(rng), spike = chance(rng, 0.03), tempNoise = gauss(rng), fpsDrop = chance(rng, 0.02)
    const clock = gauss(rng), tx = rng()
    const link = links.find(o => inside(t, o.start, outageEnd(o, w.now)))
    const silent = t < ctx.activatedAt || off.some(o => inside(t, o.start, outageEnd(o, w.now))) || (link !== undefined && link.end === null)
    if (!silent) {
      const lastRestart = Math.max(ctx.activatedAt, ...restarts.filter(o => (o.end ?? 0) <= t).map(o => o.end ?? 0))
      const downCameras = events.cameraIncidents.filter(c => c.status === 'down' && inside(t, c.start, c.end)).length
      const queue = link === undefined ? 0 : queuedAt.filter(q => q >= link.start && q <= t).length
      out.push({
        pointId: ctx.config.pointId,
        batteryPct: r1(soc),
        solarW: Math.round(solar),
        loadW: Math.round(load),
        link: { type: 'satellite', latencyMs: link === undefined ? Math.max(20, Math.round(p.linkLatencyMs + latencyNoise * 4 + (spike ? 25 : 0))) : null },
        edgeTempC: r1(p.edgeTempC - 16 + Math.max(0, Math.sin((Math.PI * (hour - 7)) / 13)) * 18 + tempNoise),
        inferenceFps: fpsDrop ? TELEMETRY.fps - 3 : TELEMETRY.fps,
        camerasOnline: ctx.inventory.cameras.length - downCameras,
        queueLength: queue,
        clockOffsetMs: Math.round(clock * 12),
        observedAt: isoUtc(t),
        linkTxKb: link === undefined ? Math.round(450 + tx * 450) : 0,
        storageUsedPct: r1(p.storageUsedPct + k * 0.002),
        uptimeSec: Math.min(315_360_000, Math.floor((t - lastRestart) / 1000)),
      })
    }
    soc = Math.max(TELEMETRY.minBatteryPct, Math.min(100, soc + (((solar - load) * (TELEMETRY.stepMin / 60)) / TELEMETRY.batteryWh) * 100))
  }
  return out
}

// ---------------------------------------------------------------- health
/** Health transitions of the last 7 days: outages, camera incidents and a low battery at "now". */
export function pointHealth(ctx: PointContext, w: HistoryWindow, events: PointEvents): SeedHealth[] {
  const pointId = ctx.config.pointId
  const rng = stream(w.seed, pointId, 'health')
  const since = w.now - HEALTH_DAYS * DAY_MS
  const out: SeedHealth[] = []
  const push = (at: number, component: SeedHealth['component'], status: SeedHealth['status'], reason: SeedHealth['reason'], cameraId: string | null = null): void => {
    if (at >= since && at <= w.now) out.push({ pointId, component, cameraId, status, reason, observedAt: isoUtc(at) })
  }
  for (const o of events.outages) {
    const warn = between(rng, 30, 60) * MINUTE_MS
    if (o.cause === 'link') push(o.start, 'link', 'down', 'link_degraded')
    if (o.cause === 'energy') {
      push(floorMinute(o.start - warn), 'energy', 'degraded', 'battery_low')
      push(o.start, 'energy', 'down', 'battery_low')
    }
    if (o.cause === 'edge') push(o.start, 'edge', 'down', 'edge_restart')
    if (o.end !== null && o.cause !== 'maintenance') push(o.end, o.cause, 'ok', null)
  }
  for (const c of events.cameraIncidents) {
    push(c.start, 'camera', c.status, c.reason, c.cameraId)
    push(c.end, 'camera', 'ok', null, c.cameraId)
  }
  if (ctx.profile.batteryLow) push(floorMinute(w.now - 50 * MINUTE_MS), 'energy', 'degraded', 'battery_low')
  return out.sort((a, b) => a.observedAt.localeCompare(b.observedAt))
}

// ---------------------------------------------------------------- incidents
interface DraftIncident extends Omit<SeedIncident, 'id' | 'sla'> { opened: number }

function withSla(d: DraftIncident, id: string): SeedIncident {
  const { opened, ...rest } = d
  return {
    id,
    ...rest,
    sla: {
      responseMinutes: INCIDENT_SLA.responseMinutes,
      resolutionMinutes: INCIDENT_SLA.resolutionMinutes,
      responseDueAt: isoUtc(opened + INCIDENT_SLA.responseMinutes * MINUTE_MS),
      resolutionDueAt: isoUtc(opened + INCIDENT_SLA.resolutionMinutes * MINUTE_MS),
      proposal: INCIDENT_SLA.proposal,
      tbdId: INCIDENT_SLA.tbdId,
    },
  }
}

export interface UserIncident { readonly incident: SeedIncident, readonly by: DevUser }

/** Incidents of the site: one per outage and per lost camera, the low battery of "now" and one a user opened. */
export function siteIncidents(
  contexts: readonly PointContext[], w: HistoryWindow, events: ReadonlyMap<string, PointEvents>,
): { incidents: SeedIncident[], userIncident: UserIncident | null } {
  const rng = stream(w.seed, 'site', 'incidents')
  const drafts: DraftIncident[] = []
  const admin = userRef(DEV_USERS.admin)
  const fromOutage = (o: OutageEvent): void => {
    if (o.cause === 'maintenance') return
    const text = INCIDENT_TEXT[o.cause]
    const opened = floorMinute(Math.min(w.now, o.start + between(rng, 1, 4) * MINUTE_MS))
    const resolved = o.end === null ? null : floorMinute(Math.min(w.now, Math.max(opened + MINUTE_MS, o.end + between(rng, 1, 3) * MINUTE_MS)))
    drafts.push({
      opened, pointId: o.pointId, component: o.cause, title: text.title, note: o.note, openedAt: isoUtc(opened),
      status: resolved === null ? 'open' : 'resolved', resolvedAt: resolved === null ? null : isoUtc(resolved),
      rootCause: resolved === null ? null : text.rootCause, correctiveAction: resolved === null ? null : text.correctiveAction,
      assignee: resolved === null ? null : admin,
    })
  }
  const fromCamera = (c: CameraIncident): void => {
    if (c.status !== 'down') return
    const opened = floorMinute(c.start + between(rng, 2, 6) * MINUTE_MS)
    const resolved = floorMinute(Math.max(opened + MINUTE_MS, c.end + between(rng, 1, 5) * MINUTE_MS))
    drafts.push({
      opened, pointId: c.pointId, component: 'camera', title: `${INCIDENT_TEXT.camera.title} ${c.cameraId.slice(5)}`, openedAt: isoUtc(opened),
      status: 'resolved', resolvedAt: isoUtc(resolved), rootCause: INCIDENT_TEXT.camera.rootCause,
      correctiveAction: INCIDENT_TEXT.camera.correctiveAction, assignee: admin,
    })
  }
  for (const ctx of contexts) {
    const e = events.get(ctx.config.pointId)
    e?.outages.forEach(fromOutage)
    e?.cameraIncidents.forEach(fromCamera)
    if (ctx.profile.batteryLow) {
      const opened = floorMinute(w.now - 49 * MINUTE_MS)
      drafts.push({
        opened, pointId: ctx.config.pointId, component: 'energy', title: 'Batería bajo 25 %', note: 'Aporte solar bajo por polvo en paneles.',
        openedAt: isoUtc(opened), status: 'assigned', resolvedAt: null, rootCause: null, correctiveAction: null, assignee: admin,
      })
    }
  }
  // One incident a user opened from the app: dust on a lens, found while reviewing the evidence.
  let user: { draft: DraftIncident, by: DevUser } | null = null
  const candidates = contexts.filter(ctx => ctx.activatedAt < localDayAt(w.now, -4, 10, 15) && ctx.activeStart < w.now - 5 * DAY_MS)
  if (candidates.length > 0) {
    const ctx = pick(rng, candidates)
    const opened = localDayAt(w.now, -4, 10, 15)
    const resolved = localDayAt(w.now, -3, 11)
    const draft: DraftIncident = {
      opened, pointId: ctx.config.pointId, component: 'camera', title: 'Lente con polvo en PTZ-3', note: 'Imagen difusa en la revisión de evidencia.',
      openedAt: isoUtc(opened), status: 'resolved', resolvedAt: isoUtc(resolved), rootCause: 'Polvo acumulado en el domo de la cámara.',
      correctiveAction: 'Limpieza del domo. Agregada al plan preventivo semanal.', assignee: admin,
    }
    drafts.push(draft)
    user = { draft, by: DEV_USERS.analyst }
  }
  drafts.sort((a, b) => a.opened - b.opened || a.pointId.localeCompare(b.pointId))
  const incidents = drafts.map((d, i) => withSla(d, `INC-${String(i + 1).padStart(4, '0')}`))
  const userIncident = user === null ? null : { incident: incidents[drafts.indexOf(user.draft)] as SeedIncident, by: user.by }
  return { incidents, userIncident }
}

// ---------------------------------------------------------------- audit
interface DraftAudit { at: number, action: string, user: DevUser, target: SeedAudit['target'], reason: string | null, result: SeedAudit['result'] }

/** Audit log: the review decisions and the evidence actions of the analysts, plus admin and live-video actions. */
export function siteAudit(
  contexts: readonly PointContext[], w: HistoryWindow, findings: readonly SeedFinding[], userIncident: UserIncident | null,
): SeedAudit[] {
  const rng = stream(w.seed, 'site', 'audit')
  const users = new Map(ALL_DEV_USERS.map(u => [u.sub, u]))
  const drafts: DraftAudit[] = []
  const add = (at: number, action: string, user: DevUser, target: SeedAudit['target'], reason: string | null = null, result: SeedAudit['result'] = 'ok'): void => {
    if (at >= w.start && at <= w.now) drafts.push({ at: Math.floor(at / 1000) * 1000, action, user, target, reason, result })
  }
  for (const f of findings) {
    const review = f.review
    if (review.decidedAt === null || review.decidedBy === null) continue
    const reviewer = users.get(review.decidedBy.sub)
    if (reviewer === undefined) continue
    const decided = Date.parse(review.decidedAt)
    const target = { kind: 'finding', id: f.findingId }
    add(decided, `finding_${review.status}`, reviewer, target, review.reason ?? review.escalatedTo)
    if (review.status === 'escalated' && chance(rng, 0.25)) add(decided + between(rng, 5, 60) * MINUTE_MS, 'evidence_export', reviewer, target, 'Solicitud HSS BHP')
    if (f.preserved !== null) add(Date.parse(f.preserved.at), 'evidence_preserve', DEV_USERS.admin, target, 'Investigación de incidente')
  }
  if (userIncident !== null) {
    add(Date.parse(userIncident.incident.openedAt), 'incident_create', userIncident.by, { kind: 'incident', id: userIncident.incident.id })
  }
  // Zone versions 2..N of each point, published by the admin after the activation.
  for (const ctx of contexts) {
    const versions = ctx.config.zonesVersion
    for (let v = 2; v <= versions; v++) {
      const span = w.now - DAY_MS - (ctx.activeStart + DAY_MS)
      const at = ctx.activeStart + DAY_MS + (span * (v - 1)) / versions + between(rng, 0, HOUR_MS)
      add(at, 'zone_publish', DEV_USERS.admin, { kind: 'zone_version', id: `${ctx.config.pointId}:v${v}` }, 'Ajuste de polígono tras revisión en terreno')
    }
  }
  add(localDayAt(w.start, 1, 10, 5), 'user_scope_update', DEV_USERS.admin, { kind: 'user', id: DEV_USERS.specialist.sub }, 'all -> P-01, P-02')
  // Live video sessions with PTZ control, in the day shift.
  const analysts = ALL_DEV_USERS.filter(u => u.role === 'analyst')
  for (let i = 0; i < 14; i++) {
    const who = pick(rng, analysts)
    const scoped = contexts.filter(ctx => inScope(who, ctx.config.pointId))
    const ctx = pick(rng, scoped.length > 0 ? scoped : contexts)
    const picked = pick(rng, ctx.inventory.cameras)
    const camera = picked.cameraId
    const day = between(rng, Math.max(ctx.activeStart, w.start + DAY_MS), w.now - HOUR_MS)
    const start = localDayAt(day, 0, 8 + Math.floor(rng() * 11), Math.floor(rng() * 60))
    const end = start + between(rng, 2, 10) * MINUTE_MS
    if (end > w.now || start < ctx.activeStart) continue
    const target = { kind: 'camera', id: camera }
    add(start, 'live_session_start', who, target)
    // Only a PTZ camera can be locked or moved; a panoramic camera has a live session and nothing more.
    if (chance(rng, 0.6) && picked.role === 'ptz') {
      add(start + 10_000, 'ptz_lock', who, target)
      add(start + 40_000, 'ptz_preset', who, target)
      add(end - 5_000, 'ptz_release', who, target)
    }
    add(end, 'live_session_end', who, target)
  }
  const anyCamera = contexts[0]?.inventory.cameras.find(c => c.role === 'ptz')?.cameraId
  if (anyCamera !== undefined) add(w.now - 3 * HOUR_MS, 'ptz_lock', DEV_USERS.specialist, { kind: 'camera', id: anyCamera }, null, 'denied')
  for (let i = 0; i < 4; i++) add(between(rng, w.start, w.now), 'audit_view', DEV_USERS.admin, { kind: 'audit', id: 'log' })
  for (let i = 0; i < 2; i++) add(between(rng, w.start, w.now), 'fleet_export', DEV_USERS.admin, { kind: 'fleet', id: 'points' })
  for (let i = 0; i < 3; i++) add(between(rng, w.start, w.now), 'compliance_export', DEV_USERS.analyst, { kind: 'analytics', id: 'compliance' })
  const month = isoUtc(w.now - 15 * DAY_MS).slice(0, 7)
  add(between(rng, w.now - 10 * DAY_MS, w.now), 'kpi_export', DEV_USERS.admin, { kind: 'kpis', id: month })
  drafts.sort((a, b) => a.at - b.at || a.action.localeCompare(b.action) || (a.target?.id ?? '').localeCompare(b.target?.id ?? ''))
  return drafts.map((d, i) => ({
    id: deterministicUuid(w.seed, 'audit', i).uuid,
    at: isoUtc(d.at),
    action: d.action,
    user: userRef(d.user),
    role: d.user.role,
    target: d.target,
    reason: d.reason,
    result: d.result,
  }))
}

